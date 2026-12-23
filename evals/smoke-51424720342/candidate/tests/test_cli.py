import json
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest


class CLITests(unittest.TestCase):
    def run_cli(self, content, *args):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "data.csv"
            path.write_text(content, encoding="utf-8")
            return subprocess.run(
                [sys.executable, "-m", "csvstats", *args, str(path)],
                text=True,
                capture_output=True,
            )

    def test_text_output_numeric_and_text(self):
        proc = self.run_cli("a,b\n1,x\n2,x\n, y\n")
        self.assertEqual(proc.returncode, 0)
        self.assertIn("a:", proc.stdout)
        self.assertIn("count: 2", proc.stdout)
        self.assertIn("distinct: 2", proc.stdout)

    def test_json_output_has_only_expected_fields(self):
        proc = self.run_cli('a,b\n"1,2","x\ny"\n', "--json")
        self.assertEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertEqual(data["a"], {"kind": "text", "count": 1, "missing": 0, "distinct": 1, "most_frequent": "1,2"})
        self.assertEqual(data["b"], {"kind": "text", "count": 1, "missing": 0, "distinct": 1, "most_frequent": "x\ny"})
        self.assertNotIn("min", data["a"])
        self.assertNotIn("max", data["a"])
        self.assertNotIn("mean", data["a"])

    def test_columns_and_unknown(self):
        proc = self.run_cli("a,b\n1,x\n", "--columns", "b,a")
        self.assertEqual(proc.returncode, 0)
        self.assertTrue(proc.stdout.startswith("b:"))
        self.assertLess(proc.stdout.find("b:"), proc.stdout.find("a:"))
        proc = self.run_cli("a,b\n1,x\n", "--columns", "c")
        self.assertEqual(proc.returncode, 2)
        self.assertIn("unknown column", proc.stderr)

    def test_missing_file(self):
        proc = subprocess.run(
            [sys.executable, "-m", "csvstats", "missing.csv"],
            text=True,
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("no such file", proc.stderr)

    def test_no_header(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "data.csv"
            path.write_text("", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-m", "csvstats", str(path)],
                text=True,
                capture_output=True,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("no header row", proc.stderr)

    def test_header_only_text_omits_numeric_fields(self):
        proc = self.run_cli("a,b\n")
        self.assertEqual(proc.returncode, 0)
        self.assertNotIn("min: None", proc.stdout)
        self.assertNotIn("max: None", proc.stdout)
        self.assertNotIn("mean: None", proc.stdout)
        self.assertIn("count: 0", proc.stdout)

    def test_quoted_fields_with_commas_and_newlines(self):
        proc = self.run_cli('a,b\n"1,2","x\ny"\n')
        self.assertEqual(proc.returncode, 0)
        self.assertIn("1,2", proc.stdout)
        self.assertIn("x\ny", proc.stdout)

    def test_invalid_numeric_strings_stay_text(self):
        proc = self.run_cli("x\nnan\n1\n")
        self.assertEqual(proc.returncode, 0)
        self.assertIn("distinct: 2", proc.stdout)
        proc = self.run_cli("x\n1e2\n1\n")
        self.assertEqual(proc.returncode, 0)
        self.assertIn("distinct: 2", proc.stdout)


if __name__ == "__main__":
    unittest.main()
