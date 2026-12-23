"""
FNXC:M1LiveRun 2026-12-23-02:26:
Regression tests for the M1 success classification and the exact-command preflight.
Operator directive after run 51223296713 (reported success although the engine refused to start): startup refusal, missing receipts, missing delivery and unsuccessful execution must never produce a successful M1 workflow,
and the credential-free preflight must run the exact live command, changing only the credentials and the spending limit.
Credential-free and network-free; run with: python3 -I -m unittest discover -s .github/m1/ledgerline/tests -v
"""
import importlib.util, json, os, pathlib, re, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
LEDGERLINE = HERE.parent
WORKFLOW = LEDGERLINE.parents[2] / ".github/workflows/m1-live-run.yml"
spec = importlib.util.spec_from_file_location("m1_verdict", LEDGERLINE / "m1-verdict.py")
verdict = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verdict)

ENV = {"TEST_APP": "gchalono/test-app", "MAX_COST_USD": "4"}
RUN = "20261223-030000-ledgerline-milestone-1-a-0001"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
URL = "https://github.com/gchalono/test-app/pull/7"
SCOPE = json.loads((LEDGERLINE / "source-scope.json").read_text())


def engine_evidence(scope=SCOPE):
    """Observations shaped as observeBehavior records them: one per fixed case, one per generated input (procedure "property:<entry>"), digests only."""
    obs = []
    for c in scope["checks"]:
        obs += [{"criterion": c["criterion"], "procedure": c["entry"], "input": "i", "base": "b", "actual": "d", "expected": "d"} for _ in c["cases"]]
        obs += [{"criterion": c["criterion"], "procedure": "property:" + c["entry"], "input": "i", "base": "", "actual": "d", "expected": "d"} for _ in range(c["property"]["count"])]
    return {"tree": "t" * 40, "baseCommit": "b" * 40, "policyDigest": "p", "challenge": {"secretDigest": "s", "replayed": 0}, "observations": obs}


def acceptance_record(commit=COMMIT, scope=SCOPE):
    obs = []
    for k, c in enumerate(scope["checks"], 1):
        obs += [{"check": k, "criterion": c["criterion"], "kind": "case", "argv": t["argv"], "expected": t["expected"], "actual": t["expected"], "exitCode": 0, "timedOut": False, "ok": True} for t in c["cases"]]
        obs += [{"check": k, "criterion": c["criterion"], "kind": "generated", "argv": [str(i)], "expected": "x", "actual": "x", "exitCode": 0, "timedOut": False, "ok": True} for i in range(c["property"]["count"])]
    return {"schema": "fusion-m1-behavioral-acceptance-v1", "commit": commit, "passed": True, "observations": obs}


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj))


class LiveVerdict(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ev = pathlib.Path(self.tmp.name) / "ev"
        self.receipt = {"fnExitCode": "0", "outcome": "success", "phase": "done", "runId": RUN, "deliveredCommit": COMMIT,
                        "pullRequestUrl": URL, "ledger": {"runs": {RUN: {"committedUsd": 1.25, "pendingUsd": 0}}}}
        self.run = {"runId": RUN, "outcome": "success", "phase": "done", "commit": COMMIT, "prUrl": URL, "behaviorEvidence": engine_evidence()}
        self.pr = {"url": URL, "draft": True, "state": "open", "head": COMMIT, "headRef": "fusion/x", "headRepo": "gchalono/test-app", "base": "main", "baseSha": "a" * 40}
        self.rc = "0"

    def tearDown(self):
        self.tmp.cleanup()

    def materialize(self, skip=()):
        if "rc" not in skip: write(self.ev / "fn-exit-code", self.rc + "\n")
        if "receipt" not in skip: write(self.ev / "m1-receipt.json", self.receipt)
        if "run" not in skip: write(self.ev / "run-1.json", self.run)
        if "pr" not in skip: write(self.ev / "pull-request.json", self.pr)
        if "scope" not in skip: write(self.ev / "source-scope.json", SCOPE)

    def verdict(self, skip=()):
        self.materialize(skip)
        try:
            return verdict.live(str(self.ev), ENV)
        except verdict.Refused as e:
            return "REFUSED: " + str(e)

    def refused(self, needle, skip=()):
        out = self.verdict(skip)
        self.assertTrue(out.startswith("REFUSED: "), out)
        self.assertIn(needle, out)

    def test_complete_delivery_succeeds(self):
        self.assertTrue(self.verdict().startswith("success: "))

    def test_startup_refusal_of_run_51223296713_fails(self):
        # Receipt fields exactly as run 51223296713 printed them; fn wrote nothing parsable to stdout.
        self.rc = "2"
        self.receipt = {"deliveredCommit": None, "fnExitCode": "2", "outcome": None, "phase": None, "pullRequestUrl": None,
                        "runId": "20261223-021558-ledgerline-milestone-1-a-8f42", "ledger": None}
        self.run = ""
        self.refused("fn exited 2", skip=("pr",))

    def test_startup_refusal_fails_even_if_exit_code_were_lost(self):
        self.refused("fn-exit-code missing", skip=("rc", "pr"))

    def test_missing_receipt_fails(self):
        self.refused("receipt missing", skip=("receipt",))

    def test_unparsable_receipt_fails(self):
        self.receipt = "{not json"
        self.refused("receipt is not valid JSON")

    def test_withheld_evidence_fails(self):
        write(self.ev / "WITHHELD", "evidence withheld")
        self.refused("fn-exit-code missing", skip=("rc", "receipt", "run", "pr"))

    def test_missing_pull_request_record_fails(self):
        self.refused("pull-request.json", skip=("pr",))

    def test_missing_delivery_url_fails(self):
        self.receipt["pullRequestUrl"] = None
        self.refused("no gchalono/test-app pull request")

    def test_pull_request_in_another_repository_fails(self):
        self.receipt["pullRequestUrl"] = "https://github.com/gchalono/Fusion/pull/7"
        self.refused("no gchalono/test-app pull request")

    def test_missing_delivered_commit_fails(self):
        self.receipt["deliveredCommit"] = None
        self.refused("no delivered commit")

    def test_unsuccessful_outcomes_fail_even_with_exit_zero(self):
        for outcome in ("failed", "blocked", "unapproved", "review_escalated", "stalled", "budget_exhausted", "timed_out", "tradeoff_required", None):
            with self.subTest(outcome=outcome):
                self.receipt["outcome"] = outcome
                self.refused("not success")

    def test_unfinished_phase_fails(self):
        for phase in ("preparing", "planning", "coding", "verifying", "reviewing", "committing", "delivering", None):
            with self.subTest(phase=phase):
                self.receipt["phase"] = phase
                self.refused("not done")

    def test_receipt_exit_code_disagreement_fails(self):
        self.receipt["fnExitCode"] = "1"
        self.refused("receipt records fn exit 1")

    def test_run_record_missing_or_disagreeing_fails(self):
        self.refused("no fn run record", skip=("run",))
        for key, value in (("outcome", "failed"), ("commit", "f" * 40), ("runId", "other")):
            with self.subTest(key=key):
                self.tearDown(); self.setUp()
                self.run[key] = value
                self.refused("disagrees with the receipt")

    def test_pull_request_mismatches_fail(self):
        for key, value, needle in (("draft", False, "not a draft"), ("state", "closed", "state is closed"), ("head", "f" * 40, "is not the delivered commit"),
                                   ("headRepo", "someone/test-app", "head repository"), ("base", "dev", "base is dev"), ("url", URL + "0", "is not the receipt's")):
            with self.subTest(key=key):
                self.tearDown(); self.setUp()
                self.pr[key] = value
                self.refused(needle)

    def test_spending_outside_controls_fails(self):
        for entry, needle in (({"committedUsd": 4.01, "pendingUsd": 0}, "outside [0, 4.0]"), ({"committedUsd": 1, "pendingUsd": 0.5}, "pending spend"),
                              ({"committedUsd": 1, "pendingUsd": 0, "overrunUsd": 0.01}, "overrun"), (None, "no entry for run")):
            with self.subTest(entry=entry):
                self.tearDown(); self.setUp()
                self.receipt["ledger"] = {"runs": {RUN: entry} if entry else {}}
                self.refused(needle)
        self.tearDown(); self.setUp()
        self.receipt["ledger"] = None
        self.refused("no runs table")

    def test_missing_or_failed_engine_behavioral_evidence_fails(self):
        del self.run["behaviorEvidence"]
        self.refused("no behavioral evidence")
        self.tearDown(); self.setUp()
        self.run["behaviorEvidence"]["observations"][0]["actual"] = "other"
        self.refused("did not match")
        self.tearDown(); self.setUp()
        self.run["behaviorEvidence"]["observations"] = [o for o in self.run["behaviorEvidence"]["observations"] if o["criterion"] != SCOPE["checks"][2]["criterion"]]
        self.refused("fixed-case observation(s)")
        self.tearDown(); self.setUp()
        self.run["behaviorEvidence"]["observations"] = [o for o in self.run["behaviorEvidence"]["observations"] if not o["procedure"].startswith("property:")]
        self.refused("generated observation(s)")
        self.tearDown(); self.setUp()
        self.refused("source scope missing", skip=("scope",))

    def test_cli_exit_status(self):
        self.materialize()
        script = str(LEDGERLINE / "m1-verdict.py")
        ok = subprocess.run([sys.executable, "-I", script, "live", str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        write(self.ev / "fn-exit-code", "2\n")
        bad = subprocess.run([sys.executable, "-I", script, "live", str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("::error::", bad.stdout)


class AcceptanceVerdict(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        write(self.dir / "scope.json", SCOPE)

    def tearDown(self):
        self.tmp.cleanup()

    def judge(self, record, commit=COMMIT):
        write(self.dir / "acc.json", record)
        try:
            return verdict.acceptance(str(self.dir / "acc.json"), commit, str(self.dir / "scope.json"))
        except verdict.Refused as e:
            return "REFUSED: " + str(e)

    def test_passing_acceptance_on_the_delivered_commit(self):
        self.assertTrue(self.judge(acceptance_record()).startswith("acceptance: "))

    def test_failed_acceptance_fails(self):
        r = acceptance_record(); r["observations"][-1].update(ok=False, actual="y"); r["passed"] = False
        self.assertIn("failed, missing or inconsistent", self.judge(r))

    def test_acceptance_on_another_commit_fails(self):
        self.assertIn("not the delivered commit", self.judge(acceptance_record(commit="f" * 40)))

    def test_missing_generated_or_case_observations_fail(self):
        r = acceptance_record(); r["observations"] = [o for o in r["observations"] if o["kind"] != "generated"]
        self.assertIn("generated observation(s)", self.judge(r))
        r = acceptance_record(); r["observations"] = [o for o in r["observations"] if o["check"] != 1]
        self.assertIn("fixed-case observation(s)", self.judge(r))

    def test_missing_record_or_pass_flag_fails(self):
        r = acceptance_record(); r["passed"] = None
        self.assertIn("does not report a pass", self.judge(r))
        self.assertEqual(verdict.main(["acceptance", str(self.dir / "absent.json"), COMMIT, str(self.dir / "scope.json")], ENV), 1)

    def test_controls(self):
        good = acceptance_record()
        bad_gen = acceptance_record(); bad_gen["passed"] = False
        bad_gen["observations"][len(SCOPE["checks"][0]["cases"]) + SCOPE["checks"][0]["property"]["count"] + 3].update(kind="generated", ok=False)
        bad_case = acceptance_record(); bad_case["passed"] = False; bad_case["observations"][0].update(ok=False)
        for name, rc, rec in (("spec-fixture", 0, good), ("empty-base", 1, bad_case), ("table-404", 1, bad_gen)):
            write(self.dir / "c" / f"{name}.exit", f"{rc}\n"); write(self.dir / "c" / f"{name}.json", rec)
        self.assertTrue(verdict.controls(str(self.dir / "c")).startswith("controls: "))
        write(self.dir / "c" / "empty-base.exit", "0\n")
        with self.assertRaises(verdict.Refused): verdict.controls(str(self.dir / "c"))
        write(self.dir / "c" / "empty-base.exit", "1\n"); write(self.dir / "c" / "table-404.json", bad_case)
        with self.assertRaises(verdict.Refused): verdict.controls(str(self.dir / "c"))


class PreflightVerdict(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = pathlib.Path(self.tmp.name)
        self.runs = root / "m1-runs"; self.runs.mkdir()
        self.ledger = root / "m1-ledger" / "ledger.json"
        self.run_json = root / "ev" / "run-1.json"
        self.recording = root / "ev" / "exchanges.json"
        self.rc = 1
        self.run = {"runId": RUN, "outcome": "budget_exhausted", "phase": "planning",
                    "failureReason": "spending limit reached: FUSION_BUDGET_EXHAUSTED: out of budget", "budget": {"committedUsd": 0, "pendingUsd": 0, "refused": 1}, "usage": {}}
        self.ledger_doc = {"runs": {RUN: {"committedUsd": 0, "pendingUsd": 0, "updatedAt": "x"}}}
        self.rec = {"schema": "fusion-recorded-chat-v1", "runId": RUN, "model": "gpt-5.4-mini-2026-03-17", "exchanges": [], "failures": []}

    def tearDown(self):
        self.tmp.cleanup()

    def verdict(self, skip=()):
        if "run" not in skip: write(self.run_json, self.run)
        if "ledger" not in skip: write(self.ledger, self.ledger_doc)
        if "rec" not in skip: write(self.recording, self.rec)
        try:
            return verdict.preflight(self.rc, str(self.run_json), str(self.ledger), str(self.recording), str(self.runs))
        except verdict.Refused as e:
            return "REFUSED: " + str(e)

    def refused(self, needle, skip=()):
        out = self.verdict(skip)
        self.assertTrue(out.startswith("REFUSED: "), out)
        self.assertIn(needle, out)

    def test_refusal_at_first_reservation_passes(self):
        self.assertTrue(self.verdict().startswith("preflight: "))

    def test_startup_ledger_refusal_fails(self):
        # Run 51223296713's failure mode: exit 2 at construction, nothing on stdout, no ledger.
        self.rc = 2
        self.run = ""
        self.refused("not valid JSON", skip=("ledger", "rec"))

    def test_startup_refusal_with_a_record_fails(self):
        self.run.update(outcome="failed", phase="preparing", failureReason="ledger must be outside the runs directory and worker runtimes")
        self.refused("a startup prerequisite refused")

    def test_exit_zero_fails(self):
        self.rc = 0
        self.refused("did not refuse")

    def test_refusal_outside_planning_fails(self):
        self.run["phase"] = "preparing"
        self.refused("not planning")

    def test_any_spend_fails(self):
        for key, value in (("committedUsd", 0.01), ("pendingUsd", 0.01)):
            with self.subTest(key=key):
                self.tearDown(); self.setUp(); self.run["budget"][key] = value
                self.refused("run budget not zero")
        self.tearDown(); self.setUp(); self.run["usage"] = {"planner": {"costUsd": 0.001}}
        self.refused("usage cost")
        self.tearDown(); self.setUp(); self.ledger_doc["runs"][RUN]["committedUsd"] = 0.01
        self.refused("ledger entry not zero")

    def test_ledger_not_initialized_fails(self):
        self.refused("ledger was not initialized", skip=("ledger",))

    def test_ledger_symlink_or_hardlink_fails(self):
        write(self.ledger.parent / "real.json", self.ledger_doc)
        self.ledger.symlink_to(self.ledger.parent / "real.json")
        self.refused("ledger was not initialized", skip=("ledger",))
        self.tearDown(); self.setUp()
        write(self.ledger, self.ledger_doc)
        os.link(self.ledger, self.ledger.parent / "second-link.json")
        self.refused("ledger was not initialized", skip=("ledger",))

    def test_ledger_inside_runs_directory_fails(self):
        self.ledger = self.runs / "ledger.json"
        self.refused("inside the runs directory")

    def test_ledger_for_another_run_fails(self):
        self.ledger_doc = {"runs": {"other": {"committedUsd": 0, "pendingUsd": 0}}}
        self.refused("expected only")

    def test_recording_missing_or_used_fails(self):
        self.refused("exchange recording missing", skip=("rec",))
        self.tearDown(); self.setUp(); self.rec["exchanges"] = [{"request": {}}]
        self.refused("no request may be sent")
        self.tearDown(); self.setUp(); self.rec["runId"] = "other"
        self.refused("not opened for this run")


class SharedLiveCommand(unittest.TestCase):
    """The billable step and the preflight build argv from one definition; only the ceiling differs."""

    def argv(self, ceiling, root):
        env = {"PATH": "/usr/bin:/bin", "RUNNER_TEMP": root, "RUNS": root + "/m1-runs", "LEDGER": root + "/m1-ledger/ledger.json", "EV": root + "/m1-evidence",
               "PREFIX": root + "/fusion-installed", "TEST_APP": "gchalono/test-app", "MODEL": "openai/gpt-5.4-mini-2026-03-17", "PRICE_INPUT": "0.75",
               "PRICE_CACHED": "0.075", "PRICE_OUTPUT": "4.50", "MAX_OUTPUT_TOKENS": "12000", "MAX_DURATION_MINUTES": "80"}
        script = f'source "{LEDGERLINE}/live-command.sh" && m1_live_command "$1" && printf "%s\\0" "${{M1_START[@]}}" "${{M1_COMMON[@]}}"'
        out = subprocess.run(["bash", "-c", script, "bash", ceiling], env=env, capture_output=True, check=True)
        return out.stdout.decode().split("\0")[:-1]

    def test_only_the_ceiling_differs(self):
        root = "/runner/_temp"
        live, pre = self.argv("4", root), self.argv("0.000001", root)
        self.assertEqual(len(live), len(pre))
        diffs = [(i, a, b) for i, (a, b) in enumerate(zip(live, pre)) if a != b]
        self.assertEqual([live[i - 1] for i, _, _ in diffs], ["--max-cost-usd", "--budget-ceiling"])
        self.assertTrue(all(a == "4" and b == "0.000001" for _, a, b in diffs))

    def test_ledger_is_outside_the_runs_directory(self):
        argv = self.argv("4", "/runner/_temp")
        ledger, runs = argv[argv.index("--budget-ledger") + 1], argv[argv.index("--runs-dir") + 1]
        self.assertFalse((ledger + "/").startswith(runs.rstrip("/") + "/"))
        for flag in ("--pr", "--draft", "--no-browser-review", "--record-exchanges", "--source-scope", "--max-duration-minutes", "--max-output-tokens"):
            self.assertIn(flag, argv)

    def test_missing_layout_variable_refuses(self):
        script = f'source "{LEDGERLINE}/live-command.sh" && m1_live_command 4'
        out = subprocess.run(["bash", "-c", script], env={"PATH": "/usr/bin:/bin"}, capture_output=True, text=True)
        self.assertNotEqual(out.returncode, 0)


class WorkflowWiring(unittest.TestCase):
    """Code-construct guards on the workflow: the job cannot succeed without the verdict, and both jobs use the shared command and layout."""

    @classmethod
    def setUpClass(cls):
        text = WORKFLOW.read_text()
        cls.text = text
        jobs = re.split(r"\n  (?=[a-z0-9-]+:\n)", text)
        cls.jobs = {j.split(":", 1)[0]: j for j in jobs[1:]}
        cls.steps = {name: re.split(r"\n      - (?=name:|uses:)", body) for name, body in cls.jobs.items()}

    def step(self, job, title):
        found = [s for s in self.steps[job] if s.startswith(f"name: {title}")]
        self.assertEqual(len(found), 1, title)
        return found[0]

    def index(self, job, title):
        return next(i for i, s in enumerate(self.steps[job]) if s.startswith(f"name: {title}"))

    def test_verdict_gates_the_live_job(self):
        v = self.step("m1-run", "M1 verdict")
        self.assertIn("always()", v)
        self.assertIn("needs.preflight.outputs.mode == 'live'", v)
        self.assertIn("m1-verdict.py\" live", v)
        self.assertNotIn("continue-on-error", self.jobs["m1-run"])
        self.assertNotIn("|| true", v)
        order = [self.index("m1-run", t) for t in ("Run installed fn (billable)", "Collect receipts", "Refuse to publish evidence", "M1 verdict", "Upload M1 evidence")]
        self.assertEqual(order, sorted(order))

    def test_both_jobs_run_the_shared_command(self):
        live = self.step("m1-run", "Run installed fn (billable)")
        pre = self.step("build", "Exact live command, credential-free")
        self.assertIn('m1_live_command "$MAX_COST_USD"', live)
        self.assertIn("m1_live_command 0.000001", pre)
        for body in (live, pre):
            self.assertIn("live-command.sh", body)
            self.assertIn("m1_controller_setup", body)
            self.assertIn('controller "$PREFIX/bin/fn" "${M1_START[@]}" "${M1_COMMON[@]}"', body)
            self.assertNotIn("--budget-ledger", body)
        self.assertIn("m1-verdict.py\" preflight", pre)
        self.assertNotIn("secrets.", pre)
        self.assertNotIn("secrets.", self.jobs["build"])

    def test_acceptance_job_gates_the_workflow(self):
        job = self.jobs["m1-acceptance"]
        self.assertIn("needs: [preflight, build, m1-run]", job)
        self.assertIn("always()", job)
        self.assertNotIn("secrets.", job)
        self.assertNotIn("environment:", job)
        self.assertNotIn("continue-on-error", job)
        acc = self.step("m1-acceptance", "Behavioral acceptance of the delivered head")
        for needle in ("fetch-commit.sh", "acceptance.mts", "m1-verdict.py\" acceptance", "exit 1"):
            self.assertIn(needle, acc)
        self.assertIn("m1-verdict.py\" live", self.step("m1-acceptance", "Re-confirm delivery"))
        order = [self.index("m1-acceptance", t) for t in ("Download M1 live evidence", "Re-confirm delivery", "Behavioral acceptance of the delivered head", "Upload acceptance evidence")]
        self.assertEqual(order, sorted(order))

    def test_acceptance_gate_controls_run_before_approval(self):
        ctl = self.step("build", "Behavioral acceptance gate controls")
        for needle in ("fetch-commit.sh", "acceptance.mts", "m1-verdict.py\" controls", "table-404", "empty-base", "spec-fixture"):
            self.assertIn(needle, ctl)
        self.assertLess(self.index("build", "Behavioral acceptance gate controls"), self.index("build", "Upload preflight evidence"))

    def test_same_runner_layout(self):
        line = '{ echo "EV=$RUNNER_TEMP/m1-evidence"; echo "PREFIX=$RUNNER_TEMP/fusion-installed"; echo "RUNS=$RUNNER_TEMP/m1-runs"; echo "LEDGER=$RUNNER_TEMP/m1-ledger/ledger.json"; } >> "$GITHUB_ENV"'
        self.assertIn(line, self.jobs["build"])
        self.assertIn(line, self.jobs["m1-run"])


if __name__ == "__main__":
    unittest.main()
