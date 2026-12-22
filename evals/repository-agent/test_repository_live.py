"""Offline controls for distinct signed authority and independent grading.

No provider worker or actual key is invoked. The trusted host probe executes
only exact handwritten fixture variants, never an arbitrary candidate.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import demo
from model_adapter import ModelDriver
import repo_acceptance
import repository_live as live
from repository_agent import capture, canonical, digest, git, Refused, unified
from gateway import Gateway, Blocked


def trusted_probe(workspace,timeout,payload):
    # Host execution only for the two exact handwritten fixture variants.
    expected=demo.ROOT/'fixtures/support_queue'
    for name in demo.INCLUDES:
        alternatives=[(expected/name).read_bytes()]
        if name=='support_queue/policy.py': alternatives.append(demo.POLICY.encode())
        if name=='support_queue/scheduler.py': alternatives.append(demo.SCHEDULER.encode())
        assert (workspace/name).read_bytes() in alternatives
    result=subprocess.run([sys.executable,'-B','-c',
        'import runpy; runpy.run_path('+repr(str(demo.ROOT/'acceptance_probe.py'))+',run_name="__main__")'],
        cwd=workspace,env={'PATH':os.defpath},input=payload,capture_output=True,timeout=timeout,check=True)
    return json.loads(result.stdout)


class AcceptanceTests(unittest.TestCase):
    def test_correct_patch_and_wrong_patch_independently_distinguished(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            repo=demo.fixture_repo(root)
            snapshot=capture(repo,list(demo.INCLUDES),list(demo.EDIT))
            cases=repo_acceptance.generate_cases(123)
            correct=''.join(unified(p,snapshot.files[p],code.encode()) for p,code in
                zip(demo.EDIT,(demo.POLICY,demo.SCHEDULER))).encode()
            wrong=unified(demo.EDIT[0],snapshot.files[demo.EDIT[0]],demo.POLICY.encode()).encode()
            self.assertTrue(repo_acceptance.grade(snapshot,correct,cases,probe=trusted_probe)['independent_acceptance'])
            self.assertFalse(repo_acceptance.grade(snapshot,wrong,cases,probe=trusted_probe)['independent_acceptance'])
            tamper=unified('tests/test_scheduler.py',snapshot.files['tests/test_scheduler.py'],b'# no tests\n').encode()
            with self.assertRaises(Refused):
                repo_acceptance.grade(snapshot,tamper,cases,probe=lambda *_: self.fail('probe started'))
            self.assertEqual(git(repo,'status','--porcelain'),b'')

    def test_oracle_rejects_forged_and_incomplete_counts(self):
        cases=repo_acceptance.generate_cases(123)
        self.assertEqual(len(cases),24)
        with self.assertRaises(Refused): repo_acceptance.compare(cases,[])
        self.assertFalse(repo_acceptance.compare(cases,[{'value':None}]*24)['independent_acceptance'])


class AuthorityTests(unittest.TestCase):
    def setUp(self):
        old=os.umask(0o077)
        self.addCleanup(os.umask,old)
        self.tmp=tempfile.TemporaryDirectory(prefix='repository-live-test-')
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.auth=self.root/'authority'
        signer=self.root/'synthetic-signer'
        signer.mkdir(mode=0o700)
        self.key=signer/'provider-key'
        self.key.write_text('TEST_ONLY_NO_PROVIDER_ACCESS')
        self.key.chmod(0o600)
        subprocess.run(['openssl','genpkey','-algorithm','ED25519','-out',str(signer/'operator-private.pem')],
                       check=True,capture_output=True)
        subprocess.run(['openssl','pkey','-in',str(signer/'operator-private.pem'),'-pubout','-out',
                        str(signer/'operator.pub')],check=True,capture_output=True)
        (signer/'operator-private.pem').chmod(0o600)
        (signer/'operator.pub').chmod(0o600)
        # Source cleanliness is checked by actual preflight on the published
        # commit. Unit tests can run with uncommitted source under development.
        def fake_clean_status(repo,*args):
            if Path(repo)==live.ROOT.parent.parent and args==('status','--porcelain'):
                return b''
            return git(repo,*args)
        with patch.object(live,'git',side_effect=fake_clean_status):
            self.doc=live.prepare(self.auth,signer,self.key,'synthetic test model reference','synthetic price reference')

    def test_auth_reads_only_and_exact_binding(self):
        self.assertFalse((self.auth/'claim.json').exists())
        self.assertEqual(live.verify(self.auth),self.doc)
        self.assertEqual(self.doc['internal_cap_micro_usd'],250000)
        self.assertLessEqual(self.doc['reserved_per_call_micro_usd']*12,250000)
        self.assertFalse(self.doc['provider_hard_cap_confirmed'])
        self.assertEqual(self.key.read_text(),'TEST_ONLY_NO_PROVIDER_ACCESS')

    def test_tampered_case_manifest_refused(self):
        (self.auth/'cases.json').write_bytes(canonical([{'op':'rank','priority':'urgent'}]*24))
        with self.assertRaises(Refused): live.verify(self.auth)

    def test_signature_tampering_refused(self):
        path=self.auth/'authorization.json'
        doc=json.loads(path.read_bytes());doc['payload']['max_requests']=13
        path.write_bytes(canonical(doc))
        with self.assertRaises(ValueError): live.verify(self.auth)

    def test_claim_is_one_use(self):
        live.claim(self.auth,self.doc)
        self.assertEqual(live.verify(self.auth,claimed=True),self.doc)
        with self.assertRaises(Refused): live.claim(self.auth,self.doc)

    def raw_request(self):
        raws=[]
        def synthetic_only(raw,timeout):
            raws.append(raw)
            return 400,'application/json',b'{}'
        with self.assertRaises(Refused):
            ModelDriver(live.MODEL,synthetic_only)({'objective':demo.OBJECTIVE,'last_tool':None,
                'last_result':None,'remaining_seconds':10,'remaining_actions':24})
        return raws[0]

    def test_contact_requires_claim_reservation_and_forward_receipt(self):
        raw=self.raw_request()
        with self.assertRaises((Refused,ValueError)): live.authorize_contact(self.auth,1,raw)
        out=live.claim(self.auth,self.doc)
        with self.assertRaises(Refused): live.authorize_contact(self.auth,1,raw)
        # Real gateway reservation implementation; the transport is a local
        # callable which exercises the worker gate but never contacts upstream.
        synthetic_errors=[]
        def stub(url,forwarded):
            try:
                live.record(out/'forward-0001.json',{'attempt':1,'request_sha256':digest(forwarded)})
                self.assertEqual(live.authorize_contact(self.auth,1,forwarded),self.doc)
                with self.assertRaises((Refused,FileExistsError)):
                    live.authorize_contact(self.auth,1,forwarded)
                return 400,'application/json',b'{}'
            except Exception as error:
                # Synthetic-only diagnostic: the gateway intentionally hides
                # exceptions in production. Preserve the actual test failure.
                synthetic_errors.append(error)
                raise
        old=os.umask(0)
        try:
            g=Gateway(live.policy(),live.PrivateRepositoryArtifacts(out),stub)
            try:
                self.assertEqual(g.handle(raw)[0],400)
            except Blocked:
                if synthetic_errors:
                    raise synthetic_errors[0]
                raise
            for artifact in out.iterdir():
                self.assertEqual(artifact.stat().st_mode&0o777,0o600,artifact.name)
        finally:
            os.umask(old)
        self.assertTrue((out/'contact-0001.json').is_file())
        self.assertEqual(g.budget.reserved,live.WORST)
        self.assertEqual(g.budget.calls,1)

    def test_private_artifacts_refuse_overwrite_and_public_reservation(self):
        out=live.claim(self.auth,self.doc)
        old=os.umask(0)
        try:
            writer=live.PrivateRepositoryArtifacts(out,secrets=('SYNTHETIC_SECRET',))
            artifact=writer.write('fixture.json',b'{}')
            self.assertEqual(artifact['sha256'],digest(b'{}'))
            self.assertEqual((out/'fixture.json').stat().st_mode&0o777,0o600)
            with self.assertRaises(FileExistsError):
                writer.write('fixture.json',b'changed')
            self.assertEqual((out/'fixture.json').read_bytes(),b'{}')
            with self.assertRaises(Blocked):
                writer.write('sensitive.json',b'SYNTHETIC_SECRET')
            with self.assertRaises(Blocked):
                writer.write('../outside.json',b'{}')
            # The worker continues to refuse externally made public records.
            insecure=out/'insecure.json'
            insecure.write_bytes(b'{}')
            insecure.chmod(0o644)
            with self.assertRaisesRegex(ValueError,'authorization_permissions'):
                live.read_private(insecure)
        finally:
            os.umask(old)

    def test_unsettled_prior_attempt_blocks_next_contact(self):
        raw=self.raw_request()
        out=live.claim(self.auth,self.doc)
        for n in (1,2):
            live.record(out/f'reservation-{n:04}.json',{'attempt':n,
                'reserved_micro_usd':live.WORST,'request_sha256':digest(raw)})
        with self.assertRaises(Refused): live.authorize_contact(self.auth,2,raw)


if __name__=='__main__':
    old=os.umask(0o077)
    try: unittest.main()
    finally: os.umask(old)
