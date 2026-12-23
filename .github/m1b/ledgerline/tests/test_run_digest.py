"""
FNXC:M1Diagnostics 2026-12-23-05:54:
Regression tests for run-digest.py: a failed run must explain itself (outcome, phase, failure, spend, usage, events) from the scanned evidence, without ever deciding success, leaking a credential-shaped string or letting evidence text inject markup or workflow commands.
Fixtures follow the layout of run 51236857612's real evidence (state.json, execution-metrics.json, events.jsonl, ledger, receipt, verdict); no real recording is copied.
Credential-free and network-free; run with: python3 -I -m unittest discover -s .github/m1b/ledgerline/tests -v
"""
import importlib.util, json, pathlib, re, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
LEDGERLINE = HERE.parent
SCRIPT = LEDGERLINE / "run-digest.py"
WORKFLOW = LEDGERLINE.parents[2] / ".github/workflows/m1b-live-run.yml"
RUN = "20261223-033812-ledgerline-milestone-1-a-9979"
REASON = "planner did not provide a usable plan after one correction: limit the plan to 24 distinct, concrete review obligations; retain every operator requirement"


def write(path: pathlib.Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")


def planning_failure(ev: pathlib.Path, reason: str = REASON) -> None:
    """The shape of run 51236857612: failed at planning after 4 planner calls, $0.0239 committed, empty fn stderr."""
    run = ev / "runs" / RUN
    write(run / "state.json", {"runId": RUN, "outcome": "failed", "phase": "planning", "completedPhases": ["preparing"], "failureReason": reason, "failureRecoverable": False,
                               "budget": {"limitUsd": 4, "committedUsd": 0.0239028, "pendingUsd": 0, "reservations": 4, "settled": 4, "refused": 0},
                               "turns": [{"role": "planner", "stage": "planning", "wallMs": 11840, "error": False, "modelCalls": 3, "inputTokens": 10893, "outputTokens": 2264},
                                         {"role": "planner", "stage": "planning", "wallMs": 5733, "error": False, "modelCalls": 1, "inputTokens": 8219, "outputTokens": 1456}]})
    write(run / "execution-metrics.json", {"perRole": {"planner": {"modelCalls": 4, "toolCalls": 2, "inputTokens": 19112, "cachedInputTokens": 10624, "outputTokens": 3720, "costUsd": 0.0239028}}})
    write(run / "events.jsonl", "\n".join(json.dumps(e) for e in [
        {"at": "t1", "phase": "planning", "type": "plan-correction", "role": "planner", "message": "planner response incomplete: limit the plan to 24; requesting one bounded correction"},
        {"at": "t2", "phase": "planning", "type": "failed", "message": reason}]) + "\n")
    write(ev / "fn-exit-code", "1\n")
    write(ev / "run-1.stderr", "")
    write(ev / "delivery-verdict.txt", "::error::M1 delivery verdict: FAILED: fn exited 1\n")


def digest(ev: pathlib.Path) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-I", str(SCRIPT), str(ev), "M1 live digest"], capture_output=True, text=True, timeout=60)


class Digest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ev = pathlib.Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_planning_failure_explains_itself(self):
        planning_failure(self.ev)
        r = digest(self.ev)
        self.assertEqual(r.returncode, 0)
        for expected in ("| fn exit code | 1 |", "failed / planning", REASON, "committed $0.0239", "reservations 4, settled 4, refused 0",
                         "| planner | 4 | 2 | 19112 (10624) | 3720 | $0.0239 |", "plan-correction (planner)", "M1 delivery verdict: FAILED: fn exited 1"):
            self.assertIn(expected, r.stdout)

    def test_startup_failure_without_a_run_directory_shows_stderr(self):
        write(self.ev / "fn-exit-code", "2\n")
        write(self.ev / "run-1.stderr", "Error: ledger path refused\n")
        r = digest(self.ev)
        self.assertEqual(r.returncode, 0)
        self.assertIn("no single run directory", r.stdout)
        self.assertIn("Error: ledger path refused", r.stdout)

    def test_withheld_evidence_reports_only_the_withholding(self):
        planning_failure(self.ev)
        write(self.ev / "WITHHELD", "evidence withheld: a configured secret value was found\n")
        r = digest(self.ev)
        self.assertIn("Evidence withheld", r.stdout)
        self.assertNotIn(REASON, r.stdout)

    def test_credential_shaped_strings_are_redacted(self):
        planning_failure(self.ev, reason="provider said sk-proj-" + "A" * 40 + " and github_pat_" + "b" * 30)
        r = digest(self.ev)
        self.assertNotRegex(r.stdout, r"sk-proj-A{20}|github_pat_b{20}")
        self.assertIn("[REDACTED-CREDENTIAL-SHAPED]", r.stdout)

    def test_evidence_text_cannot_inject_markup(self):
        planning_failure(self.ev, reason="</pre><script>alert(1)</script>\n| forged | row |")
        r = digest(self.ev)
        self.assertNotIn("<script>", r.stdout)
        self.assertIn("&lt;/pre&gt;&lt;script&gt;", r.stdout)

    def test_corrupt_evidence_never_fails_the_step(self):
        write(self.ev / "runs" / RUN / "state.json", "{not json")
        write(self.ev / "runs" / RUN / "events.jsonl", "garbage\n[1,2]\n")
        r = digest(self.ev)
        self.assertEqual(r.returncode, 0)
        self.assertIn("M1 live digest", r.stdout)

    def test_missing_evidence_directory_never_fails_the_step(self):
        r = digest(self.ev / "absent")
        self.assertEqual(r.returncode, 0)


class Wiring(unittest.TestCase):
    """Code-construct guards: the digest runs after the credential scan, on every live outcome, never decides the job, and cannot issue workflow commands."""

    def setUp(self):
        self.wf = WORKFLOW.read_text(encoding="utf-8")
        self.job = self.wf[self.wf.index("\n  m1-run:"):self.wf.index("\n  m1-acceptance:")]

    def step(self, name: str) -> str:
        start = self.job.index(f"- name: {name}")
        nxt = self.job.find("\n      - ", start + 1)
        return self.job[start:nxt if nxt > 0 else len(self.job)]

    def test_digest_is_written_before_the_scan_and_shown_after_it_and_the_verdict(self):
        written = self.job.index("- name: Run digest (written into the evidence before the scan)")
        scan = self.job.index("- name: Refuse to publish evidence containing a credential")
        shown = self.job.index("- name: Run digest (job log and step summary)")
        self.assertLess(written, scan)
        self.assertLess(scan, shown)
        self.assertLess(self.job.index("- name: Delivery verdict"), shown)
        self.assertLess(shown, self.job.index("- name: Upload M1 evidence"))

    def test_digest_is_advisory_and_command_safe(self):
        w = self.step("Run digest (written into the evidence before the scan)")
        self.assertIn("always()", w)
        self.assertIn("run-digest.py", w)
        self.assertIn("|| true", w)
        self.assertNotIn("GITHUB_STEP_SUMMARY", w)
        s = self.step("Run digest (job log and step summary)")
        self.assertIn("always()", s)
        self.assertNotIn("run-digest.py", s)
        self.assertIn("GITHUB_STEP_SUMMARY", s)
        self.assertRegex(s, r'::stop-commands::\$token"; cat "\$d"[^\n]*; echo "::\$token::"')
        for step in (w, s):
            self.assertNotIn("secrets.", step)
            self.assertNotRegex(step, r"\$\{\{\s*github\.(event|head_ref)")

if __name__ == "__main__":
    unittest.main()
