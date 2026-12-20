"""Native worktree verification controls; no model requests."""
import json
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

from multifile_benchmark import TASKS, fixture
from native_worktree_gate import candidate_files, check_worktree, read_seed
from native_workflow_config import fragment
from repository_agent import Refused, fingerprint
from sandbox import run_benchmark_probe


class NativeWorktreeGateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "candidate"
        self.spec = TASKS[0]
        self.snapshot = fixture(self.spec, self.root)

    def repair(self):
        for path in self.snapshot.editable:
            (self.root / path).write_text(self.spec.repaired[path])

    def test_correct_candidate_uses_actual_files(self):
        self.repair()
        def probe(candidate, timeout, payload):
            self.assertEqual((candidate / "policy.py").read_text(), self.spec.repaired["policy.py"])
            self.assertFalse((candidate / ".git").exists())
            return run_benchmark_probe(candidate, timeout, payload)
        result = check_worktree(self.root, self.spec, 1516, probe=probe)
        self.assertTrue(result["gate"]["accepted"])
        self.assertEqual(result["grade"]["passed"], 12)
        self.assertEqual(result["gate"]["candidate"], fingerprint(candidate_files(self.root, self.snapshot)))

    def test_wrong_candidate_fails_independent_tests(self):
        (self.root / "policy.py").write_text(self.spec.repaired["policy.py"])
        result = check_worktree(self.root, self.spec, 1516)
        self.assertFalse(result["gate"]["accepted"])
        self.assertLess(result["grade"]["passed"], result["grade"]["tests"])

    def test_unchanged_candidate_refused_without_running_probe(self):
        with self.assertRaisesRegex(Refused, "unchanged_candidate"):
            check_worktree(self.root, self.spec, 1516, probe=lambda *a: self.fail("probed"))

    def test_readonly_and_untracked_entries_are_rejected(self):
        for extra in (".env", "extras/unknown.py", "scratch"):
            with self.subTest(extra=extra):
                path = self.root / extra
                path.write_text("synthetic")
                try:
                    with self.assertRaisesRegex(Refused, "unexpected_candidate_entry"):
                        candidate_files(self.root, self.snapshot)
                finally:
                    path.unlink()
        (self.root / "tests/test_public.py").write_text("pass")
        with self.assertRaisesRegex(Refused, "readonly_changed"):
            candidate_files(self.root, self.snapshot)

    def test_deleted_file_symlink_and_permissions_refused(self):
        path = self.root / "policy.py"
        path.unlink()
        with self.assertRaisesRegex(Refused, "missing_candidate_entry"):
            candidate_files(self.root, self.snapshot)
        path.symlink_to(self.root / "service.py")
        with self.assertRaises(OSError):
            candidate_files(self.root, self.snapshot)
        path.unlink()
        path.write_bytes(self.snapshot.files["policy.py"])
        path.chmod(0o755)
        with self.assertRaisesRegex(Refused, "invalid_file_shape"):
            candidate_files(self.root, self.snapshot)

    def test_candidate_mutation_during_verification_refused(self):
        self.repair()
        def probe(candidate, timeout, payload):
            result = run_benchmark_probe(candidate, timeout, payload)
            (self.root / "policy.py").write_bytes(self.snapshot.files["policy.py"])
            return result
        with self.assertRaisesRegex(Refused, "candidate_provenance_mismatch"):
            check_worktree(self.root, self.spec, 1516, probe=probe)

    def test_seed_must_be_private_and_outside_candidate(self):
        parent = Path(self.temp.name) / "authority"
        parent.mkdir(mode=0o700)
        path = parent / "seed"
        path.write_text("17")
        path.chmod(0o600)
        self.assertEqual(read_seed(path, self.root), 17)
        path.chmod(0o644)
        with self.assertRaises(Refused):
            read_seed(path, self.root)
        nested = self.root / "seed"
        nested.write_text("17")
        nested.chmod(0o600)
        with self.assertRaises(Refused):
            read_seed(nested, self.root)

    def test_generated_native_command_verifies_and_records_evidence(self):
        self.repair()
        parent = Path(self.temp.name) / "private authority"
        parent.mkdir(mode=0o700)
        evidence = parent / "evidence"
        evidence.mkdir(mode=0o700)
        seed = parent / "seed file"
        seed.write_text("1516")
        seed.chmod(0o600)
        config = fragment(self.spec.id, seed, evidence)
        node = config["node"]
        self.assertEqual(node["kind"], "gate")
        self.assertEqual(node["config"]["gateMode"], "gate")
        command = config["settings"]["scripts"][node["config"]["scriptName"]]
        self.assertIn(str(seed), shlex.split(command))
        proc = subprocess.run(command, shell=True, cwd=self.root,
                              capture_output=True, text=True, timeout=45)
        self.assertEqual(proc.returncode, 0, proc.stdout)
        summary = json.loads(proc.stdout)
        self.assertEqual(summary["passed"], 12)
        self.assertTrue(summary["accepted"])
        proofs = list(evidence.glob("verification-*.json"))
        self.assertEqual(len(proofs), 1)
        self.assertEqual(proofs[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(proofs[0].read_text())["candidate"], summary["candidate"])
        (self.root / "unexpected.py").write_text("pass")
        invalid = subprocess.run(command, shell=True, cwd=self.root,
                                 capture_output=True, text=True, timeout=45)
        self.assertEqual(invalid.returncode, 2)
        self.assertFalse(json.loads(invalid.stdout)["accepted"])
        self.assertEqual(len(list(evidence.glob("verification-*.json"))), 1)


if __name__ == "__main__":
    unittest.main()
