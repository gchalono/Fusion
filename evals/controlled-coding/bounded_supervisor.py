"""Bounded stateless file generation, no built-in transport.

The existing Pi experiment and all historical authority remain unchanged. A
caller supplies an authorized gateway dispatcher and isolated local checker.
Passing local tests produces an ungraded candidate, not independent acceptance.
"""
from dataclasses import dataclass
import json
import time

from contract import canonical

RUN_TOKEN_LIMIT = 16000
MAX_REQUESTS = 3  # solution, tests, at most one repair; no closing inference
OUTPUT_ALLOWANCE = 1024
MAX_FILE_BYTES = 8192

# Controller failures are reported separately from gateway failures. Only
# these fixed identifiers may appear in a private diagnostic.
SUPERVISOR_FAILURES = frozenset({
    'duplicate_submission_key', 'supervised_gateway_response_failed',
    'supervised_response_shape', 'supervised_submission_required',
    'supervised_submission_shape', 'supervised_file_size_or_content',
    'supervised_invalid_submission', 'supervised_deadline',
    'supervised_request_limit', 'supervised_frozen_token_limit',
    'supervised_local_infrastructure_failure', 'supervised_local_tests_invalid',
    'supervised_replay_refused', 'supervised_objective_size',
    'supervised_local_tests_failed',
})


def supervisor_failure_code(error):
    if type(error) not in (ValueError, TimeoutError) or len(error.args) != 1:
        return None
    code = error.args[0]
    return code if type(code) is str and code in SUPERVISOR_FAILURES else None


@dataclass(frozen=True)
class LocalCheck:
    passed: bool
    infrastructure_failure: bool = False
    feedback: str = ''
    tests: int = 0
    skipped: int = 0


@dataclass(frozen=True)
class Candidate:
    solution: str
    tests: str
    repairs: int
    requests: int
    reserved_token_upper: int
    classification: str = 'LOCALLY_TESTED_NOT_INDEPENDENTLY_GRADED'


def _unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('duplicate_submission_key')
        value[key] = item
    return value


def _parse_response(status, content_type, raw, model):
    if status != 200 or 'application/json' not in content_type or len(raw) > 65536:
        raise ValueError('supervised_gateway_response_failed')
    try:
        body = json.loads(raw, object_pairs_hook=_unique_object)
        if body['model'] != model or len(body['choices']) != 1:
            raise ValueError('supervised_response_shape')
        choice = body['choices'][0]
        message = choice['message']
        calls = message['tool_calls']
        # A completed provider response may carry 'stop' with one complete
        # function call (observed in Run 7). Accept only that exact payload;
        # pure text, truncation, filtering and malformed calls remain invalid.
        if (choice['finish_reason'] not in ('tool_calls','stop') or message['role'] != 'assistant'
                or not isinstance(calls,list) or len(calls) != 1
                or message.get('content') not in (None, '')
                or calls[0]['type'] != 'function'
                or calls[0]['function']['name'] != 'submit_file'):
            raise ValueError('supervised_submission_required')
        args = json.loads(calls[0]['function']['arguments'], object_pairs_hook=_unique_object)
        if not isinstance(args,dict) or set(args) != {'content'} or not isinstance(args['content'], str):
            raise ValueError('supervised_submission_shape')
        content = args['content']
        if not content.strip() or len(content.encode('utf-8')) > MAX_FILE_BYTES or '\x00' in content:
            raise ValueError('supervised_file_size_or_content')
        # Compile without importing or executing model-generated code.
        compile(content, '<candidate>', 'exec')
        return content
    except (KeyError, TypeError, IndexError, SyntaxError, UnicodeError, json.JSONDecodeError):
        raise ValueError('supervised_invalid_submission') from None


class BoundedSupervisor:
    """One-shot sandbox-side protocol. No HTTP, credential or launch code here."""

    def __init__(self, contract, *, dispatch, isolated_check, monotonic=time.monotonic):
        self.contract = contract
        self.dispatch = dispatch
        self.check = isolated_check
        self.clock = monotonic
        self.requests = 0
        self.tokens = 0
        self.started = False

    def _remaining(self):
        wait = self.deadline - self.clock()
        if wait <= 0:
            raise TimeoutError('supervised_deadline')
        return wait

    def _submit(self, objective, instruction, *, repair_source=None, tests=None, feedback=''):
        self._remaining()
        if self.requests >= MAX_REQUESTS:
            raise ValueError('supervised_request_limit')
        data = {'objective': objective, 'instruction': instruction}
        if repair_source is not None:
            data.update(solution=repair_source, local_tests=tests, local_feedback=feedback)
        body = {
            'model': self.contract.data['model'],
            'messages': [
                {'role': 'system', 'content': 'Return exactly one submit_file tool call containing the requested Python file. No conversation, additional tool, or closing response.'},
                {'role': 'user', 'content': canonical(data).decode()},
            ],
            'tools': [{'type': 'function', 'function': {
                'name': 'submit_file', 'description': 'Submit the full content of the single requested file.',
                'parameters': {'type': 'object', 'properties': {'content': {'type': 'string'}},
                               'required': ['content'], 'additionalProperties': False}}}],
            'tool_choice': {'type': 'function', 'function': {'name': 'submit_file'}},
            'parallel_tool_calls': False, 'stream': False, 'max_tokens': OUTPUT_ALLOWANCE,
        }
        raw, bounds = self.contract.prepare(canonical(body))
        reserved = bounds['input_token_upper_bound'] + bounds['output_token_upper_bound']
        if self.tokens + reserved > RUN_TOKEN_LIMIT:
            raise ValueError('supervised_frozen_token_limit')
        # Reserve locally before the supplied dispatcher. Its independent gateway
        # must also enforce the actual experiment ledger, deadline and cost bound.
        self.tokens += reserved
        self.requests += 1
        result = self.dispatch(raw)
        self._remaining()
        return _parse_response(*result, self.contract.data['model'])

    def _local_check(self, solution, tests):
        result = self.check(solution, tests, min(5, self._remaining()))
        self._remaining()
        if (not isinstance(result, LocalCheck) or type(result.passed) is not bool
                or type(result.infrastructure_failure) is not bool
                or not isinstance(result.feedback, str) or result.infrastructure_failure):
            raise ValueError('supervised_local_infrastructure_failure')
        if (type(result.tests) is not int or result.tests <= 0
                or type(result.skipped) is not int or result.skipped != 0):
            raise ValueError('supervised_local_tests_invalid')
        return result

    def run(self, objective):
        if self.started:
            raise ValueError('supervised_replay_refused')
        self.started = True
        if not isinstance(objective, str) or not objective.strip() or len(objective.encode()) > 4096:
            raise ValueError('supervised_objective_size')
        self.deadline = self.clock() + min(60, self.contract.data['coding_seconds'])
        solution = self._submit(objective, 'Implement the requested function(s) in solution.py.')
        tests = self._submit(objective, 'Write local_self_test.py using unittest and importing solution.py. Cover boundaries, invalid/empty inputs and interactions. Derive tests solely from the public objective.')
        checked = self._local_check(solution, tests)
        repairs = 0
        if not checked.passed:
            # Only bounded, caller-redacted local feedback; no hidden test data.
            # The test source stays immutable across the optional repair.
            solution = self._submit(objective, 'Repair solution.py only; keep the provided local tests unchanged.',
                                    repair_source=solution, tests=tests, feedback=checked.feedback[:256])
            repairs = 1
            checked = self._local_check(solution, tests)
            if not checked.passed:
                raise ValueError('supervised_local_tests_failed')
        return Candidate(solution, tests, repairs, self.requests, self.tokens)


class OfflineSupervisor(BoundedSupervisor):
    """Compatibility wrapper for the explicitly local synthetic integration."""

    def __init__(self, contract, *, synthetic_dispatch, isolated_check, monotonic=time.monotonic):
        super().__init__(contract, dispatch=synthetic_dispatch, isolated_check=isolated_check, monotonic=monotonic)
