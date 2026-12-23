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
TREE = "1111111111111111111111111111111111111111"
BASE = "a8257eec7f306e452f62bc7308f5143e72ab4f46"
CRITERIA = ("criterion one", "criterion two", "criterion three")


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj))


class LiveFixture:
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ev = pathlib.Path(self.tmp.name) / "ev"
        self.receipt = {"fnExitCode": "0", "outcome": "success", "phase": "done", "runId": RUN, "deliveredCommit": COMMIT,
                        "pullRequestUrl": URL, "ledger": {"runs": {RUN: {"committedUsd": 1.25, "pendingUsd": 0}}}}
        # Full RunState as `fn run --json` prints it (pipeline.ts RunState), not the `fn run status` summary.
        self.run = {"runId": RUN, "outcome": "success", "phase": "done", "commit": COMMIT, "prUrl": URL,
                    "usage": {"planner": {"modelCalls": 2, "costUsd": 0.25}, "coder": {"modelCalls": 9, "costUsd": 0.75}, "reviewer": {"modelCalls": 1, "costUsd": 0.25}},
                    "budget": {"limitUsd": 4, "committedUsd": 1.25, "pendingUsd": 0, "refused": 0},
                    "filesChanged": ["package.json", "server.js", "src/app.js"],
                    "scopeDigest": "d" * 64,
                    "approval": {"tree": TREE, "diffSha256": "e" * 64, "round": 1, "at": "2026-12-23T03:10:00Z"},
                    "behaviorEvidence": {"tree": TREE, "baseCommit": BASE, "policyDigest": "d" * 64, "observations": [{"criterion": c} for c in CRITERIA]},
                    "workspace": {"branch": "fusion/x", "baseBranch": "main", "baseCommit": BASE}}
        self.pr = {"url": URL, "draft": True, "state": "open", "head": COMMIT, "headRef": "fusion/x", "headRepo": "gchalono/test-app", "base": "main", "baseSha": BASE}
        self.recording = {"schema": "fusion-recorded-chat-v1", "runId": RUN, "model": "gpt-x", "exchanges": [{"requestSha256": "1" * 64}] * 12, "failures": []}
        self.scope = {"baseCommit": BASE, "changes": {"package.json": "A", "server.js": "A", "src/app.js": "A"}, "checks": [{"criterion": c} for c in CRITERIA]}
        self.delivered = {"sha": COMMIT, "tree": TREE, "parents": [BASE]}
        self.acceptance = {"schema": "fusion-m1-behavioral-acceptance-v1", "commit": COMMIT, "tree": TREE, "verdict": "pass",
                           "probes": [{"id": f"probe-{i}", "verdict": "pass"} for i in range(3)]}
        self.rc = "0"

    def tearDown(self):
        self.tmp.cleanup()

    def materialize(self, skip=()):
        if "rc" not in skip: write(self.ev / "fn-exit-code", self.rc + "\n")
        if "receipt" not in skip: write(self.ev / "m1-receipt.json", self.receipt)
        if "run" not in skip: write(self.ev / "run-1.json", self.run)
        if "pr" not in skip: write(self.ev / "pull-request.json", self.pr)
        if "recording" not in skip: write(self.ev / "exchanges.json", self.recording)
        if "scope" not in skip: write(self.ev / "effective-source-scope.json", self.scope)
        if "delivered" not in skip: write(self.ev / "delivered-commit.json", self.delivered)
        if "acceptance" not in skip: write(self.ev / "behavioral-acceptance.json", self.acceptance)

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


class LiveVerdict(LiveFixture, unittest.TestCase):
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

    def test_cli_exit_status(self):
        self.materialize()
        script = str(LEDGERLINE / "m1-verdict.py")
        ok = subprocess.run([sys.executable, "-I", script, "live", str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        write(self.ev / "fn-exit-code", "2\n")
        bad = subprocess.run([sys.executable, "-I", script, "live", str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("::error::", bad.stdout)


class OutcomeAuditNegativeControls(LiveFixture, unittest.TestCase):
    """
    FNXC:M1LiveRun 2026-12-23-03:30:
    Claude-5 outcome audit. Each case is a run whose engine state, exit code, receipt and pull request all say success (the checks that existed at 05a3bad2 accept it),
    but which lacks one piece of the affirmative evidence the operator requires: actual execution, a completed in-scope candidate, candidate-bound behavioral verification,
    delivery of exactly the verified candidate, or consistent spending receipts. Every one must be refused.
    """
    def reset(self):
        self.tearDown(); self.setUp()

    # 1. Actual autonomous execution
    def test_zero_model_calls_fails(self):
        for role in self.run["usage"].values():
            role["modelCalls"] = 0
        self.refused("0 model calls")

    def test_missing_usage_fails(self):
        del self.run["usage"]
        self.refused("no usage record")

    def test_empty_or_missing_recording_fails(self):
        self.recording["exchanges"] = []
        self.refused("holds no exchanges")
        self.reset()
        self.refused("exchange recording missing", skip=("recording",))

    def test_recording_of_another_run_fails(self):
        for key, value in (("runId", "20261222-000000-older-run"), ("schema", "something-else")):
            with self.subTest(key=key):
                self.reset()
                self.recording[key] = value
                self.refused("not this run's")

    def test_zero_spend_success_fails(self):
        self.receipt["ledger"]["runs"][RUN]["committedUsd"] = 0
        self.run["budget"]["committedUsd"] = 0
        self.refused("$0 committed")

    # 5. Consistent execution and spending receipts
    def test_state_and_ledger_spend_disagree_fails(self):
        self.run["budget"]["committedUsd"] = 0.5
        self.refused("disagrees with the ledger")

    def test_ledger_with_other_runs_fails(self):
        self.receipt["ledger"]["runs"]["20261222-000000-older-run"] = {"committedUsd": 3.0, "pendingUsd": 0}
        self.refused("expected only")

    def test_state_pending_spend_fails(self):
        self.run["budget"]["pendingUsd"] = 0.01
        self.refused("run state pending spend")

    # 2. Completed candidate implementation
    def test_unchanged_candidate_fails(self):
        self.run["filesChanged"] = []
        self.refused("candidate is unchanged")

    def test_change_outside_scope_fails(self):
        self.run["filesChanged"].append(".github/workflows/evil.yml")
        self.refused("outside the source scope")

    def test_unapproved_candidate_fails(self):
        for approval in (None, {"diffSha256": "e" * 64, "round": 1}):
            with self.subTest(approval=approval):
                self.reset()
                self.run["approval"] = approval
                self.refused("no approved tree")

    def test_missing_scope_record_fails(self):
        self.refused("effective source scope missing", skip=("scope",))

    # 3. Candidate-bound behavioral verification (controller evidence)
    def test_behavior_evidence_missing_or_for_another_tree_fails(self):
        for evidence in (None, {**self.run["behaviorEvidence"], "tree": "2" * 40}):
            with self.subTest(evidence=bool(evidence)):
                self.reset()
                self.run["behaviorEvidence"] = evidence
                self.refused("not bound to the approved tree")

    def test_behavior_evidence_for_another_scope_fails(self):
        self.run["behaviorEvidence"]["policyDigest"] = "f" * 64
        self.refused("not bound to this source scope")

    def test_behavior_evidence_missing_a_check_fails(self):
        self.run["behaviorEvidence"]["observations"] = self.run["behaviorEvidence"]["observations"][:2]
        self.refused("no observation for")

    # 4. Verified delivery of the verified candidate
    def test_delivered_commit_record_missing_fails(self):
        self.refused("delivered-commit.json", skip=("delivered",))

    def test_delivered_tree_differs_from_verified_tree_fails(self):
        self.delivered["tree"] = "3" * 40
        self.refused("not the approved, behaviorally verified tree")

    def test_delivered_commit_record_for_another_commit_fails(self):
        self.delivered["sha"] = "f" * 40
        self.refused("delivered commit record is for")

    def test_delivered_commit_not_on_run_base_fails(self):
        for parents in (["b" * 40], [BASE, "c" * 40], []):
            with self.subTest(parents=parents):
                self.reset()
                self.delivered["parents"] = parents
                self.refused("are not exactly the run's base")

    def test_pull_request_from_another_branch_fails(self):
        self.pr["headRef"] = "someone-else/branch"
        self.refused("head branch")

    # 3. Candidate-bound behavioral verification (acceptance gate on the delivered head)
    def test_missing_behavioral_acceptance_fails(self):
        self.refused("behavioral-acceptance.json", skip=("acceptance",))

    def test_failed_incomplete_or_abstaining_acceptance_fails(self):
        for probes, needle in (([{"id": "p0", "verdict": "pass"}, {"id": "p1", "verdict": "fail"}], "did not all pass"),
                               ([{"id": "p0", "verdict": "pass"}, {"id": "p1", "verdict": "abstain"}], "did not all pass"),
                               ([{"id": "p0", "verdict": "pass"}, {"id": "p1"}], "did not all pass"),
                               ([], "ran no probes")):
            with self.subTest(probes=probes):
                self.reset()
                self.acceptance["probes"] = probes
                self.refused(needle)
        self.reset()
        self.acceptance["verdict"] = "incomplete"
        self.refused("verdict is incomplete")

    def test_acceptance_of_a_different_candidate_fails(self):
        for key, value in (("commit", "f" * 40), ("tree", "4" * 40)):
            with self.subTest(key=key):
                self.reset()
                self.acceptance[key] = value
                self.refused("not the delivered")

    def test_stale_acceptance_schema_fails(self):
        self.acceptance["schema"] = "fusion-m1-behavioral-acceptance-v0"
        self.refused("acceptance schema")

    # Composite: run 51223296713's shape, plus a successful upload, is never success.
    def test_summary_shaped_status_cannot_supply_the_commit(self):
        # `fn run status --json` prints run-discovery.ts RunSummary: id (not runId) and no commit field. A receipt built from it has deliveredCommit null.
        summary = {"id": RUN, "phase": "done", "outcome": "success", "prUrl": URL, "spentUsd": 1.25}
        self.receipt["deliveredCommit"] = summary.get("commit")
        self.refused("no delivered commit")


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

    def test_same_runner_layout(self):
        line = '{ echo "EV=$RUNNER_TEMP/m1-evidence"; echo "PREFIX=$RUNNER_TEMP/fusion-installed"; echo "RUNS=$RUNNER_TEMP/m1-runs"; echo "LEDGER=$RUNNER_TEMP/m1-ledger/ledger.json"; } >> "$GITHUB_ENV"'
        self.assertIn(line, self.jobs["build"])
        self.assertIn(line, self.jobs["m1-run"])


class ReceiptCollection(unittest.TestCase):
    """
    FNXC:M1LiveRun 2026-12-23-03:30:
    Claude-5 outcome audit: executes the workflow's own receipt-collection code (extracted from the YAML) against engine-shaped run directories.
    At 05a3bad2 the receipt took commit/outcome/phase from `fn run status --json`, whose RunSummary has no `commit`, so a genuinely successful run produced deliveredCommit=null
    and the verdict would have failed the single authorized live run; and the run was the newest directory under $RUNS, which includes the engine's .behavior-challenges store.
    """
    @classmethod
    def setUpClass(cls):
        text = WORKFLOW.read_text()
        step = text[text.index("- name: Collect receipts and verify delivery"):text.index("- name: Refuse to publish evidence")]
        cls.step = step
        body = step[step.index("<<'PY'\n") + len("<<'PY'\n"):]
        body = body[:body.index("\n          PY\n")]
        cls.receipt_py = "\n".join(l[10:] if l.startswith(" " * 10) else l for l in body.splitlines())
        cls.select_sh = next(l.strip() for l in step.splitlines() if "mapfile -t ids" in l) + "\n" + next(l.strip() for l in step.splitlines() if l.strip().startswith('id=""'))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.ev = self.root / "ev"; self.ev.mkdir()
        self.runs = self.root / "runs"

    def tearDown(self):
        self.tmp.cleanup()

    def collect(self, run_id):
        env = {**os.environ, "RUN_URL": "u", "IN_SHA": "s", "IN_TREE": "t", "TGZ_SHA256": "z", "M1_SPEC_SHA256": "a", "M1_EXECUTION_PAYLOAD_SHA256": "b",
               "M1_SOURCE_SCOPE_SHA256": "c", "M1_EFFECTIVE_SCOPE_SHA256": "d", "TEST_APP": "gchalono/test-app", "TEST_APP_BASE": "main", "MODEL": "openai/x",
               "PRICE_INPUT": "1", "PRICE_CACHED": "1", "PRICE_OUTPUT": "1", "MAX_COST_USD": "4"}
        subprocess.run([sys.executable, "-I", "-", str(self.ev), run_id], input=self.receipt_py, text=True, env=env, check=True, capture_output=True)
        return json.loads((self.ev / "m1-receipt.json").read_text())

    def test_receipt_takes_the_commit_from_the_full_state_not_the_summary(self):
        state = {"runId": RUN, "phase": "done", "outcome": "success", "commit": COMMIT, "prUrl": URL}
        write(self.ev / "runs" / RUN / "state.json", state)
        write(self.ev / "run-status.json", {"id": RUN, "phase": "done", "outcome": "success", "prUrl": URL, "spentUsd": 1.25})
        r = self.collect(RUN)
        self.assertEqual((r["runId"], r["phase"], r["outcome"], r["deliveredCommit"], r["pullRequestUrl"]), (RUN, "done", "success", COMMIT, URL))

    def test_receipt_without_a_matching_state_names_nothing(self):
        write(self.ev / "runs" / RUN / "state.json", {"runId": "other", "phase": "done", "outcome": "success", "commit": COMMIT, "prUrl": URL})
        write(self.ev / "run-status.json", {"id": RUN, "phase": "done", "outcome": "success", "prUrl": URL})
        r = self.collect(RUN)
        self.assertEqual((r["phase"], r["outcome"], r["deliveredCommit"], r["pullRequestUrl"]), (None, None, None, None))

    def select(self):
        out = subprocess.run(["bash", "-c", f'RUNS={self.runs}; ' + self.select_sh + '; printf "%s" "$id"'], capture_output=True, text=True, check=True)
        return out.stdout

    def test_run_selection_ignores_the_behavior_challenge_store(self):
        (self.runs / RUN).mkdir(parents=True)
        os.utime(self.runs / RUN, (1, 1))
        (self.runs / ".behavior-challenges").mkdir()
        self.assertEqual(self.select(), RUN)

    def test_run_selection_refuses_ambiguity(self):
        (self.runs / RUN).mkdir(parents=True)
        (self.runs / "20261222-000000-older-run").mkdir()
        self.assertEqual(self.select(), "")

    def test_delivered_commit_and_pr_creation_are_recorded(self):
        self.assertIn('repos/$TEST_APP/git/commits/$commit', self.step)
        self.assertIn('"tree":d["tree"]["sha"]', self.step)
        self.assertIn('delivered-commit.json', self.step)
        self.assertIn('"createdAt":d["created_at"]', self.step)


if __name__ == "__main__":
    unittest.main()
