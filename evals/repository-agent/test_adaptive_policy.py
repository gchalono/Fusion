"""Validate adaptive allocation without model requests or live configuration."""
from pathlib import Path
import tempfile
import unittest
from adaptive_policy import choose
from architecture_controller import Limits, run
from benchmark_tasks import cases
from benchmark_suite import compare
from context_engine import RepositoryContext
from multifile_benchmark import TASKS, fixture, scripted
from repository_agent import Snapshot, canonical, Refused
from test_architecture_upgrade import trusted_check, trusted_probe


class AdaptiveTests(unittest.TestCase):
    def test_small_snapshot_prefers_full_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec=TASKS[0]
            snapshot=fixture(spec,Path(tmp)/"repo")
            r=choose(snapshot,snapshot.files,RepositoryContext(snapshot),spec.objective,16384)
            self.assertEqual(r.mode,"full")
            self.assertEqual(r.edit_format,"replace_files")
            self.assertEqual(set(r.context["files"]),set(snapshot.paths))

    def test_large_snapshot_prefers_ranked_context_and_surgical_edits(self):
        # Source-only synthetic stress fixture. No source execution.
        files={"solution.py":b"from policy import normalize\n",
               "policy.py":b"def normalize(x):\n    return x\n"+b"# policy documentation\n"*60,
               "tests/test_public.py":b"from solution import normalize\n"}
        for i in range(24):
            files[f"extras/file_{i:02}.py"]=(f"def misc_{i}(x):\n    return x\n".encode()+
                                           b"# unrelated helper documentation\n"*80)
        snapshot=Snapshot("1"*40,files,tuple(sorted(files)),frozenset({"policy.py"}))
        route=choose(snapshot,files,RepositoryContext(snapshot),"normalize policy",8192)
        self.assertEqual(route.mode,"ranked")
        self.assertEqual(route.edit_format,"surgical")
        self.assertLessEqual(len(canonical(route.context)),8192)
        self.assertLess(len(route.context["files"]),len(files))
        self.assertIn("policy.py",route.context["files"])
        self.assertIn("tests/test_public.py",route.context["files"])

    def test_required_context_never_silently_dropped(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot=fixture(TASKS[0],Path(tmp)/"repo")
            with self.assertRaises(Refused):
                choose(snapshot,snapshot.files,RepositoryContext(snapshot),"order",20)

    def test_adaptive_control_matches_standalone_result_and_caps_requests(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec=TASKS[0]
            root=Path(tmp)
            repo=root/"repo"
            snapshot=fixture(spec,repo)
            vectors=cases(spec,789)
            rows=[]
            for arm in ("standalone","fusion","adaptive"):
                r=run(repo,snapshot,spec.objective,vectors,root/arm,arm=arm,
                    runtime=scripted(spec,arm,partial=True),checker=trusted_check,probe=trusted_probe,
                    compare=lambda v,a:compare(spec,v,a),limits=Limits())
                self.assertEqual(r["state"],"REVIEW_REQUIRED")
                self.assertEqual(r["requests"],2)
                self.assertEqual(r["independent_passed"],12)
                rows.append(r)
            self.assertLess(rows[2]["context_bytes"],rows[1]["context_bytes"])
            self.assertEqual(rows[2]["edit_bytes"],rows[0]["edit_bytes"])
            self.assertEqual(rows[2]["routes"],[{"context":"full","edit_format":"replace_files"}]*2)


if __name__=="__main__":
    unittest.main()
