"""Credential containment of the spec-only smoke job log, tested with synthetic credentials only.

FNXC:SpecOnlySmoke 2026-12-24-22:03:
Operator directive (release convergence): the credential scan must cover everything the smoke job prints into its log, including the candidate patch, before any credential-bearing live run.
These tests execute the workflow's own step scripts (extracted from spec-only-smoke.yml, not copies) against a fake run whose candidate commit, stderr and evidence contain synthetic secrets, and assert on the combined output the job log would show.
No real credential is used anywhere: the values below are random-looking strings with the provider prefixes.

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
# Synthetic only. The "configured" values stand in for OPENAI_API_KEY and TEST_APP_DELIVERY_TOKEN; SHAPED is a credential-shaped string that is not a configured secret.
FAKE_OPENAI = "sk-proj-SYNTHETICopenai000000000000000000"
FAKE_DELIVERY = "github_pat_SYNTHETICdelivery0000000000000000"
SHAPED = "ghp_SYNTHETICshapedtoken00000000000000000"
SECRETS = (FAKE_OPENAI, FAKE_DELIVERY, SHAPED)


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
               "GITHUB_ENV": str(self.runner_temp / "env"), "OPENAI_API_KEY": FAKE_OPENAI, "GH_TOKEN": FAKE_DELIVERY}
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
                    script = script.replace("python3 -I .github/smoke/scan-evidence.py", scanner)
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
        crash = "python3 -I .github/smoke/scan-evidence.py"
        self.assertIn(crash, steps()["Refuse to publish evidence containing a credential"]["run"])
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

    # FNXC:SpecOnlySmoke 2026-12-25-21:12: a reviewer on another model writes ev/exchanges.<model>.json; it is restricted exactly like exchanges.json (withheld on any hit, never redacted in place) and uploaded only by the restricted recordings upload.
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


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False, verbosity=2).result.wasSuccessful() else 1)
