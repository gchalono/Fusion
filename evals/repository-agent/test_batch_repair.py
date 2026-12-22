"""Fast-path tests: one full-context call or feedback-driven second call."""
import json
from pathlib import Path
import tempfile
import os
import sqlite3
import subprocess
from unittest.mock import patch
import unittest

import batch_repair as batch
import batch_live
import demo
import repo_acceptance
from repository_agent import canonical, capture, Refused, git
from test_feedback_controller import synthetic_detail_check
from test_repository_live import trusted_probe

MODEL=batch_live.MODEL


def response(edits):
    return canonical({'model':MODEL,'usage':{'prompt_tokens':100,'completion_tokens':100,'total_tokens':200},
        'choices':[{'finish_reason':'tool_calls','message':{'role':'assistant','content':None,'tool_calls':[
         {'id':'synthetic-call','type':'function','function':{'name':'replace_files',
          'arguments':canonical({'edits':edits}).decode()}}]}}]})


POLICY={'path':demo.EDIT[0],'content':demo.POLICY}
SCHEDULER={'path':demo.EDIT[1],'content':demo.SCHEDULER}


class BatchRepairTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(prefix='fusion-batch-test-')
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.repo=demo.fixture_repo(self.root)
        self.out=self.root/'review'

    def exercise(self,steps,checker=synthetic_detail_check,probe=trusted_probe):
        observations=[]
        artifacts=self.root/"gateway"
        artifacts.mkdir(mode=0o700)
        def transport(url,raw):
            self.assertEqual(url,batch_live.URL)
            body=json.loads(raw)
            ctx=json.loads(body['messages'][1]['content'])
            observations.append(ctx)
            self.assertEqual(set(ctx['files']),set(demo.INCLUDES))
            self.assertEqual(ctx['editable'],sorted(demo.EDIT))
            self.assertIn('test_case_and_whitespace',ctx['files']['tests/test_scheduler.py'])
            self.assertEqual(body['tools'],batch.TOOLS)
            self.assertTrue((artifacts/f"reservation-{len(observations):04}.json").is_file())
            return 200,'application/json',response(steps[len(observations)-1])
        gateway=batch_live.legacy.Gateway(batch_live.policy(),
                 batch_live.legacy.PrivateRepositoryArtifacts(artifacts),transport)
        def dispatch(raw,timeout):
            self.assertGreater(timeout,0)
            return gateway.handle(raw)
        result=batch.run_batch(self.repo,list(demo.INCLUDES),list(demo.EDIT),self.out,
                objective=demo.OBJECTIVE,model=MODEL,dispatch=dispatch,checker=checker)
        self.assertEqual(result['changed_files'],demo.EDIT)
        self.assertTrue(result['local_tests']['passed'])
        self.assertEqual(result['model_rounds'],len(steps))
        self.assertEqual(gateway.budget.calls,len(steps))
        self.assertEqual(observations[0]['test_feedback']['counts']['failed'],2)
        self.assertEqual(result['test_runs'],len(steps)+1)
        grade=repo_acceptance.grade(capture(self.repo,list(demo.INCLUDES),list(demo.EDIT)),
                (self.out/'candidate.patch').read_bytes(),repo_acceptance.generate_cases(27182),probe=probe)
        self.assertTrue(grade['independent_acceptance'])
        self.assertEqual(grade['passed'],24)
        self.assertFalse(git(self.repo,'status','--porcelain'))
        return observations

    def test_both_files_one_call_and_independent_grade(self):
        self.exercise([[POLICY,SCHEDULER]])

    def test_second_round_observes_first_edit_and_remaining_failure(self):
        contexts=self.exercise([[SCHEDULER],[POLICY]])
        second=contexts[1]
        self.assertEqual(second['files'][demo.EDIT[1]],demo.SCHEDULER)
        self.assertEqual(second['test_feedback']['counts']['failed'],1)
        self.assertEqual([item['test_id'] for item in second['test_feedback']['failures']],
                         ['test_scheduler.RoutingTests.test_case_and_whitespace'])

    def test_test_edit_and_duplicate_edit_refused(self):
        for edits in ([{'path':'tests/test_scheduler.py','content':'pass'}],[POLICY,POLICY]):
            with self.assertRaises(Refused):
                batch.parse(response(edits),MODEL,set(demo.EDIT),4096)

    def test_internal_budget(self):
        self.assertLessEqual(batch_live.CAP,80000)
        self.assertEqual(batch_live.policy().max_model_calls,3)
        self.assertEqual(batch_live.policy().output_ceiling,4096)

    def test_interrupted_signature_can_resume_only_unsigned_fixture(self):
        from repository_agent import private_new
        home=self.root/'synthetic-home'
        home.mkdir(mode=0o700)
        signer=home/'fusion-first-live-authority'
        signer.mkdir(mode=0o700)
        private_new(signer/'provider-key',b'SYNTHETIC_NOT_A_PROVIDER_CREDENTIAL')
        subprocess.run(['openssl','genpkey','-algorithm','ED25519','-out',str(signer/'operator-private.pem')],
                       check=True,capture_output=True)
        subprocess.run(['openssl','pkey','-in',str(signer/'operator-private.pem'),'-pubout',
                        '-out',str(signer/'operator.pub')],check=True,capture_output=True)
        for file in signer.iterdir():
            file.chmod(0o600)
        dbpath=signer/'experiment.db'
        with sqlite3.connect(dbpath) as db:
            db.execute('CREATE TABLE reservations (upper_micro INTEGER)')
            db.execute('CREATE TABLE run_controls (status TEXT)')
        dbpath.chmod(0o600)
        old=home/'fusion-repository-live-authority-v1'/'run'
        old.mkdir(parents=True,mode=0o700)
        private_new(old/'reservation-0001.json',canonical({'attempt':1,'reserved_micro_usd':1000}))
        root=batch_live.authority(home)
        real_run=subprocess.run
        def interrupt(cmd,*args,**kw):
            if cmd[:3]==['openssl','pkeyutl','-sign']:
                raise subprocess.TimeoutExpired(cmd,kw['timeout'])
            return real_run(cmd,*args,**kw)
        real_git=batch_live.git
        def clean_checkout(repo,*args):
            if Path(repo)==batch_live.ROOT.parent.parent and args==('status','--porcelain'):
                return b''
            return real_git(repo,*args)
        prior=os.umask(0o077)
        self.addCleanup(os.umask,prior)
        with patch.object(batch_live,'git',side_effect=clean_checkout):
            with patch.object(batch_live.subprocess,'run',side_effect=interrupt):
                with self.assertRaisesRegex(Refused,'unsigned_preparation_preserved'):
                    batch_live.prepare(root,'synthetic account','synthetic price')
            cases=(root/'cases.json').read_bytes()
            self.assertFalse((root/'authorization.json').exists())
            doc=batch_live.prepare(root,'synthetic account','synthetic price')
            self.assertEqual((root/'cases.json').read_bytes(),cases)
            self.assertEqual(doc['run_id'],batch_live.RUN_ID)
            with self.assertRaisesRegex(Refused,'existing_authority_not_unsigned_preparation'):
                batch_live.prepare(root,'synthetic account','synthetic price')

    def test_actual_sandbox(self):
        # Run only in an environment able to create the repository test namespace.
        from sandbox import run_tests_feedback, run_probe
        self.exercise([[SCHEDULER],[POLICY]],checker=run_tests_feedback,probe=run_probe)


if __name__=='__main__':
    unittest.main()
