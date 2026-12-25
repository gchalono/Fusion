"""Credential containment of the spec-only smoke job log, tested with synthetic credentials only.

FNXC:SpecOnlySmoke 2026-12-24-22:03:
Operator directive (release convergence): the credential scan must cover everything the smoke job prints into its log, including the candidate patch, before any credential-bearing live run.
These tests execute the workflow's own step scripts (extracted from spec-only-smoke.yml, not copies) against a fake run whose candidate commit, stderr and evidence contain synthetic secrets, and assert on the combined output the job log would show.
No real credential is used anywhere: the values below are random-looking strings with the provider prefixes.

FNXC:SpecOnlySmoke 2026-12-24-22:11:
Operator directive (manual dispatch): the workflow starts only from a manual dispatch, runs a free preflight by default, and runs the billable job only in billable mode, from main, after preflight, behind m1-live approval, on a candidate whose commit and tree match the accepted identity.
DispatchGuards below executes the input-validation and identity scripts and checks the trigger and job gating, so a workflow edit that reopens an automatic or unguarded billable path fails here.

FNXC:SpecOnlySmoke 2026-12-25-06:15:
Operator directive (successor-9 delivery contract): the smoke job result follows the candidate's delivery status. DeliveryOutcome below runs the workflow's own "Smoke evidence" step against fake run states:
verified delivery passes; an unverified draft delivery passes with a warning and its outstanding items and is never shown as approved; an execution failure or a run that delivered nothing fails; a state without "status" keeps the former outcome-success rule; a status that claims more than the state's own delivery fields fails.

FNXC:SpecOnlySmoke 2026-12-25-22:09:
Operator directive (Artifex release): smoke plus three demonstrations with the same controls. Assignments below runs resolve-assignment.py: only a registered, spec-only, exactly matching control-owned assignment resolves, and nothing comes from the candidate.
The reviewer runs on a separately priced model fixed in the workflow (not an input). Every provider recording is withheld on any credential hit. A verified result needs verification passed and review approved.

Run: python3 -I .github/smoke/test_smoke_evidence.py
"""
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/spec-only-smoke.yml"
CHECK_WORKFLOW = ROOT / ".github/workflows/smoke-workflow-check.yml"
# Synthetic only. The "configured" values stand in for OPENAI_API_KEY and TEST_APP_DELIVERY_TOKEN; SHAPED is a credential-shaped string that is not a configured secret.
FAKE_OPENAI = "sk-proj-SYNTHETICopenai000000000000000000"
FAKE_DELIVERY = "github_pat_SYNTHETICdelivery0000000000000000"
SHAPED = "ghp_SYNTHETICshapedtoken00000000000000000"
SECRETS = (FAKE_OPENAI, FAKE_DELIVERY, SHAPED)
SCANNER = 'python3 -I "$SMOKE_CONTROL/scan-evidence.py"'


def steps() -> dict[str, dict[str, str]]:
    """name -> {"if": condition, "run": script} for every step of the smoke job, parsed without a YAML dependency."""
    lines = WORKFLOW.read_text().splitlines()
    out: dict[str, dict[str, str]] = {}
    i = 0
    while i < len(lines):
        m = re.match(r"^(\s*)- name: (.+)$", lines[i])
        if not m:
            i += 1
            continue
        indent, name = len(m.group(1)), m.group(2).strip()
        step: dict[str, str] = {}
        i += 1
        while i < len(lines) and not re.match(rf"^\s{{{indent}}}- ", lines[i]) and (not lines[i].strip() or len(lines[i]) - len(lines[i].lstrip()) > indent):
            key = re.match(rf"^\s{{{indent + 2}}}(if|run): ?(.*)$", lines[i])
            if key and key.group(1) == "run" and key.group(2).strip() == "|":
                body, i = [], i + 1
                while i < len(lines) and (not lines[i].strip() or len(lines[i]) - len(lines[i].lstrip()) > indent + 2):
                    body.append(lines[i][indent + 4:])
                    i += 1
                step["run"] = "\n".join(body) + "\n"
                continue
            if key:
                step[key.group(1)] = key.group(2).strip()
            i += 1
        out[name] = step
    return out


def git(repo: pathlib.Path, *args: str) -> str:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(repo.parent), "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=env).stdout.strip()


class SmokeLogContainment(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        t = pathlib.Path(self.tmp.name)
        self.runner_temp, self.runs = t / "runner", t / "runner/runs"
        self.run_dir = self.runs / "run-1"
        repo = self.run_dir / "repo"
        repo.mkdir(parents=True)
        (self.runner_temp / "ev").mkdir(parents=True)
        git(repo, "init", "-q", "-b", "main")
        (repo / "app.py").write_text("print('base')\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "base")
        self.base = git(repo, "rev-parse", "HEAD")
        self.repo = repo
        (self.run_dir / "state.json").write_text('{"outcome": "success", "phase": "done"}\n')
        (self.run_dir / "events.jsonl").write_text('{"type": "run-started"}\n')
        (self.run_dir / "report.md").write_text("# report\n")
        (self.runner_temp / "ev/run.json").write_text("{}\n")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def candidate(self, text: str) -> None:
        (self.repo / "fixture.txt").write_text(text)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "candidate")

    def run_job(self, *, stderr: str = "fn finished\n", scanner: str | None = None, skip_scan: bool = False) -> tuple[str, dict[str, str]]:
        """Run every step after the billable one, in workflow order, as the job would, and return the combined log and step outputs."""
        (self.runner_temp / "ev/run.stderr").write_text(stderr)
        all_steps = list(steps().items())
        names = [n for n, _ in all_steps]
        after = names[names.index("Run fn (billable, spec-only)") + 1:]
        outputs = self.runner_temp / "outputs"
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.runner_temp), "RUNNER_TEMP": str(self.runner_temp),
               "RUNS_ROOT": str(self.runs), "RUN_DIR": str(self.run_dir), "TEST_APP_BASE": self.base, "GITHUB_OUTPUT": str(outputs),
               "GITHUB_ENV": str(self.runner_temp / "env"), "OPENAI_API_KEY": FAKE_OPENAI, "GH_TOKEN": FAKE_DELIVERY,
               "SMOKE_CONTROL": str(ROOT / ".github/smoke")}
        log, scanned = [], False
        self.last_failing_step = None
        for name in after:
            step = dict(all_steps)[name]
            cond = step.get("if", "")
            if "run" not in step or "upload" in name.lower() or "Preserve" in name:
                continue
            # The two conditions this workflow uses on these steps: the scan completed, or it did not.
            if "outputs.scanned == 'true'" in cond and not scanned:
                continue
            if "outputs.scanned != 'true'" in cond and scanned:
                continue
            script = step["run"]
            if name == "Refuse to publish evidence containing a credential":
                if skip_scan:
                    continue
                if scanner:
                    script = script.replace(SCANNER, scanner)
            proc = subprocess.run(["bash", "-c", script], cwd=ROOT, env=env, capture_output=True, text=True)
            log.append(proc.stdout + proc.stderr)
            if proc.returncode != 0:
                self.last_failing_step = name
            if outputs.exists() and "scanned=true" in outputs.read_text():
                scanned = True
        return "".join(log), {"scanned": "true" if scanned else ""}

    def assertNoSecret(self, log: str) -> None:
        for secret in SECRETS:
            self.assertNotIn(secret, log)

    def test_credential_shaped_string_in_the_candidate_patch_is_redacted_before_it_is_printed(self) -> None:
        self.candidate(f"token = '{SHAPED}'\n")
        log, _ = self.run_job()
        self.assertNoSecret(log)
        # Legitimate evidence stays: the candidate patch is printed, with the token redacted.
        self.assertIn("fixture.txt", log)
        self.assertIn("[REDACTED-CREDENTIAL-SHAPED]", log)

    def test_configured_secret_in_the_candidate_patch_withholds_the_patch_from_the_log(self) -> None:
        self.candidate(f"key = '{FAKE_OPENAI}'\n")
        log, _ = self.run_job()
        self.assertNoSecret(log)
        self.assertIn("candidate patch withheld", log)

    def test_fn_stderr_is_printed_only_after_the_scan_and_redacted(self) -> None:
        self.candidate("ok\n")
        log, _ = self.run_job(stderr=f"Error: request failed near {SHAPED}\n")
        self.assertNoSecret(log)
        self.assertIn("Error: request failed near [REDACTED-CREDENTIAL-SHAPED]", log)
        billable = steps()["Run fn (billable, spec-only)"]["run"]
        self.assertNotRegex(billable, r"(tail|cat|head)[^\n]*run\.stderr", "the billable step must not print fn's stderr before the scan")

    def test_fn_stderr_holding_a_configured_secret_is_withheld(self) -> None:
        self.candidate("ok\n")
        log, _ = self.run_job(stderr=f"Error: Authorization: Bearer {FAKE_DELIVERY}\n")
        self.assertNoSecret(log)
        self.assertIn("fn stderr withheld", log)
        # The clean candidate patch is still printed: one withheld file does not suppress the rest of the evidence.
        self.assertIn("fixture.txt", log)

    def test_a_scanner_crash_prints_nothing_and_fails_the_job(self) -> None:
        self.candidate(f"token = '{SHAPED}'\n")
        evidence = steps()["Smoke evidence (printed into the log)"]
        self.assertIn("steps.credential-scan.outputs.scanned == 'true'", evidence.get("if", ""))
        self.assertIn(SCANNER, steps()["Refuse to publish evidence containing a credential"]["run"])
        log, outputs = self.run_job(scanner="python3 -I -c 'raise SystemExit(1)'")
        self.assertEqual(outputs["scanned"], "")
        self.assertNoSecret(log)
        self.assertNotIn("fixture.txt", log)
        self.assertIn("the credential scan did not complete", log)
        self.assertEqual(self.last_failing_step, "Refuse to authorise publication without a completed credential scan")

    def test_a_skipped_scan_prints_nothing(self) -> None:
        self.candidate(f"key = '{FAKE_OPENAI}'\n")
        log, outputs = self.run_job(skip_scan=True)
        self.assertEqual(outputs["scanned"], "")
        self.assertNoSecret(log)
        self.assertIn("the credential scan did not complete", log)

    # FNXC:SpecOnlySmoke 2026-12-25-22:09: ported from the final successor's own copy: a reviewer on another model writes ev/exchanges.<model>.json; it is restricted exactly like exchanges.json.
    def test_every_provider_recording_is_withheld_on_any_hit(self) -> None:
        ev = self.runner_temp / "ev"
        (ev / "exchanges.json").write_text('{"exchanges": []}\n')
        (ev / "exchanges.strong-model.json").write_text(f'{{"requestBody": "{SHAPED}"}}\n')
        self.candidate("ok\n")
        log, outputs = self.run_job()
        self.assertEqual(outputs["scanned"], "true")
        self.assertNoSecret(log)
        self.assertFalse((ev / "exchanges.strong-model.json").exists())
        self.assertFalse((ev / "exchanges.json").exists())
        uploads = WORKFLOW.read_text()
        self.assertIn("path: ${{ runner.temp }}/ev/exchanges*.json", uploads)

    def test_a_clean_second_recording_is_kept_for_the_restricted_upload(self) -> None:
        ev = self.runner_temp / "ev"
        (ev / "exchanges.json").write_text('{"exchanges": []}\n')
        (ev / "exchanges.strong-model.json").write_text('{"exchanges": []}\n')
        self.candidate("ok\n")
        _, outputs = self.run_job()
        self.assertEqual(outputs["scanned"], "true")
        self.assertTrue((ev / "exchanges.strong-model.json").exists())


def section(text: str, start: str, stop: str) -> str:
    """The workflow text from the line `start` up to the next line `stop` (both matched exactly at line start)."""
    a = text.index("\n" + start + "\n")
    b = text.index("\n" + stop, a + 1)
    return text[a:b]


class DispatchGuards(unittest.TestCase):
    def setUp(self) -> None:
        self.text = WORKFLOW.read_text()
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = pathlib.Path(self.tmp.name) / "candidate"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        (self.repo / "a.txt").write_text("a\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "c")
        self.commit, self.tree = git(self.repo, "rev-parse", "HEAD"), git(self.repo, "rev-parse", "HEAD^{tree}")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_step(self, name: str, **env: str) -> subprocess.CompletedProcess:
        base = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": self.tmp.name}
        return subprocess.run(["bash", "-c", steps()[name]["run"]], cwd=self.repo, env={**base, **env}, capture_output=True, text=True)

    def test_only_a_manual_dispatch_can_start_the_workflow(self) -> None:
        trigger = section(self.text, "on:", "permissions:")
        self.assertIn("workflow_dispatch:", trigger)
        for event in ("push", "pull_request", "pull_request_target", "schedule", "workflow_run", "workflow_call", "repository_dispatch"):
            self.assertNotRegex(trigger, rf"\n  {event}:", f"{event} must not start the billable workflow")

    def test_the_billable_job_needs_billable_mode_main_preflight_and_m1_live(self) -> None:
        billable = section(self.text, "  smoke:", "      - name: Refuse re-run attempts")
        self.assertIn("needs: preflight", billable)
        self.assertIn("environment: m1-live", billable)
        self.assertIn("if: ${{ inputs.mode == 'billable' && github.ref == 'refs/heads/main' }}", billable)
        preflight = section(self.text, "  preflight:", "  smoke:")
        self.assertNotIn("environment:", preflight)
        self.assertNotIn("secrets.", preflight)
        self.assertIn("default: preflight", section(self.text, "on:", "permissions:"))

    def test_spending_controls_are_fixed_not_inputs(self) -> None:
        inputs = section(self.text, "on:", "permissions:")
        self.assertNotRegex(inputs.lower(), r"cost|budget|model|price|token|duration|reviewer")
        self.assertIn('  MAX_COST_USD: "8"', self.text)
        for fixed in ("  REVIEWER_MODEL: openai/", '  REVIEWER_PRICE_INPUT: "', '  REVIEWER_PRICE_OUTPUT: "'):
            self.assertIn(fixed, self.text)

    def test_no_request_is_priced_below_its_long_context_rate(self) -> None:
        # Long-context billing (above 272K input tokens): 2x input, 1.5x output. The reviewer schedule has no tier in fn, so it is fixed at the long rates; the coder uses fn's tier.
        env = dict(re.findall(r'^  ([A-Z_]+): "?([^"\n]+)"?$', self.text, re.M))
        self.assertEqual(env["LONG_CONTEXT_THRESHOLD"], "272000")
        self.assertAlmostEqual(float(env["PRICE_LONG_INPUT"]), 2 * float(env["PRICE_INPUT"]))
        self.assertAlmostEqual(float(env["PRICE_LONG_OUTPUT"]), 1.5 * float(env["PRICE_OUTPUT"]))
        self.assertEqual((env["REVIEWER_PRICE_INPUT"], env["REVIEWER_PRICE_CACHED"], env["REVIEWER_PRICE_OUTPUT"]), ("5.00", "0.50", "22.50"))
        run = steps()["Run fn (billable, spec-only)"]["run"]
        self.assertIn('--long-context-threshold "$LONG_CONTEXT_THRESHOLD" --price-long-input "$PRICE_LONG_INPUT" --price-long-output "$PRICE_LONG_OUTPUT"', run)

    def test_the_reviewer_model_is_verified_and_passed_with_its_own_prices(self) -> None:
        st = steps()
        self.assertIn('for m in "$MODEL" ${REVIEWER_MODEL:+"$REVIEWER_MODEL"}; do', st["Verify credentials without exposing them"]["run"])
        run = st["Run fn (billable, spec-only)"]["run"]
        self.assertIn('--reviewer-model "$REVIEWER_MODEL" --reviewer-price-input "$REVIEWER_PRICE_INPUT" --reviewer-price-output "$REVIEWER_PRICE_OUTPUT"', run)
        self.assertIn('--max-cost-usd "$MAX_COST_USD"', run)
        self.assertIn("path: ${{ runner.temp }}/ev/exchanges*.json", self.text)

    def test_the_preflight_refuses_a_candidate_without_reviewer_pricing(self) -> None:
        build = steps()["Build and confirm spec-only support (no secrets)"]["run"]
        script = build.split("pnpm build\n", 1)[1].replace("node packages/cli/bin.mjs run --help > \"$RUNNER_TEMP/run-help.txt\"\n", "")
        tmp = pathlib.Path(self.tmp.name)
        help_text = "behavioral checks (cases plus a trusted reference property) are optional\n"
        for extra, expected in (("  --reviewer-price-input/--reviewer-price-output\n", 0), ("", 1)):
            (tmp / "run-help.txt").write_text(help_text + extra)
            r = subprocess.run(["bash", "-c", "set -euo pipefail\n" + script], env={"PATH": os.environ.get("PATH", ""), "RUNNER_TEMP": str(tmp), "REVIEWER_MODEL": "openai/x"}, capture_output=True, text=True)
            self.assertEqual(r.returncode, expected, r.stdout + r.stderr)

    def test_credential_scope_is_checked_before_paid_execution(self) -> None:
        names = list(steps())
        self.assertLess(names.index("Verify credentials without exposing them"), names.index("Run fn (billable, spec-only)"))
        self.assertIn("gchalono/Fusion-acceptance", self.text)

    def test_the_billable_job_repeats_the_preflight_checks_verbatim(self) -> None:
        st = steps()
        for pre, bill in (("Validate the dispatch inputs", "Re-validate the dispatch inputs"), ("Verify the candidate identity", "Re-verify the candidate identity"),
                          ("Verify the candidate identity", "Re-verify the candidate identity after setup and build"),
                          ("Verify the candidate identity", "Re-verify the candidate identity after setup and build (billable)"),
                          ("Build and confirm spec-only support (no secrets)", "Identity and build (no secrets in this step)"), ("Generate the spec-only source scope", "Spec-only source scope")):
            self.assertEqual(st[bill]["run"], st[pre]["run"], f"{bill!r} must run exactly what preflight {pre!r} checked")

    def test_no_run_script_interpolates_an_expression(self) -> None:
        for name, step in steps().items():
            self.assertNotIn("${{", step.get("run", ""), f"step {name!r}: inputs reach scripts only through environment variables")

    def test_control_files_come_from_the_dispatching_commit(self) -> None:
        for name, step in steps().items():
            self.assertNotRegex(step.get("run", ""), r"(?<![\w/\"])\.github/smoke/", f"step {name!r} reads a smoke control file from the candidate checkout")
        # Task, scope and base are what resolve-assignment.py (a control file) wrote in this job's scope step.
        self.assertIn('--base "$BASE_BRANCH" --base-commit "$BASE_COMMIT" --task-file "$TASK_FILE" --source-scope "$RUNNER_TEMP/in/scope.json"', steps()["Run fn (billable, spec-only)"]["run"])
        self.assertIn('python3 -I "$SMOKE_CONTROL/resolve-assignment.py" "$SMOKE_CONTROL" "$ASSIGNMENT"', steps()["Spec-only source scope"]["run"])

    def test_dispatch_inputs_are_validated(self) -> None:
        good = {"CANDIDATE_COMMIT": self.commit, "CANDIDATE_TREE": self.tree, "SMOKE_MODE": "billable", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "0" * 40, "ASSIGNMENT": "smoke"}
        self.assertEqual(self.run_step("Validate the dispatch inputs", **good).returncode, 0)
        self.assertEqual(self.run_step("Validate the dispatch inputs", **{**good, "SMOKE_MODE": "preflight", "GITHUB_REF": "refs/heads/feature"}).returncode, 0)
        marker = pathlib.Path(self.tmp.name) / "injected"
        for bad in ({"CANDIDATE_COMMIT": self.commit[:12]}, {"CANDIDATE_COMMIT": self.commit.upper()}, {"CANDIDATE_TREE": ""},
                    {"CANDIDATE_COMMIT": f"$(touch {marker})"}, {"GITHUB_REF": "refs/heads/feature"},
                    {"ASSIGNMENT": "D"}, {"ASSIGNMENT": ""}, {"ASSIGNMENT": f"A$(touch {marker})"}, {"ASSIGNMENT": "../A"}):
            self.assertNotEqual(self.run_step("Validate the dispatch inputs", **{**good, **bad}).returncode, 0, bad)
        self.assertFalse(marker.exists())
        self.assertEqual(steps()["Re-validate the dispatch inputs"]["run"], steps()["Validate the dispatch inputs"]["run"])

    def test_the_candidate_must_have_the_accepted_commit_and_tree(self) -> None:
        ok = self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        self.assertNotEqual(self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE="f" * 40).returncode, 0)
        self.assertNotEqual(self.run_step("Verify the candidate identity", CANDIDATE_COMMIT="e" * 40, CANDIDATE_TREE=self.tree).returncode, 0)
        self.assertEqual(steps()["Re-verify the candidate identity"]["run"], steps()["Verify the candidate identity"]["run"])


    def test_the_setup_action_comes_from_the_control_checkout(self) -> None:
        # AltCodex audit (PR #135 review 6501791175): `uses: ./.github/actions/setup-node-pnpm` ran the candidate's composite action.
        local = re.findall(r"^\s*(?:- )?uses: (\./\S+)", self.text, re.M)
        self.assertTrue(local, "expected the setup action to be a local action")
        for path in local:
            self.assertTrue(path.startswith("./.smoke-control/"), f"{path} would run candidate-controlled action code")
        sparse = re.findall(r"sparse-checkout: \|\n((?:\s{12}\S.*\n)+)", self.text)
        self.assertEqual(len(sparse), 2)
        # Every path this self-test reads must be in the control checkout, or the preflight self-test fails on a real dispatch (hosted run 51682058225).
        needed = {str(p.relative_to(ROOT)) for p in (WORKFLOW, CHECK_WORKFLOW)} | {".github/smoke", ".github/actions/setup-node-pnpm"}
        for block in sparse:
            listed = {line.strip() for line in block.splitlines() if line.strip()}
            self.assertLessEqual(needed, listed, f"control sparse checkout is missing {needed - listed}")

    def test_identity_is_reverified_after_setup_and_before_any_secret(self) -> None:
        for job, stop, reverify in (("  preflight:", "  smoke:", "Re-verify the candidate identity after setup and build"),
                                     ("  smoke:", "      - name: Run fn (billable, spec-only)", "Re-verify the candidate identity after setup and build (billable)")):
            block = section(self.text, job, stop)
            setup = block.index("uses: ./.smoke-control/.github/actions/setup-node-pnpm")
            again = block.index(f"- name: {reverify}\n")
            self.assertLess(setup, again, f"{job.strip()}: identity must be re-verified after setup")
            for later in ("pnpm build", ):
                self.assertLess(block.index(later), again, f"{job.strip()}: identity must be re-verified after the build")
            if "secrets." in block:
                self.assertLess(again, block.index("secrets."), f"{job.strip()}: identity must be re-verified before any secret is exposed")

    def test_identity_check_refuses_modified_tracked_files(self) -> None:
        (self.repo / "a.txt").write_text("changed by setup\n")
        bad = self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree)
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("tracked files differ", bad.stdout + bad.stderr)
        # Untracked build output and the control checkout do not count as candidate changes.
        (self.repo / "a.txt").write_text("a\n")
        (self.repo / ".smoke-control").mkdir()
        (self.repo / "dist.js").write_text("built\n")
        self.assertEqual(self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree).returncode, 0)

    def test_the_control_checkout_does_not_make_the_candidate_look_dirty(self) -> None:
        # Live run 51699466332 stamped its engine "-dirty" only because the untracked control checkout sat inside the candidate checkout.
        (self.repo / ".smoke-control" / ".github").mkdir(parents=True)
        (self.repo / ".smoke-control" / ".github" / "x").write_text("control\n")
        self.assertEqual(self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree).returncode, 0)
        self.assertEqual(git(self.repo, "status", "--porcelain", "--untracked-files=normal"), "")
        # Running the step again (the billable job repeats it) does not duplicate the exclude.
        self.assertEqual(self.run_step("Verify the candidate identity", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree).returncode, 0)
        exclude = self.repo / git(self.repo, "rev-parse", "--git-path", "info/exclude")
        self.assertEqual(exclude.read_text().splitlines().count("/.smoke-control/"), 1)
        # Genuine untracked candidate files are still visible to provenance and reported after the build.
        (self.repo / "authored.py").write_text("x = 1\n")
        self.assertIn("authored.py", git(self.repo, "status", "--porcelain", "--untracked-files=normal"))
        after = self.run_step("Re-verify the candidate identity after setup and build", CANDIDATE_COMMIT=self.commit, CANDIDATE_TREE=self.tree)
        self.assertEqual(after.returncode, 0)
        self.assertIn("candidate checkout: 1", after.stdout)
        self.assertIn("authored.py", after.stdout)

    def test_the_hosted_layout_check_runs_the_preflight_steps_verbatim(self) -> None:
        check = CHECK_WORKFLOW.read_text()
        preflight = section(self.text, "  preflight:", "  smoke:")
        steps_text = preflight[preflight.index("    steps:\n"):]
        layout = check[check.index("  preflight-layout:\n"):]
        self.assertIn(steps_text.rstrip("\n"), layout, "smoke-workflow-check preflight-layout must run exactly the dispatch preflight steps")
        self.assertNotIn("secrets.", check)
        self.assertNotIn("environment:", check)


class DeliveryCredentialScope(unittest.TestCase):
    """Exercise the real credential preflight with a synthetic curl executable.

    FNXC:SpecOnlySmoke 2026-12-25-22:37:
    Operator directive: retain the exact HTTP 404 denial for every acceptance repository and fail closed on any other response or a transport failure.
    Operator review of the first version: the mock call log persisted between subtests and responses were matched by call order, so a negative case could fail for an incidental reason.
    Each invocation now starts with an empty log, responses are keyed by URL (an unexpected URL is itself a failure), the step runs under the runner's bash flags, and every negative case asserts the exact rejection and where the step stopped.
    """

    TEST_APP = "gchalono/test-app"
    MODEL = "openai/synthetic-coder"
    REVIEWER = "openai/synthetic-reviewer"

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.fake_bin = self.root / "bin"
        self.fake_bin.mkdir()
        self.calls = self.root / "calls"
        self.responses = self.root / "responses.json"
        fake_curl = self.fake_bin / "curl"
        fake_curl.write_text(
            """#!/usr/bin/env python3
import json
import os
import pathlib
import sys

sys.stdin.read()
url = sys.argv[-1]
with pathlib.Path(os.environ["CURL_CALLS"]).open("a") as stream:
    stream.write(url + "\\n")
responses = json.loads(pathlib.Path(os.environ["CURL_RESPONSES"]).read_text())
if url not in responses:
    print("synthetic curl: unexpected URL " + url, file=sys.stderr)
    raise SystemExit(99)
response = responses[url]
if isinstance(response, dict):
    print("synthetic curl transport failure", file=sys.stderr)
    raise SystemExit(response["exit"])
sys.stdout.write(response)
"""
        )
        fake_curl.chmod(0o755)
        self.acceptance = re.search(r"^  ACCEPTANCE_REPOS: (.+)$", ROOT.joinpath(".github/workflows/spec-only-smoke.yml").read_text(), re.M).group(1).split()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    @staticmethod
    def gh(repo: str) -> str:
        return f"https://api.github.com/repos/{repo}"

    @staticmethod
    def oa(model: str) -> str:
        return f"https://api.openai.com/v1/models/{model.removeprefix('openai/')}"

    def expected_urls(self) -> list[str]:
        return [self.oa(self.MODEL), self.oa(self.REVIEWER), self.gh(self.TEST_APP), *(self.gh(r) for r in self.acceptance)]

    def run_preflight(self, overrides: dict | None = None) -> tuple[subprocess.CompletedProcess, list[str]]:
        responses = {self.oa(self.MODEL): "200", self.oa(self.REVIEWER): "200", self.gh(self.TEST_APP): "200", **{self.gh(r): "404" for r in self.acceptance}, **(overrides or {})}
        self.responses.write_text(json.dumps(responses))
        self.calls.write_text("")  # a fresh log for every invocation, subtests included
        env = {
            "PATH": f"{self.fake_bin}:{os.environ.get('PATH', '/usr/bin:/bin')}",
            "HOME": str(self.root),
            "OPENAI_API_KEY": FAKE_OPENAI,
            "GH_TOKEN": FAKE_DELIVERY,
            "MODEL": self.MODEL,
            "REVIEWER_MODEL": self.REVIEWER,
            "TEST_APP": self.TEST_APP,
            "ACCEPTANCE_REPOS": " ".join(self.acceptance),
            "CURL_CALLS": str(self.calls),
            "CURL_RESPONSES": str(self.responses),
        }
        # The runner's default shell for run steps: bash --noprofile --norc -eo pipefail.
        result = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", steps()["Verify credentials without exposing them"]["run"]],
                                cwd=ROOT, env=env, capture_output=True, text=True)
        return result, self.calls.read_text().splitlines()

    def assertRejected(self, result: subprocess.CompletedProcess, calls: list[str], message: str, stopped_at: str) -> None:
        out = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, out)
        self.assertIn(message, out)
        self.assertNotIn("credentials ok", out)
        self.assertNotIn("unexpected URL", out)
        self.assertNotIn(FAKE_OPENAI, out)
        self.assertNotIn(FAKE_DELIVERY, out)
        expected = self.expected_urls()
        self.assertEqual(calls, expected[: expected.index(stopped_at) + 1], "the step must stop at the rejected request and make no later one")

    def test_the_acceptance_repository_list_is_complete(self) -> None:
        self.assertTrue({"gchalono/DealSpec", "gchalono/dealspec-pilot", "gchalono/Fusion-acceptance"} <= set(self.acceptance), self.acceptance)

    def test_permitted_test_app_access_and_denied_acceptance_access_pass(self) -> None:
        result, calls = self.run_preflight()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("credentials ok", result.stdout)
        self.assertEqual(calls, self.expected_urls())
        self.assertNotIn(FAKE_OPENAI, result.stdout + result.stderr)
        self.assertNotIn(FAKE_DELIVERY, result.stdout + result.stderr)

    def test_any_response_but_404_from_any_acceptance_repository_fails_closed(self) -> None:
        for repo in self.acceptance:
            for response in ("200", "301", "403", "401", "429", "500", "000", "404unexpected", ""):
                with self.subTest(repo=repo, response=response):
                    result, calls = self.run_preflight({self.gh(repo): response})
                    self.assertRejected(result, calls, f"did not receive the expected HTTP 404 denial for {repo} (got {response})", self.gh(repo))

    def test_a_transport_failure_on_any_acceptance_repository_fails_closed(self) -> None:
        for repo in self.acceptance:
            with self.subTest(repo=repo):
                result, calls = self.run_preflight({self.gh(repo): {"exit": 7}})
                self.assertRejected(result, calls, "synthetic curl transport failure", self.gh(repo))
                self.assertEqual(result.returncode, 7, "set -e must stop the step at the failed request itself")
                self.assertNotIn("did not receive", result.stdout + result.stderr)

    def test_the_permitted_repository_must_return_exactly_200(self) -> None:
        for response in ("404", "403", "301", "000", {"exit": 7}):
            with self.subTest(response=response):
                result, calls = self.run_preflight({self.gh(self.TEST_APP): response})
                self.assertRejected(result, calls, f"delivery token cannot read {self.TEST_APP}", self.gh(self.TEST_APP))

    def test_both_models_must_be_visible_before_any_github_request(self) -> None:
        for model in (self.MODEL, self.REVIEWER):
            with self.subTest(model=model):
                result, calls = self.run_preflight({self.oa(model): "404"})
                self.assertRejected(result, calls, f"OpenAI model metadata request for {model} returned HTTP 404", self.oa(model))


RESOLVER = ROOT / ".github/smoke/resolve-assignment.py"
BASE_A = "1" * 40


class Assignments(unittest.TestCase):
    """resolve-assignment.py, run against the real control directory and against temporary copies with registered assignments."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.ctl = self.root / "control"
        import shutil
        shutil.copytree(ROOT / ".github/smoke", self.ctl)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def resolve(self, assignment: str, ctl: pathlib.Path | None = None) -> tuple[subprocess.CompletedProcess, pathlib.Path]:
        out = self.root / f"in-{assignment}"
        r = subprocess.run([sys.executable, "-I", str(RESOLVER), str(ctl or self.ctl), assignment, "a" * 40, str(out)], capture_output=True, text=True)
        return r, out

    def register(self, ident: str, task: str = "Fix the parser.", scope: dict | None = None, target: dict | None = None) -> None:
        import json
        d = self.ctl / "assignments" / ident
        d.mkdir(parents=True, exist_ok=True)
        (d / "task.md").write_text(task + "\n")
        base = (target or {}).get("base_commit", BASE_A)
        (d / "scope.json").write_text(json.dumps(scope if scope is not None else {"task": task, "baseCommit": base, "baseFiles": ["lib/p.py"], "changes": {"lib/p.py": "M"}}))
        (d / "target.json").write_text(json.dumps(target or {"base_branch": "artifex/B-base", "base_commit": BASE_A}))

    def test_smoke_resolves_to_the_original_task_scope_and_base(self) -> None:
        import json
        r, out = self.resolve("smoke")
        self.assertEqual(r.returncode, 0, r.stderr)
        env = dict(line.split("=", 1) for line in r.stdout.splitlines())
        self.assertEqual((env["BASE_BRANCH"], env["BASE_COMMIT"]), ("main", "a" * 40))
        self.assertEqual(pathlib.Path(env["TASK_FILE"]).read_text(), (ROOT / ".github/smoke/task.md").read_text())
        expected = self.root / "expected.json"
        subprocess.run([sys.executable, "-I", str(ROOT / ".github/smoke/make-scope.py"), str(ROOT / ".github/smoke/task.md"), "a" * 40, str(expected)], check=True, capture_output=True)
        self.assertEqual(json.loads((out / "scope.json").read_text()), json.loads(expected.read_text()))

    def test_a_registered_assignment_resolves_from_the_control_directory(self) -> None:
        import json
        self.register("B")
        r, out = self.resolve("B")
        self.assertEqual(r.returncode, 0, r.stderr)
        env = dict(line.split("=", 1) for line in r.stdout.splitlines())
        self.assertEqual((env["BASE_BRANCH"], env["BASE_COMMIT"]), ("artifex/B-base", BASE_A))
        self.assertEqual(json.loads((out / "scope.json").read_text())["changes"], {"lib/p.py": "M"})
        self.assertEqual(pathlib.Path(env["TASK_FILE"]).read_text(), "Fix the parser.\n")

    def test_unregistered_unknown_or_inconsistent_assignments_are_refused(self) -> None:
        for ident in ("A", "C", "D", "../smoke", ""):
            self.assertNotEqual(self.resolve(ident)[0].returncode, 0, ident)
        good = {"task": "Fix the parser.", "baseCommit": BASE_A, "baseFiles": [], "changes": {"x.py": "A"}}
        for bad_scope in ({**good, "checks": []}, {**good, "task": "Fix the parser"}, {**good, "baseCommit": "2" * 40}, {**good, "changes": {}}, {k: v for k, v in good.items() if k != "baseFiles"}):
            self.register("B", scope=bad_scope)
            r, _ = self.resolve("B")
            self.assertNotEqual(r.returncode, 0, bad_scope)
            self.assertIn("Assignment refused", r.stderr)
        for bad_target in ({"base_branch": "main; rm -rf /", "base_commit": BASE_A}, {"base_branch": "a/../b", "base_commit": BASE_A}, {"base_branch": "main", "base_commit": "abc"}):
            self.register("B", scope=good, target=bad_target)
            self.assertNotEqual(self.resolve("B")[0].returncode, 0, bad_target)

    def test_the_repository_registers_only_well_formed_assignments(self) -> None:
        registered = ROOT / ".github/smoke/assignments"
        for ident in ("A", "B", "C"):
            if (registered / ident).exists():
                r, _ = self.resolve(ident, ROOT / ".github/smoke")
                self.assertEqual(r.returncode, 0, f"assignment {ident}: {r.stderr}")


EVIDENCE_STEP = "Smoke evidence (printed into the log)"
APPROVAL = {"round": 1, "diffSha256": "fp2:sha256:" + "0" * 64}
PR = "https://github.com/example/test-app/pull/7"


def status(outcome: str, review: str, delivery: str, outstanding: list[str] | None = None, execution: str = "completed", verification: str = "passed") -> dict:
    return {"execution": execution, "verification": verification, "review": review, "delivery": delivery, "outcome": outcome, "outstanding": outstanding or []}


class DeliveryOutcome(unittest.TestCase):
    """The job's last check, executed through the workflow's own evidence step (no paid inference, no credentials)."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        (self.root / "ev").mkdir()
        self.run_dir = self.root / "run"
        self.run_dir.mkdir()
        self.summary = self.root / "summary.md"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_state(self, state: dict) -> subprocess.CompletedProcess:
        import json
        (self.run_dir / "state.json").write_text(json.dumps(state))
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": self.tmp.name, "RUNNER_TEMP": str(self.root), "RUN_DIR": str(self.run_dir),
               "SMOKE_CONTROL": str(ROOT / ".github/smoke"), "GITHUB_STEP_SUMMARY": str(self.summary)}
        return subprocess.run(["bash", "-c", steps()[EVIDENCE_STEP]["run"]], cwd=self.root, env=env, capture_output=True, text=True)

    def summary_text(self) -> str:
        return self.summary.read_text() if self.summary.exists() else ""

    def test_the_evidence_step_ends_with_the_control_owned_outcome_check(self) -> None:
        body = steps()[EVIDENCE_STEP]["run"].rstrip("\n").splitlines()
        self.assertEqual(body[-1].strip(), 'python3 -I "$SMOKE_CONTROL/delivery-outcome.py" "$s"')
        self.assertNotIn('st.get("outcome")=="success" else 1', WORKFLOW.read_text(), "the legacy rule lives only in delivery-outcome.py")

    def test_verified_delivery_passes(self) -> None:
        r = self.run_state({"outcome": "success", "approval": APPROVAL, "deliveredAs": "verified", "pushed": True, "prUrl": PR,
                            "status": status("verified_delivery", "approved", "verified")})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("Verified delivery", r.stdout)
        self.assertNotIn("::warning", r.stdout)
        self.assertIn("VERIFIED delivery", self.summary_text())

    def test_unverified_draft_delivery_passes_with_a_warning_and_its_outstanding_items_never_as_approved(self) -> None:
        items = ["criterion 4 not met: header-only text output", "finding R1-F1 open (controller-confirmed)"]
        r = self.run_state({"outcome": "review_escalated", "deliveredAs": "unverified", "pushed": True, "prUrl": PR,
                            "status": status("unverified_delivery", "incomplete", "unverified_draft_pr", items)})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("::warning title=Unverified draft delivery::", r.stdout)
        self.assertIn("NOT approved and NOT verified", r.stdout)
        text = self.summary_text()
        self.assertIn("UNVERIFIED draft delivery (not approved)", text)
        for item in items:
            self.assertIn(f"- {item}", text)
        self.assertNotIn("VERIFIED delivery", text.replace("UNVERIFIED", ""))

    def test_execution_failure_and_nothing_delivered_fail(self) -> None:
        for outcome, delivery in (("execution_failure", "refused"), ("not_delivered", "withheld")):
            with self.subTest(outcome=outcome):
                r = self.run_state({"outcome": "failed", "status": status(outcome, "not_reached", delivery, ["publication did not complete"], execution="failed")})
                self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
                self.assertIn("::error title=Not delivered::", r.stdout)
                self.assertNotIn("::warning", r.stdout)

    def test_a_legacy_state_without_status_keeps_the_former_rule(self) -> None:
        self.assertEqual(self.run_state({"outcome": "success", "approval": APPROVAL}).returncode, 0)
        for outcome in ("review_escalated", "unapproved", "stalled", "failed", None):
            with self.subTest(outcome=outcome):
                # An unverified push by a pre-contract engine stays a failure: no status, no new rule.
                r = self.run_state({"outcome": outcome, "deliveredAs": "unverified", "pushed": True, "prUrl": PR})
                self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertEqual(self.summary_text(), "", "a legacy state writes no contract summary")

    def test_a_status_claiming_more_than_the_delivery_record_fails(self) -> None:
        cases = {
            "verified without approval": {"outcome": "success", "deliveredAs": "verified", "prUrl": PR, "status": status("verified_delivery", "approved", "verified")},
            "verified with a failed run outcome": {"outcome": "unapproved", "approval": APPROVAL, "deliveredAs": "verified", "prUrl": PR, "status": status("verified_delivery", "approved", "verified")},
            "verified without a pull request": {"outcome": "success", "approval": APPROVAL, "deliveredAs": "verified", "pushed": True, "status": status("verified_delivery", "approved", "verified")},
            "unverified but approved": {"outcome": "stalled", "approval": APPROVAL, "deliveredAs": "unverified", "prUrl": PR, "status": status("unverified_delivery", "incomplete", "unverified_draft_pr")},
            "unverified with review approved": {"outcome": "stalled", "deliveredAs": "unverified", "prUrl": PR, "status": status("unverified_delivery", "approved", "unverified_draft_pr")},
            "unverified branch without a draft pull request": {"outcome": "stalled", "deliveredAs": "unverified", "pushed": True, "status": status("unverified_delivery", "incomplete", "unverified_branch")},
            "unverified with success outcome": {"outcome": "success", "deliveredAs": "unverified", "prUrl": PR, "status": status("unverified_delivery", "changes_requested", "unverified_draft_pr")},
            "malformed status": {"outcome": "success", "status": "verified_delivery"},
            "unknown outcome": {"outcome": "success", "approval": APPROVAL, "status": status("delivered", "approved", "verified")},
        }
        for name, state in cases.items():
            with self.subTest(case=name):
                r = self.run_state(state)
                self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
                self.assertIn("::error", r.stdout)

    def test_verified_needs_verification_passed_and_review_approved(self) -> None:
        # Artifex claims review: the engine labels an approved run verified even when no verification ran or review was skipped.
        base = {"outcome": "success", "approval": APPROVAL, "deliveredAs": "verified", "pushed": True, "prUrl": PR}
        for st in (status("verified_delivery", "approved", "verified", verification="not_run"), status("verified_delivery", "skipped", "verified")):
            r = self.run_state({**base, "status": st})
            self.assertNotEqual(r.returncode, 0, st)
            self.assertIn("Inconsistent delivery record", r.stdout + r.stderr)

    def test_a_missing_state_fails(self) -> None:
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": self.tmp.name, "RUNNER_TEMP": str(self.root), "RUN_DIR": str(self.root / "absent"),
               "SMOKE_CONTROL": str(ROOT / ".github/smoke")}
        r = subprocess.run(["bash", "-c", steps()[EVIDENCE_STEP]["run"]], cwd=self.root, env=env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 1)


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False, verbosity=2).result.wasSuccessful() else 1)
