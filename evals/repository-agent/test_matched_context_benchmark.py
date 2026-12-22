"""Deterministic matched plan and public dependency closure controls."""
import json
from pathlib import Path
import tempfile
import unittest

from adaptive_policy import choose
from benchmark_tasks import cases
from context_engine import RepositoryContext
from matched_context_benchmark import cohort, freeze_plan, run_wire, request, CONTEXT_CAP, TASKS, seed_for
from repository_agent import canonical, Snapshot, Refused
from luna_adaptive_protocol import encode


class MatchedTests(unittest.TestCase):
    def test_known_import_closure_is_mandatory(self):
        files={"solution.py":b"from internal import helper\n",
               "internal.py":b"from further import helper\n",
               "further.py":b"def helper(x):\n    return x\n",
               "tests/test_public.py":b"from solution import helper\n",
               "extras/d.py":b"# unrelated\n"*200}
        snap=Snapshot("0"*40,files,tuple(sorted(files)),frozenset({"solution.py"}))
        index=RepositoryContext(snap)
        expected=set(files)-{"extras/d.py"}
        self.assertEqual(index.required_paths(files),expected)
        route=choose(snap,files,index,"helper",600)
        self.assertEqual(route.mode,"ranked")
        self.assertTrue(expected<=set(route.context["files"]))
        self.assertLessEqual(len(canonical(route.context)),600)
        with self.assertRaises(Refused): choose(snap,files,index,"helper",20)

    def test_plan_exact_pairs_alternating_and_unsigned(self):
        plan=freeze_plan(10)
        self.assertEqual(plan,freeze_plan(10))
        self.assertEqual(plan["max_requests"],108)
        self.assertEqual(plan["paid_requests"],0)
        self.assertIn("UNSIGNED",plan["classification"])
        for i,(a,b) in enumerate(zip(plan["trials"][::2],plan["trials"][1::2])):
            self.assertEqual(a["arm"],"standalone" if i%2==0 else "adaptive")
            self.assertNotEqual(a["arm"],b["arm"])
            self.assertEqual((a["baseline"],a["case_hash"],a["editable"]),(b["baseline"],b["case_hash"],b["editable"]))

    def test_expanded_preserves_contract_and_scope(self):
        for (spec,snap,stratum),original in zip(cohort(),TASKS):
            self.assertEqual(spec.id,original.id)
            self.assertEqual(spec.objective,original.objective)
            self.assertEqual(spec.public_inputs,original.public_inputs)
            self.assertEqual(cases(spec,seed_for(42,spec.id)),cases(original,seed_for(42,spec.id)))
            self.assertEqual(snap.editable,frozenset(original.baseline))
            baseline,_,_=request(spec,snap,"standalone")
            adaptive,fmt,mode=request(spec,snap,"adaptive")
            if stratum=="expanded":
                self.assertEqual((fmt,mode),("surgical","ranked"))
                self.assertLess(len(encode(adaptive)),len(encode(baseline)))
                self.assertLessEqual(len(canonical(adaptive["context"])),CONTEXT_CAP)
            else:
                self.assertEqual(encode(adaptive),encode(baseline))

    def test_wire_all_fifty_pairs_identical_candidates(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/"wire"
            result=run_wire(root,12)
            self.assertEqual(result["pairs"],50)
            self.assertEqual(result["mock_gateway_requests"],100)
            self.assertEqual(result["paid_requests"],0)
            data=json.loads((root/"summary.json").read_bytes())
            for a,b in zip(data["rows"][::2],data["rows"][1::2]):
                self.assertEqual(a["candidate"],b["candidate"])
                self.assertEqual(a["task"],b["task"])
            exp=result["strata"]["expanded"]
            self.assertLess(exp["adaptive"]["wire_bytes"],exp["standalone"]["wire_bytes"])


if __name__=="__main__":
    unittest.main()
