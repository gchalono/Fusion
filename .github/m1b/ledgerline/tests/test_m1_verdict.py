"""
FNXC:M1LiveRun 2026-12-23-02:26:
Regression tests for the M1 success classification and the exact-command preflight.
Operator directive after run 51223296713 (reported success although the engine refused to start): startup refusal, missing receipts, missing delivery and unsuccessful execution must never produce a successful M1 workflow,
and the credential-free preflight must run the exact live command, changing only the credentials and the spending limit.
Credential-free and network-free; run with: python3 -I -m unittest discover -s .github/m1b/ledgerline/tests -v
"""
import importlib.util, json, os, pathlib, re, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
LEDGERLINE = HERE.parent
WORKFLOW = LEDGERLINE.parents[2] / ".github/workflows/m1b-live-run.yml"
spec = importlib.util.spec_from_file_location("m1_verdict", LEDGERLINE / "m1-verdict.py")
verdict = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verdict)

ENV = {"TEST_APP": "gchalono/test-app", "MAX_COST_USD": "4"}
RUN = "20261223-030000-ledgerline-milestone-1-a-0001"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
URL = "https://github.com/gchalono/test-app/pull/7"
SCOPE = json.loads((LEDGERLINE / "source-scope.json").read_text())


TREE = "c" * 40
BASE = "a8257eec7f306e452f62bc7308f5143e72ab4f46"
BRANCH = "fusion/ledgerline-milestone-1-a-0001"
SCOPE_DIGEST = "d" * 64


def engine_evidence(scope=SCOPE, tree=TREE):
    """Observations shaped as observeBehavior records them: one per fixed case, one per generated input (procedure "property:<entry>"), digests only."""
    obs = []
    for c in scope["checks"]:
        obs += [{"criterion": c["criterion"], "procedure": c["entry"], "input": "i", "base": "b", "actual": "d", "expected": "d"} for _ in c["cases"]]
        obs += [{"criterion": c["criterion"], "procedure": "property:" + c["entry"], "input": "i", "base": "", "actual": "d", "expected": "d"} for _ in range(c["property"]["count"])]
    return {"tree": tree, "baseCommit": BASE, "policyDigest": SCOPE_DIGEST, "challenge": {"secretDigest": "s", "replayed": 0}, "observations": obs}


def acceptance_record(commit=COMMIT, tree=TREE, scope=SCOPE):
    """The fusion-m1-behavioral-acceptance-v1 record exactly as checks/acceptance.mts writes it."""
    obs, probes = [], []
    for k, c in enumerate(scope["checks"], 1):
        mine = [{"check": k, "criterion": c["criterion"], "kind": "case", "argv": t["argv"], "expected": t["expected"], "actual": t["expected"], "exitCode": 0, "timedOut": False, "ok": True} for t in c["cases"]]
        mine += [{"check": k, "criterion": c["criterion"], "kind": "generated", "argv": [str(i)], "expected": "x", "actual": "x", "exitCode": 0, "timedOut": False, "ok": True} for i in range(c["property"]["count"])]
        obs += mine
        probes.append({"id": f"check-{k}", "criterion": c["criterion"], "observations": len(mine), "failed": 0, "verdict": "pass"})
    return {"schema": "fusion-m1-behavioral-acceptance-v1", "kind": "supervised operator behavioral checks (not independent acceptance)", "commit": commit, "tree": tree,
            "scopeSha256": "e" * 64, "secretSha256": "f" * 64, "verdict": "pass", "probes": probes, "observations": obs}


def run_state():
    """The full RunState (`fn run --json` / runs/<id>/state.json) of a successful delivery."""
    return {"runId": RUN, "outcome": "success", "phase": "done", "commit": COMMIT, "prUrl": URL, "scopeDigest": SCOPE_DIGEST,
            "usage": {"planner": {"modelCalls": 2, "costUsd": 0.3}, "coder": {"modelCalls": 9, "costUsd": 0.95}},
            "budget": {"committedUsd": 1.25, "pendingUsd": 0, "refused": 0},
            "filesChanged": ["package.json", "README.md", "server.js", "src/app.js"], "approval": {"tree": TREE},
            "behaviorEvidence": engine_evidence(), "workspace": {"branch": BRANCH, "baseBranch": "main", "baseCommit": BASE}}


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj))


class LiveFixture(unittest.TestCase):
    """A complete evidence directory for a successful live run: every file the m1-run job and the m1-acceptance job contribute."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ev = pathlib.Path(self.tmp.name) / "ev"
        self.receipt = {"fnExitCode": "0", "outcome": "success", "phase": "done", "runId": RUN, "deliveredCommit": COMMIT,
                        "pullRequestUrl": URL, "ledger": {"runs": {RUN: {"committedUsd": 1.25, "pendingUsd": 0}}}}
        self.run = run_state()
        self.pr = {"url": URL, "draft": True, "state": "open", "head": COMMIT, "headRef": BRANCH, "headRepo": "gchalono/test-app", "base": "main", "baseSha": BASE, "createdAt": "2026-12-23T04:00:00Z"}
        self.recording = {"schema": "fusion-recorded-chat-v1", "runId": RUN, "model": "gpt-5.4-mini-2026-03-17", "exchanges": [{"request": {}, "response": {}}], "failures": []}
        self.effective = SCOPE
        self.commit_obj = {"sha": COMMIT, "tree": TREE, "parents": [BASE]}
        self.acc = acceptance_record()
        self.rc = "0"

    def tearDown(self):
        self.tmp.cleanup()

    def reset(self):
        self.tearDown(); self.setUp()

    def materialize(self, skip=()):
        files = {"rc": ("fn-exit-code", self.rc + "\n"), "receipt": ("m1-receipt.json", self.receipt), "run": ("run-1.json", self.run), "pr": ("pull-request.json", self.pr),
                 "scope": ("source-scope.json", SCOPE), "recording": ("exchanges.json", self.recording), "effective": ("effective-source-scope.json", self.effective),
                 "commit": ("delivered-commit.json", self.commit_obj), "acceptance": ("behavioral-acceptance.json", self.acc)}
        for key, (name, obj) in files.items():
            if key not in skip:
                write(self.ev / name, obj)

    def judge(self, mode="live", skip=()):
        self.materialize(skip)
        try:
            return getattr(verdict, mode)(str(self.ev), ENV)
        except verdict.Refused as e:
            return "REFUSED: " + str(e)

    def refused(self, needle, skip=(), mode="live"):
        out = self.judge(mode, skip)
        self.assertTrue(out.startswith("REFUSED: "), out)
        self.assertIn(needle, out)


class LiveVerdict(LiveFixture):
    def test_complete_delivery_succeeds(self):
        out = self.judge()
        self.assertTrue(out.startswith("success: "), out)
        self.assertIn("11 model call(s)", out)

    def test_delivery_mode_does_not_need_acceptance_but_live_does(self):
        self.assertEqual(self.judge("delivery", skip=("acceptance",))["commit"], COMMIT)
        self.reset()
        self.refused("behavioral-acceptance.json", skip=("acceptance",))

    def test_startup_refusal_of_run_51223296713_fails(self):
        # Receipt fields exactly as run 51223296713 printed them; fn wrote nothing parsable to stdout.
        self.rc = "2"
        self.receipt = {"deliveredCommit": None, "fnExitCode": "2", "outcome": None, "phase": None, "pullRequestUrl": None,
                        "runId": "20261223-021558-ledgerline-milestone-1-a-8f42", "ledger": None}
        self.run = ""
        for mode in ("delivery", "live"):
            with self.subTest(mode=mode):
                self.refused("fn exited 2", skip=("pr", "commit", "acceptance"), mode=mode)

    def test_startup_refusal_fails_even_if_exit_code_were_lost(self):
        self.refused("fn-exit-code missing", skip=("rc", "pr"))

    def test_missing_receipt_fails(self):
        self.refused("receipt missing", skip=("receipt",))

    def test_unparsable_receipt_fails(self):
        self.receipt = "{not json"
        self.refused("receipt is not valid JSON")

    def test_withheld_evidence_fails(self):
        write(self.ev / "WITHHELD", "evidence withheld")
        self.refused("fn-exit-code missing", skip=("rc", "receipt", "run", "pr", "recording", "effective", "commit", "acceptance", "scope"))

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
                self.reset()
                self.run[key] = value
                self.refused("disagrees with the receipt")

    def test_pull_request_mismatches_fail(self):
        for key, value, needle in (("draft", False, "not a draft"), ("state", "closed", "state is closed"), ("head", "f" * 40, "is not the delivered commit"),
                                   ("headRepo", "someone/test-app", "head repository"), ("base", "dev", "base is dev"), ("url", URL + "0", "is not the receipt's")):
            with self.subTest(key=key):
                self.reset()
                self.pr[key] = value
                self.refused(needle)

    def test_spending_outside_controls_fails(self):
        for entry, needle in (({"committedUsd": 4.01, "pendingUsd": 0}, "outside [0, 4.0]"), ({"committedUsd": 1.25, "pendingUsd": 0.5}, "pending spend"),
                              ({"committedUsd": 1.25, "pendingUsd": 0, "overrunUsd": 0.01}, "overrun"), (None, "no entry for run")):
            with self.subTest(entry=entry):
                self.reset()
                self.receipt["ledger"] = {"runs": {RUN: entry} if entry else {}}
                self.refused(needle)
        self.reset()
        self.receipt["ledger"] = None
        self.refused("no runs table")

    def test_missing_or_failed_engine_behavioral_evidence_fails(self):
        del self.run["behaviorEvidence"]
        self.refused("not bound to the approved tree")
        self.reset()
        self.run["behaviorEvidence"]["observations"][0]["actual"] = "other"
        self.refused("did not match")
        self.reset()
        self.run["behaviorEvidence"]["observations"] = [o for o in self.run["behaviorEvidence"]["observations"] if o["criterion"] != SCOPE["checks"][2]["criterion"]]
        self.refused("no observation for")
        self.reset()
        self.run["behaviorEvidence"]["observations"] = [o for o in self.run["behaviorEvidence"]["observations"] if not o["procedure"].startswith("property:")]
        self.refused("generated observation(s)")
        self.reset()
        self.run["behaviorEvidence"]["observations"] = self.run["behaviorEvidence"]["observations"][1:]
        self.refused("fixed-case observation(s)")
        self.reset()
        self.refused("source scope missing", skip=("scope",))

    def test_cli_exit_status(self):
        self.materialize()
        script = str(LEDGERLINE / "m1-verdict.py")
        for mode in ("delivery", "live"):
            ok = subprocess.run([sys.executable, "-I", script, mode, str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
            self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        write(self.ev / "fn-exit-code", "2\n")
        for mode in ("delivery", "live"):
            bad = subprocess.run([sys.executable, "-I", script, mode, str(self.ev)], env={**os.environ, **ENV}, capture_output=True, text=True)
            self.assertEqual(bad.returncode, 1)
            self.assertIn("::error::", bad.stdout)


class OutcomeAuditNegativeControls(LiveFixture):
    """Claude-5 outcome audit (gchalono/Fusion#110): a receipt and PR that look successful must still fail without execution, a completed in-scope candidate,
    behavioral verification bound to the approved tree, delivery of exactly that tree, and behavioral acceptance of the delivered head."""

    def test_zero_model_calls_fail(self):
        for u in self.run["usage"].values(): u["modelCalls"] = 0
        self.refused("0 model calls")

    def test_missing_usage_fails(self):
        del self.run["usage"]
        self.refused("no usage record")

    def test_missing_or_empty_recording_fails(self):
        self.refused("exchange recording missing", skip=("recording",))
        self.reset(); self.recording["exchanges"] = []
        self.refused("holds no exchanges")

    def test_recording_of_another_run_fails(self):
        self.recording["runId"] = "other"
        self.refused("not this run's")

    def test_zero_spend_fails(self):
        self.receipt["ledger"]["runs"][RUN]["committedUsd"] = 0
        self.run["budget"]["committedUsd"] = 0
        self.refused("$0 committed")

    def test_state_and_ledger_disagreement_fails(self):
        self.run["budget"]["committedUsd"] = 0.5
        self.refused("disagrees with the ledger")

    def test_ledger_with_other_runs_fails(self):
        self.receipt["ledger"]["runs"]["other"] = {"committedUsd": 0, "pendingUsd": 0}
        self.refused("expected only")

    def test_state_pending_spend_fails(self):
        self.run["budget"]["pendingUsd"] = 0.01
        self.refused("run state pending spend")

    def test_unchanged_candidate_fails(self):
        self.run["filesChanged"] = []
        self.refused("candidate is unchanged")

    def test_change_outside_scope_fails(self):
        self.run["filesChanged"].append(".github/workflows/x.yml")
        self.refused("outside the source scope")

    def test_unapproved_candidate_fails(self):
        del self.run["approval"]
        self.refused("no approved tree")

    def test_missing_effective_scope_fails(self):
        self.refused("effective source scope missing", skip=("effective",))

    def test_behavior_evidence_for_another_tree_or_scope_fails(self):
        self.run["behaviorEvidence"]["tree"] = "9" * 40
        self.refused("not bound to the approved tree")
        self.reset(); self.run["behaviorEvidence"]["policyDigest"] = "0" * 64
        self.refused("not bound to this source scope")

    def test_missing_delivered_commit_record_fails(self):
        self.refused("delivered-commit.json", skip=("commit",))

    def test_delivered_tree_is_not_the_approved_tree_fails(self):
        self.commit_obj["tree"] = "9" * 40
        self.refused("is not the approved, behaviorally verified tree")

    def test_delivered_record_for_another_commit_fails(self):
        self.commit_obj["sha"] = "f" * 40
        self.refused("delivered commit record is for")

    def test_delivered_parents_not_the_base_fail(self):
        for parents in ([], ["9" * 40], [BASE, "9" * 40]):
            with self.subTest(parents=parents):
                self.reset(); self.commit_obj["parents"] = parents
                self.refused("are not exactly the run's base")

    def test_pull_request_from_another_branch_fails(self):
        self.pr["headRef"] = "someone-else"
        self.refused("is not the run's branch")

    def test_missing_acceptance_fails(self):
        self.refused("behavioral-acceptance.json", skip=("acceptance",))

    def test_failed_abstained_or_unjudged_probes_fail(self):
        for v in ("fail", "abstain", None):
            with self.subTest(verdict=v):
                self.reset(); self.acc["probes"][1]["verdict"] = v
                self.refused("probes did not all pass")

    def test_empty_probes_fail(self):
        self.acc["probes"] = []
        self.refused("ran no probes")

    def test_overall_verdict_not_pass_fails(self):
        for v in ("fail", "incomplete", None):
            with self.subTest(verdict=v):
                self.reset(); self.acc["verdict"] = v
                self.refused("verdict is")

    def test_acceptance_of_another_commit_or_tree_fails(self):
        self.acc["commit"] = "f" * 40
        self.refused("not the delivered")
        self.reset(); self.acc["tree"] = "9" * 40
        self.refused("not the delivered")

    def test_stale_acceptance_schema_fails(self):
        self.acc["schema"] = "fusion-m1-acceptance-v0"
        self.refused("behavioral acceptance schema is")

    def test_summary_shaped_status_cannot_stand_in_for_state(self):
        # `fn run status --json` prints a RunSummary (`id`, no `commit`); a receipt or run record built from it must not pass.
        self.run = {"id": RUN, "outcome": "success", "phase": "done", "prUrl": URL}
        self.refused("disagrees with the receipt")


class AcceptanceVerdict(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        write(self.dir / "scope.json", SCOPE)

    def tearDown(self):
        self.tmp.cleanup()

    def judge(self, record, commit=COMMIT, tree=None):
        write(self.dir / "acc.json", record)
        try:
            return verdict.acceptance(str(self.dir / "acc.json"), commit, str(self.dir / "scope.json"), tree)
        except verdict.Refused as e:
            return "REFUSED: " + str(e)

    def test_passing_acceptance_on_the_delivered_commit(self):
        self.assertTrue(self.judge(acceptance_record()).startswith("acceptance: "))
        self.assertTrue(self.judge(acceptance_record(), tree=TREE).startswith("acceptance: "))

    def test_failed_observation_fails(self):
        r = acceptance_record(); r["observations"][-1].update(ok=False, actual="y")
        self.assertIn("failed, missing or inconsistent", self.judge(r))

    def test_acceptance_on_another_commit_or_tree_fails(self):
        self.assertIn("not the delivered", self.judge(acceptance_record(commit="f" * 40)))
        self.assertIn("not the delivered", self.judge(acceptance_record(), tree="9" * 40))

    def test_missing_generated_or_case_observations_fail(self):
        r = acceptance_record(); r["observations"] = [o for o in r["observations"] if o["kind"] != "generated"]
        self.assertIn("generated observation(s)", self.judge(r))
        r = acceptance_record(); r["observations"] = [o for o in r["observations"] if not (o["check"] == 1 and o["kind"] == "case")]
        self.assertIn("fixed-case observation(s)", self.judge(r))

    def test_probe_count_and_criteria_must_match_the_checks(self):
        r = acceptance_record(); r["probes"] = r["probes"][:-1]
        self.assertIn("probe(s) for", self.judge(r))
        r = acceptance_record(); r["probes"][0]["criterion"] = "something else"
        self.assertIn("no probe for its criterion", self.judge(r))

    def test_missing_record_or_verdict_fails(self):
        r = acceptance_record(); del r["verdict"]
        self.assertIn("verdict is None", self.judge(r))
        self.assertEqual(verdict.main(["acceptance", str(self.dir / "absent.json"), COMMIT, str(self.dir / "scope.json")], ENV), 1)

    def test_controls(self):
        good = acceptance_record()
        bad_gen = acceptance_record(); bad_gen["verdict"] = "fail"
        bad_gen["observations"][len(SCOPE["checks"][0]["cases"]) + SCOPE["checks"][0]["property"]["count"] + 3].update(kind="generated", ok=False)
        bad_case = acceptance_record(); bad_case["verdict"] = "fail"; bad_case["observations"][0].update(ok=False)
        for name, rc, rec in (("spec-fixture", 0, good), ("empty-base", 1, bad_case), ("table-404", 1, bad_gen)):
            write(self.dir / "c" / f"{name}.exit", f"{rc}\n"); write(self.dir / "c" / f"{name}.json", rec)
        self.assertTrue(verdict.controls(str(self.dir / "c")).startswith("controls: "))
        self.assertIn("full acceptance contract", verdict.controls(str(self.dir / "c"), str(self.dir / "scope.json"), COMMIT))
        with self.assertRaises(verdict.Refused): verdict.controls(str(self.dir / "c"), str(self.dir / "scope.json"), "f" * 40)
        self.assertEqual(verdict.main(["controls", str(self.dir / "c"), str(self.dir / "scope.json"), COMMIT], ENV), 0)
        write(self.dir / "c" / "empty-base.exit", "0\n")
        with self.assertRaises(verdict.Refused): verdict.controls(str(self.dir / "c"))
        write(self.dir / "c" / "empty-base.exit", "1\n"); write(self.dir / "c" / "table-404.json", bad_case)
        with self.assertRaises(verdict.Refused): verdict.controls(str(self.dir / "c"))
        write(self.dir / "c" / "table-404.json", bad_gen); write(self.dir / "c" / "spec-fixture.json", bad_case)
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
               "PRICE_CACHED": "0.075", "PRICE_OUTPUT": "4.50", "MAX_OUTPUT_TOKENS": "32000", "THINKING": "off", "MAX_DURATION_MINUTES": "80"}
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
        # FNXC:M1LiveRun 2026-12-23-07:12: the performance-first configuration passes the configured reasoning level to every role (off since 2026-12-23-07:29, run 51275045790).
        self.assertEqual(argv[argv.index("--thinking") + 1], "off")

    def test_controller_setup_is_idempotent(self):
        # CI run 51235040241: the second m1_controller_setup call in one job (dispatch-boundary check after the exact-command preflight) failed on the multi-valued helper key.
        with tempfile.TemporaryDirectory() as home:
            env = {"PATH": "/usr/bin:/bin", "HOME": home, "RUNS": home + "/r", "LEDGER": home + "/l/ledger.json", "EV": home + "/e", "PREFIX": home + "/p"}
            for _ in range(3):
                subprocess.run(["bash", "-c", f'source "{LEDGERLINE}/live-command.sh" && m1_controller_setup'], env=env, check=True, capture_output=True)
            helpers = subprocess.run(["git", "config", "--global", "--get-all", "credential.https://github.com.helper"], env=env, capture_output=True, text=True, check=True).stdout
            self.assertEqual(helpers, "\n!gh auth git-credential\n")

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

    @staticmethod
    def jobs_text():
        text = WORKFLOW.read_text()
        return text[text.index("      - name: Collect receipts"):text.index("      - name: Refuse to publish evidence")]

    def step(self, job, title):
        found = [s for s in self.steps[job] if s.startswith(f"name: {title}")]
        self.assertEqual(len(found), 1, title)
        return found[0]

    def index(self, job, title):
        return next(i for i, s in enumerate(self.steps[job]) if s.startswith(f"name: {title}"))

    def test_delivery_verdict_gates_the_live_job(self):
        v = self.step("m1-run", "Delivery verdict")
        self.assertIn("always()", v)
        self.assertIn("needs.preflight.outputs.mode == 'live'", v)
        self.assertIn("m1-verdict.py\" delivery", v)
        self.assertNotIn("continue-on-error", self.jobs["m1-run"])
        self.assertNotIn("|| true", v)
        self.assertIn("exit $rc", v)
        order = [self.index("m1-run", t) for t in ("Run installed fn (billable)", "Collect receipts", "Refuse to publish evidence", "Delivery verdict", "Upload M1 evidence")]
        self.assertEqual(order, sorted(order))

    def test_final_verdict_job_joins_delivery_and_acceptance(self):
        job = self.jobs["m1-verdict"]
        self.assertIn("needs: [preflight, build, m1-run, m1-acceptance]", job)
        # Runs after a failed m1-run (and then fails closed); a cancelled workflow is not judged.
        self.assertIn("!cancelled() && needs.preflight.outputs.mode == 'live'", job)
        for forbidden in ("secrets.", "environment:", "continue-on-error"):
            self.assertNotIn(forbidden, job)
        v = self.step("m1-verdict", "M1 verdict")
        self.assertIn("m1-verdict.py\" live", v)
        self.assertIn("behavioral-acceptance.json", v)
        self.assertIn("exit $rc", v)
        self.assertNotIn("|| true", v)
        # FNXC:M1BIndependentAcceptance 2026-12-23-08:15: the M1-B verdict also requires independent acceptance of the delivered commit and tree.
        self.assertIn("m1b-verdict.py\" independent", v)
        self.assertIn("independent-acceptance.json", v)
        ind = self.step("m1-acceptance", "Independent black-box acceptance")
        self.assertIn("independent-acceptance.mts", ind)
        self.assertIn("steps.head.outcome == 'success'", ind)

    def test_challenge_store_never_enters_evidence(self):
        receipts = self.step("m1-run", "Collect receipts")
        self.assertIn("--exclude='./.*'", receipts)
        self.assertNotIn('cp -r "$RUNS"', receipts)
        self.assertNotIn("cp -a \"$RUNS\"", receipts)
        scan = self.step("m1-run", "Refuse to publish evidence")
        self.assertIn(".behavior-challenges", scan)
        self.assertIn("WITHHELD", scan)
        for job in ("build", "m1-acceptance"):
            for upload in (s for s in self.steps[job] if s.startswith("name: Upload")):
                self.assertNotIn("m1-runs", upload)
                self.assertNotIn("$RUNS", upload)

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

    def test_acceptance_job_verifies_the_delivered_head(self):
        job = self.jobs["m1-acceptance"]
        self.assertIn("needs: [preflight, build, m1-run]", job)
        self.assertIn("!cancelled()", job)
        for forbidden in ("secrets.", "environment:", "continue-on-error"):
            self.assertNotIn(forbidden, job)
        acc = self.step("m1-acceptance", "Behavioral acceptance of the delivered head")
        for needle in ("fetch-commit.sh", "acceptance.mts", "behavioral-acceptance.json", "m1-verdict.py\" acceptance", "$HEAD_TREE", "exit 1"):
            self.assertIn(needle, acc)
        confirm = self.step("m1-acceptance", "Re-confirm delivery")
        self.assertIn("m1-verdict.py\" delivery", confirm)
        self.assertIn("delivered-commit.json", confirm)
        order = [self.index("m1-acceptance", t) for t in ("Download M1 live evidence", "Re-confirm delivery", "Behavioral acceptance of the delivered head", "Upload acceptance evidence")]
        self.assertEqual(order, sorted(order))

    def test_acceptance_gate_controls_run_before_approval(self):
        ctl = self.step("build", "Behavioral acceptance gate controls")
        for needle in ("fetch-commit.sh", "acceptance.mts", "m1-verdict.py\" controls", "table-404", "empty-base", "spec-fixture", '"$TEST_APP_BASE" -', 'controls "$r" "$c/../source-scope.json" "$TEST_APP_BASE"'):
            self.assertIn(needle, ctl)
        self.assertLess(self.index("build", "Behavioral acceptance gate controls"), self.index("build", "Upload preflight evidence"))

    def test_dispatch_boundary_runs_before_approval(self):
        step = self.step("build", "Dispatch boundary at the live ceiling")
        self.assertIn("dispatch-boundary-check.sh", step)
        self.assertNotIn("|| true", step)
        self.assertNotIn("secrets.", self.jobs["build"])
        self.assertLess(self.index("build", "Exact live command"), self.index("build", "Dispatch boundary at the live ceiling"))
        self.assertLess(self.index("build", "Dispatch boundary at the live ceiling"), self.index("build", "Upload preflight evidence"))
        check = (LEDGERLINE / "dispatch-boundary-check.sh").read_text()
        self.assertIn('m1_live_command "$MAX_COST_USD"', check)
        self.assertIn("OPENAI_API_KEY=m1-dispatch-dummy controller", check)
        self.assertIn('"${M1_START[@]}" "${M1_COMMON[@]}"', check)

    def test_realistic_verdict_runs_before_approval(self):
        step = self.step("build", "Realistic verdict classification")
        for needle in ("e2e-driver.ts happy", "e2e-scope.mts", "realistic-verdict.py", '"$EV/run-1.json" "$EV/fn-exit-code"', "exit 1"):
            self.assertIn(needle, step)
        self.assertNotIn("|| true", step)
        self.assertLess(self.index("build", "Exact live command"), self.index("build", "Realistic verdict classification"))
        self.assertLess(self.index("build", "Realistic verdict classification"), self.index("build", "Upload preflight evidence"))

    def test_same_runner_layout(self):
        line = '{ echo "EV=$RUNNER_TEMP/m1-evidence"; echo "PREFIX=$RUNNER_TEMP/fusion-installed"; echo "RUNS=$RUNNER_TEMP/m1-runs"; echo "LEDGER=$RUNNER_TEMP/m1-ledger/ledger.json"; } >> "$GITHUB_ENV"'
        self.assertIn(line, self.jobs["build"])
        self.assertIn(line, self.jobs["m1-run"])


class ReceiptCollection(unittest.TestCase):
    """Runs the workflow's own receipt code (extracted verbatim from the Collect receipts step) against a runs directory laid out as the engine writes it."""

    @classmethod
    def setUpClass(cls):
        text = WORKFLOW.read_text()
        body = text[text.index("      - name: Collect receipts"):text.index("      - name: Refuse to publish evidence")]
        lines = [l[10:] if l.startswith(" " * 10) else l.strip() for l in body.splitlines()]
        cls.copy = "\n".join(l for l in lines if l.startswith(('mkdir -p "$EV/runs"', 'tar -C "$RUNS"')))
        assert cls.copy.count("\n") == 1, cls.copy
        cls.select = [l for l in lines if l.startswith(("mapfile -t ids", 'id=""'))]
        start = next(i for i, l in enumerate(lines) if l.startswith("python3 -I - \"$EV\" \"$id\" <<'PY'"))
        end = next(i for i in range(start + 1, len(lines)) if lines[i] == "PY")
        cls.receipt_py = "\n".join(lines[start + 1:end]) + "\n"
        assert len(cls.select) == 2, cls.select

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = pathlib.Path(self.tmp.name)
        self.runs, self.ev = root / "runs", root / "ev"
        self.runs.mkdir(); self.ev.mkdir()
        (self.runs / ".behavior-challenges").mkdir()
        write(self.runs / ".behavior-challenges" / ("d" * 64 + ".json"), {"secret": "0" * 64, "counterexamples": [["confidential"]]})
        self.state = run_state()
        write(self.runs / RUN / "state.json", self.state)
        write(self.ev / "fn-exit-code", "0\n")
        write(self.ev / "ledger.json", {"runs": {RUN: {"committedUsd": 1.25, "pendingUsd": 0}}})

    def tearDown(self):
        self.tmp.cleanup()

    def collect(self):
        env = {"PATH": "/usr/bin:/bin", "RUNS": str(self.runs), "EV": str(self.ev)}
        script = "set -uo pipefail\n" + self.copy + "\n" + "\n".join(self.select) + '\nprintf "%s" "$id"\n'
        out = subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True)
        run_id = out.stdout
        env.update(RUN_URL="https://example.invalid/run", IN_SHA="1" * 40, IN_TREE="2" * 40, TGZ_SHA256="3" * 64, M1_SPEC_SHA256="4" * 64,
                   M1_EXECUTION_PAYLOAD_SHA256="5" * 64, M1_SOURCE_SCOPE_SHA256="6" * 64, M1_EFFECTIVE_SCOPE_SHA256="7" * 64, TEST_APP="gchalono/test-app",
                   TEST_APP_BASE=BASE, MODEL="openai/gpt-5.4-mini-2026-03-17", PRICE_INPUT="0.75", PRICE_CACHED="0.075", PRICE_OUTPUT="4.50", MAX_COST_USD="4")
        subprocess.run([sys.executable, "-I", "-c", self.receipt_py, str(self.ev), run_id], env=env, capture_output=True, text=True, check=True)
        return run_id, json.loads((self.ev / "m1-receipt.json").read_text())

    def test_receipt_comes_from_the_full_state(self):
        run_id, receipt = self.collect()
        self.assertEqual(run_id, RUN)
        self.assertEqual((receipt["runId"], receipt["outcome"], receipt["phase"], receipt["deliveredCommit"], receipt["pullRequestUrl"]), (RUN, "success", "done", COMMIT, URL))

    def test_challenge_store_is_not_copied_or_selected(self):
        self.collect()
        self.assertTrue((self.ev / "runs" / RUN / "state.json").is_file())
        self.assertEqual([p for p in self.ev.rglob("*") if ".behavior-challenges" in p.parts], [])
        self.assertNotIn("confidential", "".join(p.read_text() for p in self.ev.rglob("*") if p.is_file()))

    def test_ambiguous_or_missing_run_names_no_run(self):
        write(self.runs / "20261223-999999-other" / "state.json", {"runId": "20261223-999999-other", "outcome": "success", "commit": COMMIT})
        run_id, receipt = self.collect()
        self.assertEqual(run_id, "")
        self.assertIsNone(receipt["outcome"])
        self.assertIsNone(receipt["deliveredCommit"])

    def test_state_for_another_run_is_ignored(self):
        self.state["runId"] = "other"
        write(self.runs / RUN / "state.json", self.state)
        _, receipt = self.collect()
        self.assertIsNone(receipt["outcome"])

    def test_pull_request_and_commit_records_are_fetched(self):
        receipts = WorkflowWiring.jobs_text()
        self.assertIn('"createdAt":d["created_at"]', receipts)
        self.assertIn("/git/commits/$commit", receipts)
        self.assertIn("delivered-commit.json", receipts)


if __name__ == "__main__":
    unittest.main()
