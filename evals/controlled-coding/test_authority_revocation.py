"""Offline synthetic signed revocation regressions; no provider contacts."""
import argparse
import json
import os
import shutil
import sqlite3
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import authority_revocation as rev
import bounded_live
import live
import reliability_operator as operator
import test_run7_authorization as r7
from live_authorization import claim, paid_gate, signed_document, verify_authority
from reliability_authorization import RUN6, RUN7, verify_ledger


class RevocationTests(unittest.TestCase):
    def setUp(self):
        r7.Run7Tests.setUp(self)
        # Choose the production-shaped basename before creating any ledger,
        # signatures or receipts for the synthetic experiment.
        self.args.ledger = self.root/'experiment.db'
        self.aggregate['ledger_path'] = str(self.args.ledger)
        self.run['ledger_path'] = str(self.args.ledger)
        self.sign(self.args.aggregate_authorization,self.aggregate)
        self.sign(self.args.authorization,self.run)
    openssl = r7.Run7Tests.openssl
    sign = r7.Run7Tests.sign

    def prepare(self):
        ledger = r7.Run7Tests.prepare(self,expire=False)
        self.prior_aggregate = json.loads(self.args.run6_aggregate_authorization.read_bytes())['payload']
        self.prior_run = json.loads(self.args.run6_run_authorization.read_bytes())['payload']
        self.prior_config = dict(self.config,run_id=RUN6,
                                 authorization_file=str(self.args.run6_run_authorization),
                                 aggregate_authorization_file=str(self.args.run6_aggregate_authorization))
        return ledger

    def register(self,ledger):
        with ledger.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            doc = rev.build_revocation(db,self.prior_aggregate,self.prior_run,
                                       'revocation_nonce_001')
            rev.record_revocation(db,doc,self.prior_aggregate,self.prior_run)
        self.bind(doc)
        return doc

    def bind(self,doc):
        self.args.run6_revocation_authorization = self.root/'revoked.json'
        self.sign(self.args.run6_revocation_authorization,doc)
        self.aggregate.update(predecessor_revocation_nonce=doc['nonce'],
                              predecessor_revocation_sha256=rev.digest(doc))
        self.sign(self.args.aggregate_authorization,self.aggregate)
        self.config = live.configuration(self.args)

    def test_before_expiry_verified_preflight_claim_and_paid_gate(self):
        ledger = self.prepare()
        prior = ledger.snapshot()['reservations']
        before = {p:p.read_bytes() for p in (self.args.run6_aggregate_authorization,self.args.run6_run_authorization)}
        with self.assertRaisesRegex(ValueError,'authorization_context_or_time'):
            verify_authority(self.config,self.contract)
        self.register(ledger)
        self.assertGreater(self.prior_aggregate['expires_at'],time.time())
        self.assertEqual(ledger.snapshot()['reservations'],prior)
        self.assertEqual({p:p.read_bytes() for p in before},before)
        db_before = self.args.ledger.read_bytes()
        with patch.object(bounded_live,'_sandbox_ready'),patch.object(bounded_live,'RealTransport',side_effect=AssertionError('network')):
            out = live.execute(self.args,preflight=True)
        self.assertEqual(out['run'],RUN7)
        self.assertEqual(self.args.ledger.read_bytes(),db_before)
        claim(ledger,self.run,self.aggregate,reliability_config=self.config)
        ledger.control_run('coding',RUN7,'start')
        ident = ledger.reserve('coding',RUN7,1000,token_bounds=(1,1))
        ledger.transition(ident,'FORWARDED','synthetic')
        self.assertEqual(paid_gate(self.config,self.contract)['run_id'],RUN7)
        self.assertEqual(ledger.snapshot()['reservations'][:-1],prior)

    def test_original_resume_and_paid_gate_refused(self):
        ledger = self.prepare()
        self.register(ledger)
        with self.assertRaisesRegex(ValueError,'resume_denied'):
            ledger.control_run('coding',RUN6,'resume')
        with self.assertRaisesRegex(ValueError,'run_authority_revoked'):
            paid_gate(self.prior_config,self.contract)

    def test_active_or_not_yet_past_deadline_refused(self):
        ledger = self.prepare()
        with ledger.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute("UPDATE run_controls SET status='ACTIVE' WHERE run=?",(RUN6,))
            with self.assertRaisesRegex(ValueError,'active_run_conflict'):
                rev.build_revocation(db,self.prior_aggregate,self.prior_run,'revocation_nonce_001')
            db.execute("UPDATE run_controls SET status='INCOMPLETE',deadline=? WHERE run=?",
                       (time.time()+1,RUN6))
            with self.assertRaisesRegex(ValueError,'execution_not_terminal'):
                rev.build_revocation(db,self.prior_aggregate,self.prior_run,'revocation_nonce_001')

    def test_unsettled_uncertain_and_missing_receipt_refused(self):
        ledger = self.prepare()
        with ledger.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            doc = rev.build_revocation(db,self.prior_aggregate,self.prior_run,'revocation_nonce_001')
        self.bind(doc)  # A validly signed document, but no immutable receipt.
        with self.assertRaisesRegex(ValueError,'receipt_missing'):
            verify_authority(self.config,self.contract)
        with ledger.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            for state in ('RESERVED','FORWARDED','UNCERTAIN'):
                db.execute("INSERT INTO transitions(reservation_id,state,basis) VALUES ((SELECT MAX(id) FROM reservations),?,?)",
                           (state,'synthetic'))
                with self.assertRaisesRegex(ValueError,'unsettled_reservation'):
                    rev.build_revocation(db,self.prior_aggregate,self.prior_run,'revocation_nonce_001')

    def test_replay_tampered_binding_and_snapshot_refused(self):
        ledger = self.prepare()
        doc = self.register(ledger)
        with ledger.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            with self.assertRaisesRegex(ValueError,'run_authority_revoked'):
                rev.record_revocation(db,doc,self.prior_aggregate,self.prior_run)
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("DELETE FROM live_authority WHERE kind=?",(rev.KIND,))
        self.bind(dict(doc,prior_run_sha256='0'*64))
        with self.assertRaisesRegex(ValueError,'revocation_binding_mismatch'):
            verify_authority(self.config,self.contract)
        self.bind(doc)
        with ledger.connect() as db:
            db.execute("UPDATE run_controls SET status='COMPLETE' WHERE run=?",(RUN6,))
        with self.assertRaisesRegex(ValueError,'terminal_snapshot_changed'):
            verify_authority(self.config,self.contract)

    def test_permanent_receipt_after_natural_expiry(self):
        ledger = self.prepare()
        doc = self.register(ledger)
        with patch('time.time',return_value=self.prior_aggregate['expires_at']+1):
            self.assertEqual(signed_document(self.args.run6_revocation_authorization,self.public,
                                             permanent_revocation=True),doc)
            verify_authority(self.config,self.contract)
            # A successor which omits the recorded revocation must not fork history.
            stripped = {k:v for k,v in self.aggregate.items() if not k.startswith('predecessor_revocation_')}
            stripped['issued_at'] = time.time()
            self.sign(self.args.aggregate_authorization,stripped)
            self.sign(self.args.authorization,dict(self.run,issued_at=time.time()))
            config = dict(self.config)
            config.pop('run6_revocation_authorization_file')
            with self.assertRaisesRegex(ValueError,'revocation_reference_required'):
                verify_authority(config,self.contract)

    def test_revoked_signed_transport_local_tls(self):
        from bounded_offline import scripted_outputs
        from bounded_supervisor import LocalCheck
        from reliability_authorization import TASK7
        outputs = scripted_outputs(TASK7,'repair')
        original_prepare = self.prepare
        def prepare_revoked():
            ledger = original_prepare()
            self.register(ledger)
            return ledger
        def check(solution,tests,_timeout):
            self.assertEqual(tests,outputs[1])
            return LocalCheck(solution==outputs[2],tests=2,feedback='synthetic failure')
        # Real local TLS plus signed gate; only execution and hidden grading
        # are mocked, because this environment lacks the network namespace.
        with patch.object(self,'prepare',side_effect=prepare_revoked), \
             patch.object(bounded_live,'_sandbox_ready'), \
             patch.object(bounded_live,'isolated_checker',return_value=check), \
             patch.object(bounded_live,'evaluate_patch',return_value={
                 'success':True,'tests':4,'passed':4,'failed':0,'errors':0}):
            r7.Run7Tests.test_actual_bounded_adapter_local_tls_and_sandbox(self)

    def test_private_artifact_creation_with_permissive_umask_and_no_overwrite(self):
        path = self.root/'fresh-private-artifact'
        previous = os.umask(0)
        try:
            operator.write_private_new(path,b'synthetic')
            self.assertEqual(path.stat().st_mode & 0o777,0o600)
            with self.assertRaises(FileExistsError):
                operator.write_private_new(path,b'replacement')
            self.assertEqual(path.read_bytes(),b'synthetic')
            link = self.root/'symlink-artifact'
            link.symlink_to(path)
            with self.assertRaises(FileExistsError):
                operator.write_private_new(link,b'replacement')
            self.assertEqual(path.read_bytes(),b'synthetic')
        finally:
            os.umask(previous)

    def test_explicit_operator_action_and_signing(self):
        # Simulate a permissive OS file-creation policy where the operator's
        # umask call is ineffective. Explicit 0600 creation must still work.
        previous = os.umask(0)
        self.addCleanup(os.umask,previous)
        umask = patch.object(operator.os,'umask',return_value=0)
        umask.start()
        self.addCleanup(umask.stop)
        ledger = self.prepare()
        auth = self.root
        copied = {
            'aggregate.json':self.args.original_aggregate_authorization,
            'aggregate-renewal-B.json':self.args.previous_aggregate_authorization,
            'aggregate-self-test-003.json':self.args.run3_aggregate_authorization,
            'run-self-test-003.json':self.args.run3_run_authorization,
            'aggregate-self-test-004.json':self.args.previous_reliability_aggregate_authorization,
            'run-self-test-004.json':self.args.previous_run_authorization,
            'aggregate-self-test-005.json':self.args.run5_aggregate_authorization,
            'run-self-test-005.json':self.args.run5_run_authorization,
            'aggregate-self-test-006.json':self.args.run6_aggregate_authorization,
            'run-self-test-006.json':self.args.run6_run_authorization,
            'contract.json':self.args.contract,
            'operator-private.pem':self.signing,
            'provider-key':self.key,
        }
        for name,source in copied.items():
            dest = auth/name
            if dest.resolve() != Path(source).resolve():
                shutil.copyfile(source,dest)
            dest.chmod(0o600)
        args = argparse.Namespace(authority_dir=auth,output=self.args.output,run7=True,revoked_run6=False)
        with patch.object(operator.sys.stdin,'isatty',return_value=True):
            with patch('builtins.input',return_value='NO'):
                with self.assertRaisesRegex(ValueError,'operator_declined'):
                    operator.revoke_predecessor(args)
            self.assertFalse((auth/operator.REVOCATION_NAME).exists())
            with patch('builtins.input',return_value='REVOKE TERMINATED RUN 6 AUTHORITY WITHOUT REFUND OR RETRY'):
                operator.revoke_predecessor(args)
        self.assertTrue((auth/operator.REVOCATION_NAME).exists())
        self.assertEqual((auth/operator.REVOCATION_NAME).stat().st_mode & 0o777,0o600)
        with patch.object(operator.sys.stdin,'isatty',return_value=True):
            with self.assertRaisesRegex(ValueError,'revocation_artifact_exists'):
                operator.revoke_predecessor(args)
        # Exact predecessor linkage added to the command, and not silently used.
        args.revoked_run6 = True
        with patch.object(operator.sys.stdin,'isatty',return_value=True),patch('builtins.input',side_effect=[
                 'SYNTHETIC model evidence','SYNTHETIC price evidence',
                 'AUTHORIZE FRESH SELF-TEST RUN WITHIN THE SAME CUMULATIVE TWO DOLLARS WITHOUT PROVIDER HARD CAP']):
            operator.sign(args)
        for name in ('aggregate-self-test-007','run-self-test-007'):
            for suffix in ('.payload','.sig','.json'):
                self.assertEqual((auth/(name+suffix)).stat().st_mode & 0o777,0o600)
        config = dict(self.config,authorization_file=str(auth/'run-self-test-007.json'),
                      aggregate_authorization_file=str(auth/'aggregate-self-test-007.json'),
                      run6_revocation_authorization_file=str(auth/operator.REVOCATION_NAME))
        run,aggregate = verify_authority(config,self.contract)
        self.assertEqual(run['run_id'],RUN7)
        self.assertEqual(verify_ledger(config,self.contract,run,aggregate,unused=True),27373)
        cmd = operator.command(args,'--reliability-preflight')
        self.assertIn('--run6-revocation-authorization',cmd)
        self.assertNotIn('--arm-live',cmd)


if __name__ == '__main__':
    unittest.main()
