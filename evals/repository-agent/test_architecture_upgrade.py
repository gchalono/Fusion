"""Offline unit and authored-control checks; no untrusted host execution."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from architecture_controller import Limits, ScriptedRuntime, run
from benchmark_tasks import cases
from benchmark_suite import compare
from context_engine import RepositoryContext
from checkpoint_recovery import recover
from multifile_benchmark import TASKS, benchmark, fixture, scripted
from repository_agent import Refused, Snapshot, canonical, digest
from requirement_evidence import Requirement, Specification
from surgical_edits import apply_edits


def authored_only(workspace):
    # Check every file, including tests; allow a partial combination only of
    # known hand-authored baseline/fixed source for the same fixture.
    from benchmark_suite import public_tests
    paths={str(p.relative_to(workspace)):p.read_bytes()
           for p in workspace.rglob("*") if p.is_file()}
    for spec in TASKS:
        baseline={p:v.encode() for p,v in spec.baseline.items()}
        repaired={p:v.encode() for p,v in spec.repaired.items()}
        baseline["tests/test_public.py"]=repaired["tests/test_public.py"]=public_tests(spec).encode()
        if paths.keys()==baseline.keys() and all(raw in (baseline[p],repaired[p]) for p,raw in paths.items()):
            return
    raise AssertionError("only authored fixture code may run in host controls")


def trusted_check(workspace, timeout):
    authored_only(workspace)
    code = """
import sys, unittest, json, os
sys.path.insert(0, sys.argv[1])
with open(os.devnull, 'w') as quiet:
    r=unittest.TextTestRunner(stream=quiet).run(unittest.defaultTestLoader.discover(sys.argv[1]+'/tests'))
print(json.dumps({'tests':r.testsRun,'failed':len(r.failures),'errors':len(r.errors),'skipped':len(r.skipped),'expected_failures':len(r.expectedFailures),'unexpected_successes':len(r.unexpectedSuccesses),'failure_ids':[x.id() for x,_ in r.failures],'error_ids':[x.id() for x,_ in r.errors]}))
"""
    return json.loads(subprocess.check_output([sys.executable,"-I","-B","-c",code,str(workspace)],
                                               timeout=timeout,env={"PATH":"/usr/bin:/bin"}))


def trusted_probe(workspace, timeout, payload):
    authored_only(workspace)
    code = """
import sys,json
sys.path.insert(0,sys.argv[1])
from solution import solve
sys.path.insert(0,sys.argv[2])
from benchmark_probe import observe
print(json.dumps(observe(json.load(sys.stdin),solve)))
"""
    return json.loads(subprocess.check_output([sys.executable,"-I","-B","-c",code,
        str(workspace),str(Path(__file__).resolve().parent)],input=payload,timeout=timeout,
        env={"PATH":"/usr/bin:/bin"}))


class ArchitectureTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.spec=TASKS[0]
        self.repo=self.root/"repo"
        self.snapshot=fixture(self.spec,self.repo)

    def test_context_dependency_and_incremental_refresh(self):
        c=RepositoryContext(self.snapshot)
        self.assertEqual(c.dependencies()["solution.py"],("policy.py","service.py"))
        self.assertIn(("policy.py","normalize",1),c.search_symbols("normalize"))
        self.assertEqual(c.refresh(self.snapshot.files),0)
        files=dict(self.snapshot.files)
        files["policy.py"]=self.spec.repaired["policy.py"].encode()
        self.assertEqual(c.refresh(files),1)
        self.assertEqual(c.refresh(files),0)
        self.assertLess(c.rank("normalize sku policy").index("policy.py"),
                        c.rank("normalize sku policy").index("extras/module_00.py"))
        with self.assertRaises(Refused): c.refresh({"policy.py":b""})

    def test_context_budget_and_required_files(self):
        files=self.snapshot.files
        context=RepositoryContext(self.snapshot)
        bundle=context.retrieve(files,"order rollup",2400)
        self.assertLessEqual(len(canonical(bundle)),2400)
        self.assertTrue({"policy.py","service.py","tests/test_public.py"} <= set(bundle["files"]))
        with self.assertRaises(Refused): context.retrieve(files,"order",20)

    def edit(self,p,old,new):
        return {"path":p,"sha256":digest(self.snapshot.files[p]),"old":old,"new":new}

    def test_atomic_targeted_edit_two_files(self):
        first=self.edit("policy.py","return sku,qty*price","return sku.upper(),qty*price")
        second=self.edit("service.py","return dict(rows)","return dict(reversed(rows))")
        candidate=apply_edits(self.snapshot,self.snapshot.files,[first,second])
        self.assertIn(b"sku.upper()",candidate["policy.py"])
        self.assertIn(b"reversed",candidate["service.py"])
        self.assertEqual(self.snapshot.files["policy.py"],self.spec.baseline["policy.py"].encode())

    def test_stale_or_invalid_second_edit_discards_batch(self):
        first=self.edit("policy.py","return sku,qty*price","return sku.upper(),qty*price")
        stale={**self.edit("service.py","return dict(rows)","return {}"),"sha256":"0"*64}
        with self.assertRaisesRegex(Refused,"stale_edit"):
            apply_edits(self.snapshot,self.snapshot.files,[first,stale])
        self.assertEqual(self.snapshot.files["policy.py"],self.spec.baseline["policy.py"].encode())

    def test_ambiguity_and_test_write_refused(self):
        with self.assertRaisesRegex(Refused,"ambiguous_or_missing_edit"):
            apply_edits(self.snapshot,self.snapshot.files,[self.edit("policy.py","sku","x")])
        with self.assertRaisesRegex(Refused,"surgical_scope"):
            apply_edits(self.snapshot,self.snapshot.files,[self.edit("tests/test_public.py","import unittest","")])
        with self.assertRaisesRegex(Refused,"invalid_python_edit"):
            apply_edits(self.snapshot,self.snapshot.files,[self.edit("service.py","return dict(rows)","return (")])

    def test_spec_gate_stale_requirement_and_candidate(self):
        a=Requirement("normalize","Normalize SKU",("normalization",))
        b=Requirement("total","Sum totals",("sum",),("normalize",))
        s=Specification([a,b])
        candidate="1"*64
        evidence=[{"requirement":r.id,"version":s.versions[r.id],"candidate":candidate,
                   "criterion":r.criteria[0],"verifier":"protected-tests","passed":True,"artifact":"2"*64}
                  for r in (a,b)]
        self.assertTrue(s.gate(candidate,evidence,{"protected-tests"})["accepted"])
        self.assertFalse(s.gate("3"*64,evidence,{"protected-tests"})["accepted"])
        self.assertFalse(s.gate(candidate,evidence,{"other"})["accepted"])
        changed=Specification([Requirement("normalize","Normalize and trim",("normalization",)),b])
        self.assertNotEqual(s.versions["total"],changed.versions["total"])
        self.assertFalse(changed.gate(candidate,evidence,{"protected-tests"})["accepted"])
        with self.assertRaises(Refused):
            Specification([Requirement("a","cyclic",("test",),("a",))])

    def attempt(self, runtime, *, arm="fusion", limits=Limits()):
        v=cases(self.spec,123)
        return run(self.repo,self.snapshot,self.spec.objective,v,self.root/"attempt",arm=arm,
            runtime=runtime,checker=trusted_check,probe=trusted_probe,compare=lambda v,a:compare(self.spec,v,a),
            limits=limits)

    def test_partial_repair_and_checkpoint(self):
        result=self.attempt(scripted(self.spec,"fusion",partial=True))
        self.assertEqual(result["state"],"REVIEW_REQUIRED")
        self.assertEqual(result["requests"],2)
        self.assertEqual(result["independent_passed"],12)
        self.assertEqual(result["changed_files"],["policy.py","service.py"])
        checkpoint=json.loads((self.root/"attempt/checkpoint-01.json").read_text())
        self.assertEqual(checkpoint["changed"],["policy.py"])
        self.assertEqual(checkpoint["state"],"UNVERIFIED")
        recovered=recover(self.snapshot,self.root/"attempt/checkpoint-01.json")
        self.assertEqual(recovered["policy.py"],self.spec.repaired["policy.py"].encode())
        self.assertEqual(recovered["service.py"],self.snapshot.files["service.py"])
        self.assertTrue(result["requirements_verified"]["behavior"])
        with (self.root/"attempt/checkpoint-01.patch").open("ab") as f:
            f.write(b"tamper")
        with self.assertRaisesRegex(Refused,"checkpoint_integrity"):
            recover(self.snapshot,self.root/"attempt/checkpoint-01.json")

    def test_truncated_after_checkpoint_does_not_submit(self):
        good=scripted(self.spec,"fusion",partial=True)
        def handler(req):
            return good.complete(req) if req["remaining_requests"]==3 else {"finish":"length","edits":[]}
        result=self.attempt(ScriptedRuntime(handler))
        self.assertEqual(result["state"],"INCOMPLETE")
        self.assertEqual(result["failure"],"truncated_or_invalid_response")
        self.assertTrue((self.root/"attempt/checkpoint-01.patch").exists())
        self.assertFalse((self.root/"attempt/candidate.patch").exists())

    def test_no_private_cases_in_request_and_matched_limits(self):
        good=scripted(self.spec,"standalone")
        def handler(req):
            self.assertEqual(set(req),{"objective","arm","context","editable","feedback","remaining_requests"})
            self.assertNotIn("heldout",req["context"])
            self.assertEqual(req["remaining_requests"],1)
            return good.complete(req)
        result=self.attempt(ScriptedRuntime(handler),arm="standalone",limits=Limits(requests=1))
        self.assertEqual(result["state"],"REVIEW_REQUIRED")
        self.assertEqual(result["requests"],1)

    def test_independent_rejection_even_when_local_passes(self):
        vectors=cases(self.spec,123)
        def bad_probe(workspace,timeout,payload):
            return [{"value":"wrong","unchanged":True} for _ in json.loads(payload)]
        result=run(self.repo,self.snapshot,self.spec.objective,vectors,self.root/"reject",arm="fusion",
            runtime=scripted(self.spec,"fusion"),checker=trusted_check,probe=bad_probe,
            compare=lambda v,a:compare(self.spec,v,a))
        self.assertTrue(result["local_passed"])
        self.assertEqual(result["state"],"INDEPENDENT_REJECTION")
        self.assertEqual(result["independent_passed"],0)
        self.assertFalse(result["requirements_verified"]["behavior"])

    def test_paired_suite(self):
        summary=benchmark(self.root/"paired",seed=123,checker=trusted_check,probe=trusted_probe)
        self.assertEqual(summary["paid_model_requests"],0)
        for r in summary["arms"].values():
            self.assertEqual(r["accepted"],4)
            self.assertEqual(r["independent_passed"],48)
            self.assertEqual(r["scripted_requests"],8)
        results=json.loads((self.root/"paired/summary.json").read_text())["results"]
        for a,b in zip(results[::2],results[1::2]):
            self.assertEqual(a["baseline_sha256"],b["baseline_sha256"])
            self.assertEqual(a["case_sha256"],b["case_sha256"])


if __name__=="__main__":
    unittest.main()
