"""Behavioral regression and offline 60-task control verification."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import batch_repair
import benchmark_suite as suite
import benchmark_v2 as v2
from benchmark_tasks import TASK_BY_ID, cases
from benchmark_v2_tasks import NEW_TASKS
from model_adapter import MAX_INPUT
from repository_agent import canonical
import test_benchmark_suite as trusted

# FNXC:RepositoryRepair 2026-12-19-18:50:
# This authored representative partial fix passes the old public examples
# but incorrectly fills disjoint gaps. It is not the earlier model output.
BOUNDING_SPAN = """def solve(intervals):
    if not intervals:
        return 0
    return max(right for left, right in intervals)-min(left for left, right in intervals)
"""


# Minimal independent reproduction of the observed in-place sorting bug, not
# the original model response or any held-out examples.
MUTATING_INTERVAL = """def solve(intervals):
    intervals.sort()
    total = 0
    end = None
    for left,right in intervals:
        if end is None or left > end:
            total += right-left
            end = right
        elif right > end:
            total += right-end
            end = right
    return total
"""


MUTATING_MEDIAN = """def solve(data):
    if not data:
        return None
    data.sort()
    n=len(data)
    return data[n//2] if n%2 else (data[n//2-1]+data[n//2])/2
"""


def allowlist():
    permitted = {path:set(values) for path,values in trusted.ALLOWED.items()}
    for spec in v2.CATALOG.values():
        for path in spec.baseline:
            permitted.setdefault(path,set()).update((spec.baseline[path],spec.repaired[path]))
    permitted["solution.py"].update((BOUNDING_SPAN,MUTATING_MEDIAN,MUTATING_INTERVAL))
    return permitted


def reply(content, model=suite.MODEL):
    return 200,"application/json",canonical({
        "model":model,"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2},
        "choices":[{"finish_reason":"tool_calls","message":{
            "role":"assistant","content":None,"tool_calls":[{
                "type":"function","function":{"name":"replace_files",
                    "arguments":canonical({"edits":[{"path":"solution.py","content":content}]}).decode()}
            }]}}]})


class SuccessorTests(unittest.TestCase):
    def test_catalog_is_new_and_v1_remains_unchanged(self):
        self.assertEqual(len(v2.CATALOG),60)
        self.assertEqual(len(NEW_TASKS),50)
        self.assertEqual(len({s.id for s in NEW_TASKS}),50)
        self.assertFalse(set(TASK_BY_ID)&{s.id for s in NEW_TASKS})
        for old in TASK_BY_ID.values():
            new=v2.CATALOG[old.id]
            self.assertEqual(new.baseline,old.baseline)
            self.assertEqual(new.objective,old.objective+" Leave input data unchanged.")
            self.assertGreater(len(new.public_inputs),len(old.public_inputs))
            self.assertEqual(new.public_inputs[:len(old.public_inputs)],old.public_inputs)

    def test_fresh_heldout_cases_never_duplicate_public_inputs(self):
        for spec in v2.CATALOG.values():
            for seed in (19,71,20261219):
                held=cases(spec,seed)
                self.assertEqual(len(set(map(canonical,held))),12,spec.id)
                self.assertFalse(set(map(canonical,held))&set(map(canonical,spec.public_inputs)),spec.id)

    def test_interval_representative_gap_requires_second_development_round(self):
        old=TASK_BY_ID["interval-coverage"]
        spec=v2.CATALOG[old.id]
        with tempfile.TemporaryDirectory() as tmp, patch.object(trusted,"ALLOWED",allowlist()):
            root=Path(tmp)
            original=suite.attempt(old,root=root/"old",seed=19,model=suite.MODEL,
                dispatch=lambda raw,remaining:reply(BOUNDING_SPAN),
                checker=trusted.trusted_check,probe=trusted.trusted_probe)
            self.assertTrue(original["local_passed"])
            self.assertEqual(original["state"],"INDEPENDENT_REJECTION")
            requests=[]
            def dispatch(raw,remaining):
                req=json.loads(raw)
                ctx=json.loads(req["messages"][1]["content"])
                requests.append(ctx)
                self.assertLessEqual(len(raw),MAX_INPUT)
                self.assertEqual(req["messages"][0]["content"],batch_repair.EDGE_CASE_SYSTEM)
                self.assertEqual(set(ctx),{"objective","files","editable","test_feedback","remaining_rounds"})
                self.assertEqual(set(ctx["files"]),{"solution.py","tests/test_public.py"})
                self.assertEqual(ctx["files"]["tests/test_public.py"],suite.public_tests(spec))
                if len(requests)==1: return reply(BOUNDING_SPAN)
                self.assertEqual(ctx["files"]["solution.py"],BOUNDING_SPAN)
                self.assertGreater(ctx["test_feedback"]["counts"]["failed"],0)
                self.assertTrue(ctx["test_feedback"]["failures"])
                self.assertTrue(all(f["source_path"]=="tests/test_public.py" for f in ctx["test_feedback"]["failures"]))
                # Only original public assertion lines, not independent case
                # reports, are available in this second model request.
                return reply(spec.repaired["solution.py"])
            improved=suite.attempt(spec,root=root/"new",seed=19,model=suite.MODEL,dispatch=dispatch,
                checker=trusted.trusted_check,probe=trusted.trusted_probe,system=batch_repair.EDGE_CASE_SYSTEM)
            self.assertEqual(len(requests),2)
            self.assertEqual(improved["state"],"REVIEW_REQUIRED")
            self.assertEqual(improved["independent_passed"],12)

    def test_observed_interval_mutation_symptom_is_repaired(self):
        old=TASK_BY_ID["interval-coverage"]
        spec=v2.CATALOG[old.id]
        with tempfile.TemporaryDirectory() as tmp, patch.object(trusted,"ALLOWED",allowlist()):
            root=Path(tmp)
            old_result=suite.attempt(old,root=root/"old",seed=19,model=suite.MODEL,
                dispatch=lambda raw,remaining:reply(MUTATING_INTERVAL),
                checker=trusted.trusted_check,probe=trusted.trusted_probe)
            self.assertTrue(old_result["local_passed"])
            self.assertEqual(old_result["state"],"INDEPENDENT_REJECTION")
            rounds=[]
            def dispatch(raw,remaining):
                ctx=json.loads(json.loads(raw)["messages"][1]["content"])
                rounds.append(ctx)
                self.assertIn("Leave input data unchanged.",ctx["objective"])
                if len(rounds)==1:
                    return reply(MUTATING_INTERVAL)
                self.assertGreater(ctx["test_feedback"]["counts"]["failed"],0)
                self.assertTrue(ctx["test_feedback"]["failures"])
                return reply(spec.repaired["solution.py"])
            result=suite.attempt(spec,root=root/"new",seed=19,model=suite.MODEL,dispatch=dispatch,
                checker=trusted.trusted_check,probe=trusted.trusted_probe,system=batch_repair.EDGE_CASE_SYSTEM)
            self.assertEqual(len(rounds),2)
            self.assertEqual(result["state"],"REVIEW_REQUIRED")
            self.assertEqual(result["independent_passed"],12)

    def test_mutation_is_development_failure_and_repaired(self):
        spec=v2.CATALOG["median-value"]
        attempts=[]
        def dispatch(raw,remaining):
            ctx=json.loads(json.loads(raw)["messages"][1]["content"])
            attempts.append(ctx)
            if len(attempts)==1: return reply(MUTATING_MEDIAN)
            self.assertGreater(ctx["test_feedback"]["counts"]["failed"],0)
            self.assertTrue(ctx["test_feedback"]["failures"])
            return reply(spec.repaired["solution.py"])
        with tempfile.TemporaryDirectory() as tmp, patch.object(trusted,"ALLOWED",allowlist()):
            result=suite.attempt(spec,root=Path(tmp)/"run",seed=73,model=suite.MODEL,
                dispatch=dispatch,checker=trusted.trusted_check,probe=trusted.trusted_probe,
                system=batch_repair.EDGE_CASE_SYSTEM)
        self.assertEqual(len(attempts),2)
        self.assertEqual(result["state"],"REVIEW_REQUIRED")
        self.assertEqual(result["independent_passed"],12)

    def test_full_successor_scripted_controls(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(trusted,"ALLOWED",allowlist()):
            summary=v2.run(Path(tmp)/"run",seed=20261219,
                checker=trusted.trusted_check,probe=trusted.trusted_probe)
            unsuccessful=[(r["task_id"],r["state"],r.get("failure"),r["independent_passed"])
                          for r in summary["results"] if r["state"]!="REVIEW_REQUIRED"]
            self.assertEqual(unsuccessful,[])
            self.assertEqual(summary["classification"],v2.CLASSIFICATION)
            self.assertEqual(summary["tasks"],60)
            self.assertEqual(summary["local_passed"],60)
            self.assertEqual(summary["independent_accepted"],60)
            self.assertEqual(summary["independent_passed"],720)
            self.assertEqual(summary["scripted_requests"],60)
            self.assertEqual(summary["paid_model_requests"],0)

    @unittest.skipUnless(os.environ.get("FUSION_BENCHMARK_V2_NAMESPACE_TEST")=="1",
                         "requires actual Bubblewrap network namespace")
    def test_real_namespace_successor(self):
        with tempfile.TemporaryDirectory() as tmp:
            summary=v2.run(Path(tmp)/"run",seed=20261219)
            self.assertEqual(summary["independent_accepted"],60)
            self.assertEqual(summary["independent_passed"],720)

if __name__=="__main__":
    unittest.main()
