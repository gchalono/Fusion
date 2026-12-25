"""Credential containment of the spec-only smoke job log, tested with synthetic credentials only.

FNXC:SpecOnlySmoke 2026-12-24-22:03:
Operator directive (release convergence): the credential scan must cover everything the smoke job prints into its log, including the candidate patch, before any credential-bearing live run.
These tests execute the workflow's own step scripts (extracted from spec-only-smoke.yml, not copies) against a fake run whose candidate commit, stderr and evidence contain synthetic secrets, and assert on the combined output the job log would show.
No real credential is used anywhere: the values below are random-looking strings with the provider prefixes.

FNXC:SpecOnlySmoke 2026-12-24-22:11:
Operator directive (manual dispatch): the workflow starts only from a manual dispatch, runs a free preflight by default, and runs the billable job only in billable mode, from main, after preflight, behind m1-live approval, on a candidate whose commit and tree match the accepted identity.
DispatchGuards below executes the input-validation and identity scripts and checks the trigger and job gating, so a workflow edit that reopens an automatic or unguarded billable path fails here.

Run: python3 -I .github/smoke/test_smoke_evidence.py
"""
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
        self.assertNotRegex(inputs.lower(), r"cost|budget|model|price|token|duration")
        self.assertIn('  MAX_COST_USD: "8"', self.text)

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
        self.assertIn('--task-file "$SMOKE_CONTROL/task.md"', steps()["Run fn (billable, spec-only)"]["run"])

    def test_dispatch_inputs_are_validated(self) -> None:
        good = {"CANDIDATE_COMMIT": self.commit, "CANDIDATE_TREE": self.tree, "SMOKE_MODE": "billable", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": "0" * 40}
        self.assertEqual(self.run_step("Validate the dispatch inputs", **good).returncode, 0)
        self.assertEqual(self.run_step("Validate the dispatch inputs", **{**good, "SMOKE_MODE": "preflight", "GITHUB_REF": "refs/heads/feature"}).returncode, 0)
        marker = pathlib.Path(self.tmp.name) / "injected"
        for bad in ({"CANDIDATE_COMMIT": self.commit[:12]}, {"CANDIDATE_COMMIT": self.commit.upper()}, {"CANDIDATE_TREE": ""},
                    {"CANDIDATE_COMMIT": f"$(touch {marker})"}, {"GITHUB_REF": "refs/heads/feature"}):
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


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False, verbosity=2).result.wasSuccessful() else 1)
