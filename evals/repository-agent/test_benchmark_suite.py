"""Offline controls, plus optional real namespace smoke in Codespaces."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import benchmark_suite as suite
from benchmark_tasks import TASKS, cases
from repository_agent import canonical, Refused


# This host subprocess helper executes ONLY the hand-authored fixture controls.
# It is not an alternative execution path for real model output or user code.
OVERFIT = """def solve(value):
    return {"  Hello   WORLD ": "hello-world", "FOO\\tBar": "foo-bar", "   ": ""}.get(value, "wrong")
"""
ALLOWED = {}
for spec in TASKS:
    for name in spec.baseline:
        ALLOWED.setdefault(name, set()).update((spec.baseline[name],spec.repaired[name]))
ALLOWED["solution.py"].add(OVERFIT)


def authored_only(workspace):
    for name in ("solution.py", "helper.py"):
        path = workspace/name
        if path.exists() and path.read_text() not in ALLOWED[name]:
            raise AssertionError("non-authored code cannot run in host test")


def trusted_check(workspace, timeout):
    authored_only(workspace)
    code = '''
import sys, unittest, json, os
sys.path.insert(0, sys.argv[1])
with open(os.devnull, 'w') as quiet:
    result=unittest.TextTestRunner(stream=quiet).run(unittest.defaultTestLoader.discover(sys.argv[1]+'/tests'))
print(json.dumps({'tests':result.testsRun,'failed':len(result.failures),'errors':len(result.errors),'skipped':len(result.skipped),'expected_failures':len(result.expectedFailures),'unexpected_successes':len(result.unexpectedSuccesses),'failure_ids':[x.id() for x,_ in result.failures],'error_ids':[x.id() for x,_ in result.errors]}))
'''
    return json.loads(subprocess.check_output([sys.executable, "-I", "-B", "-c", code, str(workspace)],
                                              timeout=timeout))


def trusted_probe(workspace, timeout, payload):
    authored_only(workspace)
    code = '''
import sys,json
sys.path.insert(0, sys.argv[1])
from solution import solve
sys.path.insert(0, sys.argv[2])
from benchmark_probe import observe
print(json.dumps(observe(json.load(sys.stdin), solve)))
'''
    return json.loads(subprocess.check_output([sys.executable,"-I","-B","-c",code,str(workspace),
                        str(Path(__file__).resolve().parent)], input=payload, timeout=timeout))


class SuiteTests(unittest.TestCase):
    def test_ten_task_controls(self):
        with tempfile.TemporaryDirectory() as tmp:
            summary = suite.run_offline(Path(tmp)/"run", seed=20261218, checker=trusted_check, probe=trusted_probe)
            self.assertEqual(summary["tasks"], 10)
            self.assertEqual(summary["local_passed"], 10)
            self.assertEqual(summary["independent_accepted"], 10)
            self.assertEqual(summary["independent_passed"], 120)
            self.assertEqual(summary["scripted_requests"], 10)
            self.assertEqual(summary["paid_model_requests"], 0)
            for r in summary["results"]:
                self.assertEqual(r["model_rounds"], 1)

    def test_distinct_heldout_vectors(self):
        for spec in TASKS:
            for seed in (1, 2, 20261218):
                held = cases(spec, seed)
                self.assertEqual(len(set(map(canonical, held))), 12)
                self.assertFalse(set(map(canonical, held)) & set(map(canonical, spec.public_inputs)))
                self.assertEqual(held, cases(spec, seed))

    def test_overfit_public_pass_independent_reject(self):
        spec = TASKS[0]
        def dispatch(raw, timeout):
            return 200, "application/json", canonical({"model": suite.MODEL,
                "usage": {"prompt_tokens":1,"completion_tokens":1,"total_tokens":2},
                "choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":None,
                    "tool_calls":[{"type":"function","function":{"name":"replace_files",
                    "arguments":canonical({"edits":[{"path":"solution.py","content":OVERFIT}]}).decode()}}]}}]})
        with tempfile.TemporaryDirectory() as tmp:
            result = suite.attempt(spec, root=Path(tmp)/"run", seed=17, model=suite.MODEL, dispatch=dispatch,
                                   checker=trusted_check, probe=trusted_probe)
            self.assertTrue(result["local_passed"])
            self.assertEqual(result["state"], "INDEPENDENT_REJECTION")
            self.assertEqual(result["independent_passed"], 0)

    def test_provider_refusal_preserved_no_patch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)/"run"
            result = suite.attempt(TASKS[0], root=root, seed=17, model=suite.MODEL,
                                  dispatch=lambda raw, timeout: (503,"application/json",b"{}"),
                                  checker=trusted_check, probe=trusted_probe)
            self.assertEqual(result["state"], "INCOMPLETE")
            self.assertEqual(result["model_rounds"], 1)
            self.assertFalse((root/"review/candidate.patch").exists())
            self.assertTrue((root/"result.json").exists())

    def test_selection_and_existing_output_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"new"
            with self.assertRaises(Refused):
                suite.run_offline(path, seed=1, selected=["normalize-slug","normalize-slug"])
            self.assertFalse(path.exists())
            path.mkdir()
            with self.assertRaises(FileExistsError):
                suite.run_offline(path, seed=1)

    def test_real_namespace_suite(self):
        if os.environ.get("FUSION_BENCHMARK_NAMESPACE_TEST") != "1":
            self.skipTest("requires Bubblewrap network namespace; run explicit opt-in on Codespaces")
        with tempfile.TemporaryDirectory() as tmp:
            summary = suite.run_offline(Path(tmp)/"run", seed=20261218)
            self.assertEqual(summary["independent_accepted"], 10)
            self.assertEqual(summary["independent_passed"], 120)


if __name__ == "__main__":
    unittest.main()
