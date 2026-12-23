"""FNXC:M1LiveRun 2026-12-23-03:06:
Regression checks for the dispatch-boundary check (Claude-2 startup audit): the verdict passes only on a captured, accepted, exactly-reserved first request,
and the preload captures provider requests without sending them and keeps itself out of child processes.
"""
import json, os, pathlib, shutil, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parents[1]
VERDICT = HERE / "dispatch-verdict.py"
PRELOAD = HERE / "dispatch-boundary.mjs"
MODEL = "gpt-5.4-mini-2026-03-17"
LIVE = ["0.75", "0.075", "4.50", "32000", "40", "off"]


def node():
    found = os.environ.get("M1_NODE") or shutil.which("node") or "/opt/fusion-node/bin/node"
    if not pathlib.Path(found).is_file():
        raise AssertionError("node is required for the preload checks (set M1_NODE)")
    return found


def reservation(nbytes):
    return (nbytes * 0.9375 + 32000 * 4.5) / 1_000_000


class Verdict(unittest.TestCase):
    def setUp(self):
        self.dir = pathlib.Path(tempfile.mkdtemp())
        self.body = {"model": MODEL, "messages": [{"role": "user", "content": "plan"}], "stream": False, "max_completion_tokens": 32000}
        raw = json.dumps(self.body)
        self.capture = {"url": "https://api.openai.com/v1/chat/completions", "method": "POST", "redirect": "error",
                        "authorizationMatchesDummyKey": True, "contentType": "application/json",
                        "bodyBytes": len(raw.encode()), "bodySha256": "x", "body": self.body, "at": "t"}
        self.ledger = {"runs": {"r1": {"committedUsd": 0, "pendingUsd": reservation(len(raw.encode()))}}}

    def tearDown(self):
        shutil.rmtree(self.dir)

    def run_verdict(self, rc="97"):
        (self.dir / "c.json").write_text(json.dumps(self.capture))
        (self.dir / "l.json").write_text(json.dumps(self.ledger))
        return subprocess.run([sys.executable, "-I", str(VERDICT), rc, str(self.dir / "c.json"), str(self.dir / "l.json"), MODEL, *LIVE], capture_output=True, text=True)

    def test_captured_exact_reservation_passes(self):
        r = self.run_verdict()
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_startup_refusal_fails(self):
        self.assertNotEqual(self.run_verdict("2").returncode, 0)

    def test_refusal_at_reservation_fails(self):
        self.capture = None
        (self.dir / "l.json").write_text(json.dumps(self.ledger))
        r = subprocess.run([sys.executable, "-I", str(VERDICT), "1", str(self.dir / "missing.json"), str(self.dir / "l.json"), MODEL, *LIVE], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)

    def test_real_key_or_other_header_fails(self):
        self.capture["authorizationMatchesDummyKey"] = False
        self.assertNotEqual(self.run_verdict().returncode, 0)

    def test_other_model_fails(self):
        self.capture["body"] = {**self.body, "model": "gpt-5.4"}
        self.assertNotEqual(self.run_verdict().returncode, 0)

    def test_reasoning_effort_must_match_thinking(self):
        """FNXC:M1LiveRun 2026-12-23-07:29: with THINKING off any reasoning_effort is refused (run 51275045790: Chat Completions rejects it beside function tools); with a level set, a missing or different effort is refused."""
        cases = [("off", "high"), ("high", None), ("high", "low")]
        for thinking, effort in cases:
            body = {k: v for k, v in self.body.items() if k != "reasoning_effort"}
            if effort: body["reasoning_effort"] = effort
            self.capture["body"] = body
            (self.dir / "c.json").write_text(json.dumps(self.capture))
            (self.dir / "l.json").write_text(json.dumps(self.ledger))
            r = subprocess.run([sys.executable, "-I", str(VERDICT), "97", str(self.dir / "c.json"), str(self.dir / "l.json"), MODEL, *LIVE[:-1], thinking], capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0, (thinking, effort))
            self.assertIn("reasoning_effort", r.stderr)

    def test_uncapped_output_fails(self):
        self.capture["body"] = {**self.body, "max_completion_tokens": 64000}
        self.assertNotEqual(self.run_verdict().returncode, 0)

    def test_reservation_not_matching_captured_bytes_fails(self):
        self.ledger["runs"]["r1"]["pendingUsd"] = reservation(10)
        self.assertNotEqual(self.run_verdict().returncode, 0)

    def test_prior_spend_or_foreign_run_fails(self):
        self.ledger["runs"]["r1"]["committedUsd"] = 0.01
        self.assertNotEqual(self.run_verdict().returncode, 0)
        self.ledger["runs"]["r1"]["committedUsd"] = 0
        self.ledger["runs"]["r0"] = {"committedUsd": 0, "pendingUsd": 0}
        self.assertNotEqual(self.run_verdict().returncode, 0)


class Preload(unittest.TestCase):
    def run_node(self, script, capture):
        env = {"PATH": "/usr/bin:/bin", "NODE_OPTIONS": f"--import={PRELOAD}", "M1_DISPATCH_CAPTURE": str(capture), "M1_DISPATCH_EXPECT_KEY": "dummy-key-123"}
        return subprocess.run([node(), "--input-type=module", "-e", script], env=env, capture_output=True, text=True, timeout=60)

    def test_provider_request_is_captured_not_sent(self):
        with tempfile.TemporaryDirectory() as t:
            cap = pathlib.Path(t) / "c.json"
            script = ("if (process.env.NODE_OPTIONS || process.env.M1_DISPATCH_CAPTURE) { console.log('LEAKED'); process.exit(3); }"
                      "await fetch('https://api.openai.com/v1/chat/completions', {method: 'POST', redirect: 'error',"
                      " headers: {Authorization: 'Bearer dummy-key-123', 'Content-Type': 'application/json'}, body: '{\"model\":\"m\"}'});"
                      "console.log('SENT'); process.exit(4);")
            r = self.run_node(script, cap)
            self.assertEqual(r.returncode, 97, r.stdout + r.stderr)
            c = json.loads(cap.read_text())
            self.assertTrue(c["authorizationMatchesDummyKey"])
            self.assertEqual(c["bodyBytes"], 13)

    def test_missing_configuration_refuses(self):
        r = subprocess.run([node(), "--input-type=module", "-e", "process.exit(0)"], env={"PATH": "/usr/bin:/bin", "NODE_OPTIONS": f"--import={PRELOAD}"}, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 96)


if __name__ == "__main__":
    unittest.main()
