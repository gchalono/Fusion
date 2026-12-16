"""Real local TLS + gateway + experiment ledger, with synthetic source only.

The full sandbox/independent-grade integration is the separate bounded_offline
CLI. These tests intentionally run only trusted hand-written fixtures in the
existing synthetic checker, never provider-generated code on the host.
"""
import threading
import unittest

from bounded_offline import start_stub
from bounded_supervisor import OfflineSupervisor
from live import build_gateway
import test_bounded_supervisor as fixtures


class BoundedTLSTests(unittest.TestCase):
    def check(self, outputs, expected_repairs):
        fixture = fixtures.SupervisorTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        (fixture.root/'.offline-test').touch()
        server, contacts, transport = start_stub(fixture.root,fixture.contract,outputs)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(transport.abort)
        audit = fixture.root/'gateway'
        audit.mkdir()
        gateway = build_gateway(audit,fixture.contract,fixture.ledger,fixture.run,
                                transport,'SYNTHETIC-TLS-TEST',threading.Event())
        outcome = OfflineSupervisor(fixture.contract,synthetic_dispatch=gateway.handle,
                                     isolated_check=fixture.check_handwritten_fixture).run(fixture.objective)
        self.assertEqual(outcome.repairs,expected_repairs)
        self.assertEqual(outcome.requests,2+expected_repairs)
        self.assertEqual(len(contacts),outcome.requests)
        self.assertEqual(outcome.reserved_token_upper,sum(sum(b) for b in fixture.bounds()))
        self.assertLessEqual(outcome.reserved_token_upper,16000)
        self.assertTrue(all(c['max_tokens']==1024 for c in contacts))

    def test_two_requests_over_local_tls(self):
        self.check([fixtures.LONG_SOLUTION,fixtures.LONG_TESTS],0)

    def test_repair_over_local_tls(self):
        self.check([fixtures.WRONG,fixtures.LONG_TESTS,fixtures.LONG_SOLUTION],1)


if __name__ == '__main__':
    unittest.main()
