"""Synthetic-only successor verification; never contacts a provider."""
import argparse
import hashlib
import sqlite3
import unittest
from unittest.mock import patch

import live
import reliability_operator
import test_reliability_live
from contract import canonical
from live_authorization import claim, paid_gate, verify_authority
from reliability_authorization import DESIGN6, RUN, RUN6, TASK6, implementation_binding, verify_ledger
from real_transport import RealTransport
from offline_eval import start_stub


class Run6Tests(unittest.TestCase):
    setUp = test_reliability_live.ReliabilityLiveTests.setUp
    openssl = test_reliability_live.ReliabilityLiveTests.openssl
    sign = test_reliability_live.ReliabilityLiveTests.sign

    def prepare(self, *, expire=True):
        ledger = test_reliability_live.ReliabilityLiveTests.prepare(self)
        claim(ledger, self.run, self.aggregate, reliability_config=self.config)
        ledger.control_run('coding', RUN, 'start')
        for amount, final in ((1200, 'SETTLED'), (2400, 'UNCERTAIN')):
            ident = ledger.reserve('coding', RUN, amount, token_bounds=(1, 1))
            ledger.transition(ident, 'FORWARDED', 'synthetic-run5')
            ledger.transition(ident, final, 'synthetic-run5')
        ledger.control_run('coding', RUN, 'INCOMPLETE')
        prior_aggregate, prior_run = self.aggregate, self.run
        self.args.run5_aggregate_authorization = self.args.aggregate_authorization
        self.args.run5_run_authorization = self.args.authorization
        now = prior_aggregate['expires_at'] + (1 if expire else -1)
        clock = patch('time.time', return_value=now)
        clock.start()
        self.addCleanup(clock.stop)
        digest = lambda d: hashlib.sha256(canonical(d)).hexdigest()
        self.aggregate = dict(prior_aggregate, nonce='run6_aggregate_nonce_001', issued_at=now,
                              expires_at=now+900, reliability_version=4, renewal_run_id=RUN6,
                              continues_nonce=prior_aggregate['nonce'], continues_sha256=digest(prior_aggregate),
                              predecessor_run_nonce=prior_run['nonce'], predecessor_run_sha256=digest(prior_run))
        self.run = dict(prior_run, nonce='run6_coding_nonce_001', issued_at=now, expires_at=now+900,
                        aggregate_nonce=self.aggregate['nonce'], run_id=RUN6, task_id=TASK6,
                        experiment_design=DESIGN6, predecessor_run_id=RUN,
                        implementation_sha256=implementation_binding()['sha256'],
                        fixture_sha256=live.fixture_binding(TASK6)['derived_fixture_sha256'])
        self.args.aggregate_authorization = self.root/'run6-aggregate.json'
        self.args.authorization = self.root/'run6-authorization.json'
        self.args.run = RUN6
        self.args.task = TASK6
        self.sign(self.args.aggregate_authorization, self.aggregate)
        self.sign(self.args.authorization, self.run)
        self.config = live.configuration(self.args)
        return ledger

    def test_successor_preflight_preserves_entire_ledger_and_authority(self):
        self.prepare()
        before = self.args.ledger.read_bytes()
        paths = [self.args.run5_aggregate_authorization, self.args.run5_run_authorization]
        historical = [p.read_bytes() for p in paths]
        run, aggregate = verify_authority(self.config, self.contract)
        self.assertEqual(run['run_id'], RUN6)
        self.assertEqual(verify_ledger(self.config, self.contract, run, aggregate, unused=True), 21973)
        self.assertEqual(self.args.ledger.read_bytes(), before)
        self.assertEqual([p.read_bytes() for p in paths], historical)
        self.assertFalse(self.args.output.exists())
        self.assertEqual(RealTransport(**self.config).config['run5_run_authorization_file'],
                         self.config['run5_run_authorization_file'])

    def test_run6_full_preflight_only(self):
        self.prepare()
        before = self.args.ledger.read_bytes()
        with patch.object(live, 'RealTransport', side_effect=AssertionError('transport')), \
             patch.object(live, 'claim', side_effect=AssertionError('claim')):
            result = live.execute(self.args, preflight=True)
        self.assertEqual(result['run'], RUN6)
        self.assertEqual(result['retained_reserved_micro_usd'], 21973)
        self.assertEqual(result['experiment_design'], DESIGN6)
        self.assertFalse(self.args.output.exists())
        self.assertEqual(self.args.ledger.read_bytes(), before)

    def test_actual_successor_adapter_local_tls_only(self):
        ledger = self.prepare()
        prior = ledger.snapshot()['reservations']
        stub = self.root/'synthetic-stable-toposort'
        stub.mkdir()
        (stub/'.offline-test').touch()
        server, contacts = start_stub(stub, 'correct', task=TASK6)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        transport = RealTransport(test_mode=True, test_root=stub,
                    test_url=f'https://localhost:{server.server_port}/v1/chat/completions',
                    test_ca=stub/'tls.crt', test_key_file=stub/'upstream-key')
        class LocalOnly:
            def __init__(inner, live_transport):
                inner.live_transport = live_transport
                inner.timeout = 60
            def __call__(inner, url, raw):
                paid_gate(self.config, self.contract)
                transport.timeout = inner.timeout
                return transport(url, raw)
            def abort(inner):
                inner.live_transport.abort()
                transport.abort()
        def local_only_factory(**config):
            return LocalOnly(RealTransport(**config))
        with patch.object(live, 'RealTransport', side_effect=local_only_factory):
            result = live.execute(self.args)
        self.assertEqual([c['max_tokens'] for c in contacts], [1024, 1024, 96])
        self.assertEqual(result['local_self_test'], {'localSelfTest':'passed', 'repairs':0})
        self.assertTrue(result['independent_acceptance']['success'])
        self.assertEqual(result['ledger']['reservations'][:len(prior)], prior)
        with ledger.connect() as db:
            bounds = db.execute('SELECT input_upper,output_upper FROM request_bounds b JOIN reservations r ON r.id=b.reservation_id WHERE r.run=?', (RUN6,)).fetchall()
            self.assertLessEqual(sum(sum(row) for row in bounds), 16000)

    def test_run5_must_expire(self):
        self.prepare(expire=False)
        with self.assertRaisesRegex(ValueError, 'authorization_context_or_time'):
            verify_authority(self.config, self.contract)

    def test_historical_receipt_is_required_and_cannot_be_replaced(self):
        self.prepare()
        path = self.args.run5_run_authorization
        import json
        prior = json.loads(path.read_bytes())['payload']
        changed = dict(prior, implementation_sha256='0'*64)
        self.sign(path, changed)
        self.sign(self.args.aggregate_authorization, dict(
            self.aggregate, predecessor_run_sha256=hashlib.sha256(canonical(changed)).hexdigest()))
        with self.assertRaisesRegex(ValueError, 'predecessor_run_unclaimed'):
            verify_authority(self.config, self.contract)

    def test_rejects_scope_changes(self):
        self.prepare()
        for change in ({'authorized_spend_usd':'4.00'}, {'continues_sha256':'0'*64},
                       {'budget_semantics':'new-allocation'}, {'renewal_run_id':RUN}):
            with self.subTest(change=change):
                self.sign(self.args.aggregate_authorization, dict(self.aggregate, **change))
                with self.assertRaises(ValueError):
                    verify_authority(self.config, self.contract)
        self.sign(self.args.aggregate_authorization, self.aggregate)
        for change in ({'task_id':'parse-duration'}, {'run_id':RUN}, {'implementation_sha256':'0'*64},
                       {'fixture_sha256':'0'*64}, {'experiment_design':'old'},
                       {'max_requests':5}, {'model':'different-model'}):
            with self.subTest(change=change):
                self.sign(self.args.authorization, dict(self.run, **change))
                with self.assertRaises(ValueError):
                    verify_authority(self.config, self.contract)

    def test_claim_once_and_paid_gate_requires_forwarded_reservation(self):
        ledger = self.prepare()
        with self.assertRaisesRegex(ValueError, 'unclaimed_reliability_authority'):
            paid_gate(self.config, self.contract)
        claim(ledger, self.run, self.aggregate, reliability_config=self.config)
        with self.assertRaisesRegex(ValueError, 'run_already_used'):
            verify_ledger(self.config, self.contract, self.run, self.aggregate, unused=True)
        with self.assertRaises(sqlite3.IntegrityError):
            claim(ledger, self.run, self.aggregate, reliability_config=self.config)
        ledger.control_run('coding', RUN6, 'start')
        with self.assertRaisesRegex(ValueError, 'unreserved_or_uncertain_paid_transport'):
            paid_gate(self.config, self.contract)
        ident = ledger.reserve('coding', RUN6, 1000, token_bounds=(1, 1))
        ledger.transition(ident, 'FORWARDED', 'synthetic')
        self.assertEqual(paid_gate(self.config, self.contract)['run_id'], RUN6)
        ledger.transition(ident, 'UNCERTAIN', 'synthetic')
        with self.assertRaisesRegex(ValueError, 'unreserved_or_uncertain_paid_transport'):
            paid_gate(self.config, self.contract)

    def test_run5_status_and_remaining_budget_required(self):
        ledger = self.prepare()
        with ledger.connect() as db:
            db.execute("UPDATE run_controls SET status='COMPLETE' WHERE run=?", (RUN,))
        with self.assertRaisesRegex(ValueError, 'historical_runs_required'):
            verify_authority(self.config, self.contract)
        with ledger.connect() as db:
            db.execute("UPDATE run_controls SET status='INCOMPLETE' WHERE run=?", (RUN,))
            db.execute("INSERT INTO reservations(stage,run,upper_micro) VALUES ('planning','synthetic-extra',1900000)")
        with self.assertRaisesRegex(ValueError, 'insufficient_remaining_budget'):
            verify_ledger(self.config, self.contract, self.run, self.aggregate, unused=True)

    def test_operator_selects_distinct_new_documents(self):
        args = argparse.Namespace(authority_dir=self.root, output=self.root/'out', run6=True)
        cmd = reliability_operator.command(args, '--reliability-preflight')
        self.assertIn(RUN6, cmd)
        self.assertIn(TASK6, cmd)
        self.assertIn(str(self.root/'run-self-test-006.json'), cmd)
        self.assertIn(str(self.root/'aggregate-self-test-006.json'), cmd)
        self.assertIn(str(self.root/'run-self-test-005.json'), cmd)
        self.assertIn(str(self.root/'aggregate-self-test-005.json'), cmd)
        self.assertNotIn('--arm-live', cmd)


if __name__ == '__main__':
    unittest.main()
