"""Run 7 synthetic continuation; no paid inference or real authority."""
import argparse
import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import bounded_live
import live
import reliability_operator
import test_run6_authorization
from bounded_offline import start_stub, scripted_outputs
from bounded_supervisor import LocalCheck
from contract import canonical
from live_authorization import claim, paid_gate, verify_authority
from real_transport import RealTransport
from reliability_authorization import DESIGN7,RUN6,RUN7,TASK7,implementation_binding,verify_ledger


class Run7Tests(unittest.TestCase):
    setUp = test_run6_authorization.Run6Tests.setUp
    openssl = test_run6_authorization.Run6Tests.openssl
    sign = test_run6_authorization.Run6Tests.sign

    def prepare(self,*,expire=True):
        ledger = test_run6_authorization.Run6Tests.prepare(self)
        claim(ledger,self.run,self.aggregate,reliability_config=self.config)
        ledger.control_run('coding',RUN6,'start')
        for amount in (2300,3100):
            ident = ledger.reserve('coding',RUN6,amount,token_bounds=(1,1))
            ledger.transition(ident,'FORWARDED','synthetic-run6')
            ledger.transition(ident,'SETTLED','synthetic-run6')
        ledger.control_run('coding',RUN6,'INCOMPLETE')
        prior_aggregate,prior_run = self.aggregate,self.run
        self.args.run6_aggregate_authorization = self.args.aggregate_authorization
        self.args.run6_run_authorization = self.args.authorization
        now = prior_aggregate['expires_at'] + (1 if expire else -1)
        clock = patch('time.time',return_value=now)
        clock.start()
        self.addCleanup(clock.stop)
        digest = lambda v:hashlib.sha256(canonical(v)).hexdigest()
        self.aggregate = dict(prior_aggregate,nonce='run7_aggregate_nonce_001',issued_at=now,expires_at=now+900,
                              reliability_version=5,renewal_run_id=RUN7,
                              continues_nonce=prior_aggregate['nonce'],continues_sha256=digest(prior_aggregate),
                              predecessor_run_nonce=prior_run['nonce'],predecessor_run_sha256=digest(prior_run))
        self.run = dict(prior_run,nonce='run7_coding_nonce_001',issued_at=now,expires_at=now+900,
                        aggregate_nonce=self.aggregate['nonce'],run_id=RUN7,task_id=TASK7,
                        experiment_design=DESIGN7,predecessor_run_id=RUN6,
                        implementation_sha256=implementation_binding()['sha256'],
                        fixture_sha256=live.fixture_binding(TASK7)['derived_fixture_sha256'])
        self.args.aggregate_authorization = self.root/'run7-aggregate.json'
        self.args.authorization = self.root/'run7-authorization.json'
        self.args.run = RUN7
        self.args.task = TASK7
        output = tempfile.TemporaryDirectory(prefix='synthetic-bounded-output-')
        self.addCleanup(output.cleanup)
        self.args.output = Path(output.name)/'new-output'
        self.args.arm_live = True
        self.sign(self.args.aggregate_authorization,self.aggregate)
        self.sign(self.args.authorization,self.run)
        self.config = live.configuration(self.args)
        return ledger

    def test_read_only_preflight_and_exact_bound(self):
        self.prepare()
        before = self.args.ledger.read_bytes()
        with patch.object(bounded_live,'_sandbox_ready'),              patch.object(bounded_live,'RealTransport',side_effect=AssertionError('transport')),              patch.object(bounded_live,'claim',side_effect=AssertionError('claim')):
            result = live.execute(self.args,preflight=True)
        self.assertEqual(result['run'],RUN7)
        self.assertEqual(result['retained_reserved_micro_usd'],27373)
        self.assertEqual(result['controller_max_requests'],3)
        self.assertEqual(self.args.ledger.read_bytes(),before)
        self.assertFalse(self.args.output.exists())

    def test_unexpired_run6_refused(self):
        self.prepare(expire=False)
        with self.assertRaisesRegex(ValueError,'authorization_context_or_time'):
            verify_authority(self.config,self.contract)

    def test_scope_budget_and_receipt_binding(self):
        self.prepare()
        for change in ({'authorized_spend_usd':'4.00'},{'predecessor_run_sha256':'0'*64},
                       {'renewal_run_id':RUN6},{'continues_sha256':'0'*64}):
            self.sign(self.args.aggregate_authorization,dict(self.aggregate,**change))
            with self.assertRaises(ValueError): verify_authority(self.config,self.contract)
        self.sign(self.args.aggregate_authorization,self.aggregate)
        for change in ({'implementation_sha256':'0'*64},{'experiment_design':'incorrect'},{'run_id':RUN6}):
            self.sign(self.args.authorization,dict(self.run,**change))
            with self.assertRaises(ValueError): verify_authority(self.config,self.contract)
        self.sign(self.args.authorization,self.run)
        import json
        original = json.loads(self.args.run6_run_authorization.read_bytes())['payload']
        changed = dict(original,implementation_sha256='0'*64)
        self.sign(self.args.run6_run_authorization,changed)
        self.sign(self.args.aggregate_authorization,dict(self.aggregate,
                   predecessor_run_sha256=hashlib.sha256(canonical(changed)).hexdigest()))
        with self.assertRaisesRegex(ValueError,'predecessor_run_unclaimed'):
            verify_authority(self.config,self.contract)

    def test_claim_and_paid_gate_require_current_reservation(self):
        ledger = self.prepare()
        with self.assertRaisesRegex(ValueError,'unclaimed_reliability_authority'):
            paid_gate(self.config,self.contract)
        claim(ledger,self.run,self.aggregate,reliability_config=self.config)
        with self.assertRaisesRegex(ValueError,'run_already_used'):
            verify_ledger(self.config,self.contract,self.run,self.aggregate,unused=True)
        with self.assertRaises(sqlite3.IntegrityError):
            claim(ledger,self.run,self.aggregate,reliability_config=self.config)
        ledger.control_run('coding',RUN7,'start')
        with self.assertRaisesRegex(ValueError,'unreserved_or_uncertain'):
            paid_gate(self.config,self.contract)
        ident = ledger.reserve('coding',RUN7,1000,token_bounds=(1,1))
        ledger.transition(ident,'FORWARDED','synthetic')
        self.assertEqual(paid_gate(self.config,self.contract)['run_id'],RUN7)

    def test_operator_distinct_documents(self):
        args = argparse.Namespace(authority_dir=self.root,output=self.root/'out',run7=True)
        command = reliability_operator.command(args,'--reliability-preflight')
        self.assertIn(RUN7,command)
        self.assertIn(str(self.root/'run-self-test-007.json'),command)
        self.assertIn(str(self.root/'run-self-test-006.json'),command)
        self.assertIn(str(self.root/'run-self-test-005.json'),command)
        self.assertNotIn('--arm-live',command)

    def test_actual_tls_paid_gate_with_explicit_test_only_checkers(self):
        # Full TLS and signed reservation/claim path, but the sandbox and
        # independent grader are explicitly mocked in this test only.
        outputs = scripted_outputs(TASK7,'repair')
        def check(solution,tests,_timeout):
            self.assertEqual(tests,outputs[1])
            return LocalCheck(solution==outputs[2],tests=2,feedback='synthetic failure')
        with patch.object(bounded_live,'_sandbox_ready'), \
             patch.object(bounded_live,'isolated_checker',return_value=check), \
             patch.object(bounded_live,'evaluate_patch',return_value={
                 'success':True,'tests':4,'passed':4,'failed':0,'errors':0}):
            self.test_actual_bounded_adapter_local_tls_and_sandbox()

    def test_actual_bounded_adapter_local_tls_and_sandbox(self):
        ledger = self.prepare()
        prior = ledger.snapshot()['reservations']
        stub = self.root/'synthetic-bounded'
        stub.mkdir()
        (stub/'.offline-test').touch()
        server,contacts,transport=start_stub(stub,self.contract,scripted_outputs(TASK7,'repair'))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(transport.abort)
        class LocalOnly:
            def __init__(inner,live_transport):
                inner.live_transport=live_transport
                inner.timeout=60
            def __call__(inner,url,raw):
                paid_gate(self.config,self.contract)
                transport.timeout=inner.timeout
                return transport(url,raw)
            def abort(inner):
                inner.live_transport.abort()
                transport.abort()
        def factory(**config):
            return LocalOnly(RealTransport(**config))
        with patch.object(bounded_live,'RealTransport',side_effect=factory):
            outcome=live.execute(self.args)
        self.assertEqual(len(contacts),3)
        self.assertEqual(outcome['local_self_test'],{'localSelfTest':'passed','repairs':1})
        self.assertTrue(outcome['independent_acceptance']['success'])
        self.assertEqual(outcome['ledger']['reservations'][:len(prior)],prior)
        self.assertLessEqual(outcome['reserved_token_upper'],16000)


if __name__ == '__main__':
    unittest.main()
