import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from generate_m1_execution_payload import generate


class GeneratePayloadTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.spec = self.root / "SPEC.md"
        self.scope = self.root / "scope.json"
        self.output = self.root / "task.md"
        spec = b"# Ledgerline\ncontract\n"
        scope = {
            "task": spec.decode(),
            "baseCommit": "a" * 40,
            "baseFiles": [],
            "changes": {"src/app.js": "A", "README.md": "A"},
        }
        self.spec.write_bytes(spec)
        self.scope.write_text(json.dumps(scope), encoding="utf-8")
        self.spec_hash = hashlib.sha256(self.spec.read_bytes()).hexdigest()
        self.scope_hash = hashlib.sha256(self.scope.read_bytes()).hexdigest()

    def tearDown(self):
        self.tmp.cleanup()

    def test_generation_is_byte_identical_and_scope_fields_are_preserved(self):
        first = generate(self.spec, self.scope, self.output, self.spec_hash, self.scope_hash)
        payload = self.output.read_bytes()
        effective = Path(str(self.output) + ".scope.json").read_bytes()
        second = generate(self.spec, self.scope, self.output, self.spec_hash, self.scope_hash)
        self.assertEqual(payload, self.output.read_bytes())
        self.assertEqual(effective, Path(str(self.output) + ".scope.json").read_bytes())
        self.assertEqual(first, second)
        scope = json.loads(self.scope.read_text())
        actual = json.loads(Path(str(self.output) + ".scope.json").read_text())
        self.assertEqual({k: v for k, v in actual.items() if k != "task"},
                         {k: v for k, v in scope.items() if k != "task"})
        self.assertEqual(first["spec_sha256"], self.spec_hash)

    def test_rejects_invalid_spec_hash(self):
        with self.assertRaisesRegex(ValueError, "SPEC SHA256 mismatch"):
            generate(self.spec, self.scope, self.output, "0" * 64, self.scope_hash)

    def test_rejects_invalid_scope_hash(self):
        with self.assertRaisesRegex(ValueError, "source-scope SHA256 mismatch"):
            generate(self.spec, self.scope, self.output, self.spec_hash, "0" * 64)


if __name__ == "__main__":
    unittest.main()
