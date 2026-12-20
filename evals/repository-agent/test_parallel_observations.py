"""Offline parallel integration and project observation evidence controls."""
import json
from pathlib import Path
import tempfile
import unittest
from benchmark_tasks import cases
from benchmark_suite import compare
from multifile_benchmark import TASKS, fixture
from parallel_candidate import WorkerCandidate, combine
from project_observations import ObservationStore
from repository_agent import Refused, fingerprint
from test_architecture_upgrade import trusted_probe
from workflow_verifier import verify


class ParallelObservationTests(unittest.TestCase):
    def test_disjoint_worker_integration_and_evidence_memory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            spec=TASKS[0]
            snapshot=fixture(spec,root/"repo")
            base=fingerprint(snapshot.files)
            workers=[WorkerCandidate(base,frozenset({p}),{p:spec.repaired[p].encode()})
                     for p in ("policy.py","service.py")]
            combined=combine(snapshot,workers)
            self.assertEqual(combined["state"],"UNVERIFIED")
            report=verify(snapshot,combined["patch"],cases(spec,912),spec.objective,
                          probe=trusted_probe,compare_answers=lambda v,a:compare(spec,v,a))
            self.assertTrue(report["gate"]["accepted"])
            self.assertEqual(combined["candidate"],report["gate"]["candidate"])
            store=ObservationStore(root/"memory")
            kwargs={"arm":"parallel","requests":0,"context_bytes":0,"edit_bytes":len(combined["patch"])}
            key=store.record(base,report,**kwargs)
            self.assertEqual(store.record(base,report,**kwargs),key)
            spec_version=report["gate"]["specification"]
            self.assertEqual(len(store.retrieve(base,spec_version)),1)
            self.assertEqual(store.retrieve("a"*64,spec_version),[])
            self.assertEqual(store.retrieve(base,"a"*64),[])
            report["gate"]["accepted"]=False
            with self.assertRaisesRegex(Refused,"unverified_observation"):
                store.record(base,report,**kwargs)
            with (root/"memory"/(key+".json")).open("ab") as f:
                f.write(b"x")
            with self.assertRaisesRegex(Refused,"observation_integrity"):
                store.retrieve(base,spec_version)

    def test_parallel_conflicts_and_stale_base(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec=TASKS[0]
            snapshot=fixture(spec,Path(tmp)/"repo")
            base=fingerprint(snapshot.files)
            worker=WorkerCandidate(base,frozenset({"policy.py"}),{"policy.py":spec.repaired["policy.py"].encode()})
            with self.assertRaisesRegex(Refused,"overlapping_worker_scope"):
                combine(snapshot,[worker,worker])
            with self.assertRaisesRegex(Refused,"stale_worker_base"):
                combine(snapshot,[WorkerCandidate("a"*64,worker.ownership,worker.changes)])
            with self.assertRaisesRegex(Refused,"worker_scope"):
                combine(snapshot,[WorkerCandidate(base,worker.ownership,{"service.py":spec.repaired["service.py"].encode()})])


if __name__=="__main__":
    unittest.main()
