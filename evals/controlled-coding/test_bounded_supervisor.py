"""Synthetic-only tests; all dispatches go through the real gateway and test ledger."""
import json
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest

from budget import AggregateBudget
from bounded_supervisor import LocalCheck, OfflineSupervisor, RUN_TOKEN_LIMIT, _parse_response, supervisor_failure_code
from contract import Contract, canonical
import live

MODEL_SOURCE = """def stable_toposort(nodes, edges):
    deps = {n:set() for n in nodes}
    for a,b in edges:
        if a not in deps or b not in deps: raise ValueError("unknown")
        deps[b].add(a)
    pending = list(nodes)
    result = []
    while pending:
        n = next((x for x in pending if not deps[x]), None)
        if n is None: raise ValueError("cycle")
        pending.remove(n)
        result.append(n)
        for d in deps.values(): d.discard(n)
    return result
"""
TEST_SOURCE = """import unittest
from solution import stable_toposort
class Cases(unittest.TestCase):
    def test_dependency(self):
        self.assertEqual(stable_toposort(['a','b'], [('b','a')]), ['b','a'])
    def test_empty(self):
        self.assertEqual(stable_toposort([], []), [])
    def test_cycle(self):
        with self.assertRaises(ValueError):
            stable_toposort(['a','b'], [('a','b'),('b','a')])
"""
# Hand-written stress fixtures, not private provider output. Mimic the observed
# approximately 3 KB write payloads without copying the failed run's contents.
LONG_SOLUTION = MODEL_SOURCE + '# ' + 'x'*2900 + '\n'
LONG_TESTS = TEST_SOURCE + '# ' + 'y'*2900 + '\n'
WRONG = 'def stable_toposort(nodes, edges): return list(nodes)\n'


class SupervisorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='bounded-supervisor-synthetic-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.contract = Contract()
        self.objective = (Path(__file__).parent/'fixtures/stable-toposort/objective.txt').read_text()
        self.run = 'stable-toposort:A'
        self.ledger = AggregateBudget(self.root/'ledger.db', experiment_contract=dict(
            self.contract.data, planning_run_ids=['stable-toposort'],
            coding_run_ids=[self.run], frozen_coding_token_limit=RUN_TOKEN_LIMIT))
        self.ledger.control_run('coding', self.run, 'start')
        self.contacts = []

    def gateway(self, outputs):
        root = self.root/'gateway'
        root.mkdir()
        abort = threading.Event()
        def transport(url, raw):
            data = json.loads(raw)
            self.contacts.append(data)
            item = outputs[len(self.contacts)-1]
            if isinstance(item, dict):
                response = item
            else:
                response = dict(model=self.contract.data['model'], choices=[{
                    'finish_reason':'tool_calls', 'message':{'role':'assistant','content':None,
                    'tool_calls':[{'id':'synthetic_call','type':'function','function':{
                        'name':'submit_file', 'arguments':json.dumps({'content':item})}}]}}],
                    usage={'prompt_tokens':300,'completion_tokens':800,'total_tokens':1100})
            return 200, 'application/json', canonical(response)
        return live.build_gateway(root, self.contract, self.ledger, self.run, transport,
                                  'SYNTHETIC-LOCAL-TOKEN', abort)

    def check_handwritten_fixture(self, solution, tests, timeout):
        # These tests execute ONLY the hand-written fixtures declared above;
        # no real model output, real authority or credentials enter this test.
        self.assertIn(solution, (LONG_SOLUTION, MODEL_SOURCE, WRONG))
        self.assertIn(tests, (LONG_TESTS, TEST_SOURCE))
        work = Path(tempfile.mkdtemp(dir=self.root))
        (work/'solution.py').write_text(solution)
        (work/'local_self_test.py').write_text(tests)
        result = subprocess.run([sys.executable,'-B','-m','unittest','discover','-p','local_self_test.py'],
                                cwd=work,capture_output=True,timeout=timeout)
        count = re.search(rb'Ran (\d+) tests?', result.stderr)
        self.assertIsNotNone(count)
        return LocalCheck(result.returncode == 0, feedback='AssertionError: dependency or cycle',
                          tests=int(count.group(1)))

    def prototype(self, outputs, checker=None):
        gateway = self.gateway(outputs)
        return OfflineSupervisor(self.contract, synthetic_dispatch=gateway.handle,
                                 isolated_check=checker or self.check_handwritten_fixture)

    def bounds(self):
        with self.ledger.connect() as db:
            return db.execute("SELECT input_upper,output_upper FROM request_bounds ORDER BY reservation_id").fetchall()

    def test_long_writes_two_requests_and_no_closing_turn(self):
        s = self.prototype([LONG_SOLUTION, LONG_TESTS])
        result = s.run(self.objective)
        self.assertEqual((result.requests, result.repairs), (2,0))
        self.assertEqual(result.solution, LONG_SOLUTION)
        self.assertEqual(result.tests, LONG_TESTS)
        self.assertEqual(len(self.contacts), 2)
        for contact in self.contacts:
            self.assertEqual([m['role'] for m in contact['messages']], ['system','user'])
        self.assertNotIn('x'*2900, canonical(self.contacts[1]).decode())
        self.assertEqual(result.reserved_token_upper, sum(sum(b) for b in self.bounds()))
        self.assertLess(result.reserved_token_upper, 6000)
        with self.ledger.connect() as db:
            states = db.execute("SELECT state FROM transitions ORDER BY id").fetchall()
        self.assertEqual([s[0] for s in states], ['RESERVED','FORWARDED','SETTLED']*2)

    def test_bounded_repair_preserves_tests_and_does_not_close(self):
        s = self.prototype([WRONG, LONG_TESTS, LONG_SOLUTION])
        result = s.run(self.objective)
        self.assertEqual((result.requests, result.repairs), (3,1))
        self.assertEqual(result.tests, LONG_TESTS)
        self.assertEqual(result.solution, LONG_SOLUTION)
        repair = json.loads(self.contacts[2]['messages'][1]['content'])
        self.assertEqual(repair['local_tests'], LONG_TESTS)
        self.assertEqual(repair['solution'], WRONG)
        self.assertIn('AssertionError', repair['local_feedback'])
        self.assertLessEqual(result.reserved_token_upper, RUN_TOKEN_LIMIT)

    def test_malformed_submission_and_truncation_never_retry(self):
        # Replace the synthetic dispatcher with a scripted malformed return;
        # failures are terminal independently of provider/gateway validation.
        calls = []
        def broken(raw):
            calls.append(raw)
            return 200, 'application/json', canonical(dict(model=self.contract.data['model'],
                         choices=[{'finish_reason':'length','message':{'role':'assistant'}}]))
        s = OfflineSupervisor(self.contract, synthetic_dispatch=broken,
                              isolated_check=lambda *_: self.fail('must not grade'))
        with self.assertRaises(ValueError): s.run(self.objective)
        with self.assertRaisesRegex(ValueError,'replay_refused'): s.run(self.objective)
        self.assertEqual(len(calls),1)

    def test_local_infrastructure_failure_never_repairs(self):
        s = self.prototype([MODEL_SOURCE, TEST_SOURCE],
                           lambda *_: LocalCheck(False, infrastructure_failure=True))
        with self.assertRaisesRegex(ValueError,'infrastructure_failure'): s.run(self.objective)
        self.assertEqual(len(self.contacts),2)

    def test_exhausted_local_budget_refuses_repair_before_gateway(self):
        huge_solution = MODEL_SOURCE + '# ' + 'a'*7100 + '\n'
        huge_tests = TEST_SOURCE + '# ' + 'b'*7100 + '\n'
        s = self.prototype([huge_solution, huge_tests], lambda *_: LocalCheck(False, tests=3))
        # Actual file sizes make the fresh repair context exceed the frozen
        # aggregate bound. No manipulation of counters or ledger is needed.
        with self.assertRaisesRegex(ValueError,'frozen_token_limit'): s.run(self.objective)
        self.assertEqual(len(self.contacts),2)
        self.assertEqual(len(self.bounds()),2)

    def test_empty_checks_are_not_success(self):
        s = self.prototype([MODEL_SOURCE, TEST_SOURCE], lambda *_: LocalCheck(True))
        with self.assertRaisesRegex(ValueError, 'local_tests_invalid'):
            s.run(self.objective)
        self.assertEqual(len(self.contacts),2)

    def test_skipped_checks_are_not_success(self):
        s = self.prototype([MODEL_SOURCE, TEST_SOURCE], lambda *_: LocalCheck(True, tests=1, skipped=1))
        with self.assertRaisesRegex(ValueError, 'local_tests_invalid'):
            s.run(self.objective)
        self.assertEqual(len(self.contacts),2)

    def test_extra_or_wrong_tool_arguments_are_refused(self):
        def response(args):
            return 200, 'application/json', canonical(dict(model=self.contract.data['model'],
                        choices=[{'finish_reason':'tool_calls','message':{'role':'assistant','content':None,
                        'tool_calls':[{'type':'function','function':{'name':'submit_file','arguments':args}}]}}]))
        for args in ('{"content":"x=1","path":"/outside"}',
                     '{"content":"x=1","content":"x=2"}', '{"content":""}', '{"content":"syntax ?"}'):
            with self.subTest(args=args):
                calls = []
                def malformed(raw):
                    calls.append(raw)
                    return response(args)
                s = OfflineSupervisor(self.contract, synthetic_dispatch=malformed,
                                      isolated_check=lambda *_: self.fail('must not grade'))
                with self.assertRaises(ValueError): s.run(self.objective)
                self.assertEqual(len(calls),1)

    def stop_response(self, source=MODEL_SOURCE):
        return dict(model=self.contract.data['model'], choices=[{
            'finish_reason':'stop', 'message':{'role':'assistant','content':None,
            'tool_calls':[{'id':'synthetic_call','type':'function','function':{
                'name':'submit_file','arguments':json.dumps({'content':source})}}]}}],
            usage={'prompt_tokens':300,'completion_tokens':800,'total_tokens':1100})

    def test_observed_stop_with_one_complete_tool_call_through_gateway(self):
        # Only handwritten fixtures: the observed metadata shape, not Run 7
        # provider source. No historical artifact contents are incorporated.
        s = self.prototype([self.stop_response(MODEL_SOURCE),self.stop_response(TEST_SOURCE)])
        result = s.run(self.objective)
        self.assertEqual((result.requests,result.repairs),(2,0))
        self.assertEqual(result.solution,MODEL_SOURCE)
        self.assertEqual(result.tests,TEST_SOURCE)
        self.assertEqual(len(self.contacts),2)
        self.assertEqual(result.reserved_token_upper,sum(sum(b) for b in self.bounds()))

    def test_stop_does_not_admit_text_missing_wrong_or_multiple_calls(self):
        for variant in ('text','missing_calls','multiple_calls','wrong_name','wrong_type',
                        'extra_arg','non_object','duplicate_arg','invalid_python','truncated','filtered','unknown_finish'):
            with self.subTest(variant=variant):
                body = self.stop_response()
                choice = body['choices'][0]
                message = choice['message']
                call = message['tool_calls'][0]
                fn = call['function']
                if variant == 'text': message['content'] = 'unexpected'
                if variant == 'missing_calls': message['tool_calls'] = []
                if variant == 'multiple_calls': message['tool_calls'].append(call.copy())
                if variant == 'wrong_name': fn['name'] = 'other'
                if variant == 'wrong_type': call['type'] = 'other'
                if variant == 'extra_arg': fn['arguments'] = '{"content":"x=1","path":"extra"}'
                if variant == 'non_object': fn['arguments'] = '["content"]'
                if variant == 'duplicate_arg': fn['arguments'] = '{"content":"x=1","content":"x=2"}'
                if variant == 'invalid_python': fn['arguments'] = '{"content":"syntax ?"}'
                if variant == 'truncated': choice['finish_reason'] = 'length'
                if variant == 'filtered': choice['finish_reason'] = 'content_filter'
                if variant == 'unknown_finish': choice['finish_reason'] = 'other'
                with self.assertRaises(ValueError):
                    _parse_response(200,'application/json',canonical(body),self.contract.data['model'])

    def test_diagnostic_only_returns_fixed_controller_identifiers(self):
        self.assertEqual(supervisor_failure_code(ValueError('supervised_submission_required')),
                         'supervised_submission_required')
        self.assertIsNone(supervisor_failure_code(ValueError('synthetic private error contents')))
        self.assertIsNone(supervisor_failure_code(TypeError('supervised_submission_required')))
        self.assertIsNone(supervisor_failure_code(ValueError({'unexpected':'value'})))

    def test_deadline_expires_during_dispatch_without_follow_up(self):
        now = [0]
        calls = []
        def dispatch(raw):
            calls.append(raw)
            now[0] = 61
            return 500, 'application/json', b'{}'
        s = OfflineSupervisor(self.contract, synthetic_dispatch=dispatch,
                              isolated_check=lambda *_: self.fail('must not grade'),
                              monotonic=lambda: now[0])
        with self.assertRaisesRegex(TimeoutError,'supervised_deadline'): s.run(self.objective)
        self.assertEqual(len(calls),1)

    def test_second_failed_check_is_terminal(self):
        s = self.prototype([WRONG, TEST_SOURCE, WRONG])
        with self.assertRaisesRegex(ValueError,'local_tests_failed'): s.run(self.objective)
        self.assertEqual(len(self.contacts),3)


if __name__ == '__main__':
    unittest.main()
