"""
FNXC:M1Qualification 2026-12-23-05:54:
Regression tests for qualified-artifact reuse (qualification.py and its wiring).
Reuse must be impossible unless the named run is this repository's M1-B workflow on the dedicated branch with a successful build job, successful planning-regression gate steps and unexpired artifacts for the same candidate,
and unless every input bound in qualification.json (candidate, build recipe, toolchain, runner OS, tarball bytes) is unchanged. Per-run checks and behavioral acceptance must run identically on both paths.
Run shapes mirror the Actions API responses of run 51252782021 (qualified b85892ea) and 51244619251 (refused: 3 new failing identities).
Credential-free and network-free; run with: python3 -I -m unittest discover -s .github/m1b/ledgerline/tests -v
"""
import copy, importlib.util, json, os, pathlib, subprocess, sys, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
LEDGERLINE = HERE.parent
WORKFLOW = LEDGERLINE.parents[2] / ".github/workflows/m1b-live-run.yml"
spec = importlib.util.spec_from_file_location("qualification", LEDGERLINE / "qualification.py")
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)

REPO = "gchalono/Fusion"
SHA = "b85892eaf5d29c995ee3150a7810e667b96f117a"
TREE = "abc0d1408cc35ecf581f196465ef8e6fd9faec6d"
RUN_ID = "51294393434"


def qualified_run():
    run = {"id": int(RUN_ID), "path": ".github/workflows/m1b-live-run.yml", "head_branch": "ci/m1b-live-run", "event": "pull_request", "status": "completed",
           "conclusion": "failure", "repository": {"full_name": REPO}, "head_repository": {"full_name": REPO}}
    jobs = [{"name": "Preflight (dispatch file, pins, rerun guard)", "conclusion": "success", "steps": []},
            {"name": "Build and pack candidate (no secrets)", "conclusion": "success", "steps": []},
            # The planning job's own conclusion is red whenever base has failures; only its gate steps qualify.
            {"name": "Planning traceability regression vs base (no secrets)", "conclusion": "failure", "steps": [
                {"name": "Traceability e2e scenarios (trace-plan-corrects, trace-over-capacity) and quality gates", "conclusion": "success"},
                {"name": "Candidate autonomous-run suite (default + slow)", "conclusion": "failure"},
                {"name": "Base autonomous-run suite (37419259, same runner)", "conclusion": "failure"},
                {"name": "Failing test identities, candidate vs base", "conclusion": "success"}]}]
    artifacts = [{"name": f"m1-candidate-tgz-{SHA}-{RUN_ID}", "expired": False}, {"name": f"m1-planning-regression-{SHA}-{RUN_ID}", "expired": False},
                 {"name": f"m1-preflight-evidence-{SHA}-{RUN_ID}", "expired": False}]
    return run, jobs, artifacts


class Recipe(unittest.TestCase):
    def setUp(self):
        self.wf = WORKFLOW.read_text(encoding="utf-8")

    def test_recipe_is_stable(self):
        self.assertRegex(q.recipe(self.wf), r"^[0-9a-f]{64}$")
        self.assertEqual(q.recipe(self.wf), q.recipe(self.wf))

    def test_recipe_changes_with_the_pack_step_or_the_build_env(self):
        self.assertNotEqual(q.recipe(self.wf), q.recipe(self.wf.replace("pnpm --filter @runfusion/fusion pack", "pnpm --filter @runfusion/fusion pack --silent", 1)))
        self.assertNotEqual(q.recipe(self.wf), q.recipe(self.wf.replace('FUSION_CLI_FULL_PACKAGE: "1"', 'FUSION_CLI_FULL_PACKAGE: "0"', 1)))

    def test_recipe_ignores_checks_that_do_not_shape_the_bytes(self):
        self.assertEqual(q.recipe(self.wf), q.recipe(self.wf.replace("canary: worker sandbox environment", "canary: worker sandbox env", 1)))
        self.assertEqual(q.recipe(self.wf), q.recipe(self.wf.replace("MAX_COST_USD: \"40\"", "MAX_COST_USD: \"3\"", 1)))


class VerifyRun(unittest.TestCase):
    def check(self, mutate=None, sha=SHA):
        run, jobs, artifacts = copy.deepcopy(qualified_run())
        if mutate: mutate(run, jobs, artifacts)
        return q.verify_run(run, jobs, artifacts, REPO, sha, RUN_ID)

    def test_a_run_whose_gates_passed_qualifies(self):
        self.assertEqual(self.check(), [])

    def test_refusals(self):
        def gate(name, conclusion):
            def m(run, jobs, artifacts):
                for s in jobs[2]["steps"]:
                    if s["name"].startswith(name): s["conclusion"] = conclusion
            return m
        cases = {
            "other workflow": lambda r, j, a: r.update(path=".github/workflows/ci.yml"),
            "other branch": lambda r, j, a: r.update(head_branch="main"),
            "fork head": lambda r, j, a: r.update(head_repository={"full_name": "evil/Fusion"}),
            "push event": lambda r, j, a: r.update(event="push"),
            "still running": lambda r, j, a: r.update(status="in_progress"),
            "build failed": lambda r, j, a: j[1].update(conclusion="failure"),
            "build missing": lambda r, j, a: j.pop(1),
            "new failing identities (run 51244619251)": gate("Failing test identities", "failure"),
            "trace e2e failed": gate("Traceability e2e", "failure"),
            "planning job skipped": lambda r, j, a: j[2].update(steps=[]),
            "tarball expired": lambda r, j, a: a[0].update(expired=True),
            "tarball missing": lambda r, j, a: a.pop(0),
            "regression evidence missing": lambda r, j, a: a.pop(1),
            "id mismatch": lambda r, j, a: r.update(id=1),
        }
        for label, mutate in cases.items():
            with self.subTest(label):
                self.assertNotEqual(self.check(mutate), [])

    def test_parallel_suite_jobs_with_an_identity_gate_job_qualify(self):
        prefix = "Planning traceability regression vs base (no secrets): "
        def split(run, jobs, artifacts):
            jobs[2:] = [
                {"name": prefix + "candidate suite", "conclusion": "success", "steps": [
                    {"name": "Traceability e2e scenarios (trace-plan-corrects, trace-over-capacity) and quality gates", "conclusion": "success"},
                    {"name": "Autonomous-run suite (default + slow)", "conclusion": "failure"}]},
                {"name": prefix + "base suite", "conclusion": "success", "steps": [
                    {"name": "Traceability e2e scenarios (trace-plan-corrects, trace-over-capacity) and quality gates", "conclusion": "skipped"},
                    {"name": "Autonomous-run suite (default + slow)", "conclusion": "failure"}]},
                {"name": prefix + "identity gate", "conclusion": "success", "steps": [{"name": "Failing test identities, candidate vs base", "conclusion": "success"}]}]
        self.assertEqual(self.check(split), [])
        def gate_failed(run, jobs, artifacts):
            split(run, jobs, artifacts); jobs[-1]["steps"][0]["conclusion"] = "failure"
        self.assertNotEqual(self.check(gate_failed), [])
        def trace_ran_twice(run, jobs, artifacts):
            split(run, jobs, artifacts); jobs[3]["steps"][0]["conclusion"] = "success"
        self.assertNotEqual(self.check(trace_ran_twice), [])

    def test_another_candidate_is_refused(self):
        self.assertTrue(any("missing" in p for p in self.check(sha="1c7cd1f63e4eb975d6bb9ac057772e98b8b554f9")))


class Binding(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tgz = pathlib.Path(self.tmp.name) / "candidate.tgz"
        self.tgz.write_bytes(b"tarball bytes")
        self.env = {"ImageOS": "ubuntu24", "ImageVersion": "20261214.1"}
        self.args = dict(sha=SHA, tree=TREE, tgz=str(self.tgz), recipe_sha="r" * 64, node="v24.11.0", pnpm="10.33.0")

    def tearDown(self):
        self.tmp.cleanup()

    def qualification(self):
        with mock_env(self.env):
            return q.record(self.args["sha"], self.args["tree"], self.args["tgz"], self.args["recipe_sha"], self.args["node"], self.args["pnpm"], RUN_ID)

    def verify(self, record, env=None, **changes):
        a = {**self.args, **changes}
        with mock_env(env or self.env):
            return q.verify_binding(record, a["sha"], a["tree"], a["tgz"], a["recipe_sha"], a["node"], a["pnpm"])

    def test_unchanged_inputs_bind(self):
        record = self.qualification()
        self.assertEqual(record["qualifiedByRunId"], RUN_ID)
        self.assertEqual(self.verify(record), [])

    def test_a_newer_runner_image_version_still_binds(self):
        self.assertEqual(self.verify(self.qualification(), env={"ImageOS": "ubuntu24", "ImageVersion": "20261221.2"}), [])

    def test_image_version_drift_is_reported_as_a_warning_and_in_the_step_summary(self):
        out = pathlib.Path(self.tmp.name) / "qualification.json"
        summary = pathlib.Path(self.tmp.name) / "summary.md"
        base = [sys.executable, "-I", str(LEDGERLINE / "qualification.py")]
        common = ["--sha", SHA, "--tree", TREE, "--tgz", str(self.tgz), "--recipe", "r" * 64, "--node", "v24.11.0", "--pnpm", "10.33.0"]
        subprocess.run(base + ["record", str(out)] + common + ["--run-id", RUN_ID], env={**os.environ, **self.env}, check=True, capture_output=True)
        same = subprocess.run(base + ["verify-binding", str(out)] + common, env={**os.environ, **self.env, "GITHUB_STEP_SUMMARY": str(summary)}, capture_output=True, text=True)
        self.assertEqual(same.returncode, 0)
        self.assertNotIn("::warning::", same.stdout)
        self.assertFalse(summary.exists())
        drifted = subprocess.run(base + ["verify-binding", str(out)] + common, env={**os.environ, "ImageOS": "ubuntu24", "ImageVersion": "20261221.2", "GITHUB_STEP_SUMMARY": str(summary)}, capture_output=True, text=True)
        self.assertEqual(drifted.returncode, 0)
        self.assertIn("::warning::runner ImageVersion differs: qualified '20261214.1' (ubuntu24), current '20261221.2'", drifted.stdout)
        self.assertIn("20261221.2", summary.read_text())
        other_os = subprocess.run(base + ["verify-binding", str(out)] + common, env={**os.environ, "ImageOS": "ubuntu26", "ImageVersion": "20261221.2"}, capture_output=True, text=True)
        self.assertEqual(other_os.returncode, 1)
        self.assertIn("imageOS", other_os.stdout)

    def test_any_bound_input_change_refuses(self):
        record = self.qualification()
        for label, changes in {"candidate": {"sha": "0" * 40}, "tree": {"tree": "0" * 40}, "recipe": {"recipe_sha": "s" * 64},
                               "node": {"node": "v22.24.0"}, "pnpm": {"pnpm": "10.34.0"}}.items():
            with self.subTest(label):
                self.assertNotEqual(self.verify(record, **changes), [])
        with self.subTest("runner OS"):
            self.assertNotEqual(self.verify(record, env={"ImageOS": "ubuntu26", "ImageVersion": "x"}), [])

    def test_altered_tarball_bytes_refuse(self):
        record = self.qualification()
        self.tgz.write_bytes(b"other bytes")
        self.assertTrue(any("tarballSha256" in p for p in self.verify(record)))

    def test_cli_exit_codes(self):
        out = pathlib.Path(self.tmp.name) / "qualification.json"
        base = [sys.executable, "-I", str(LEDGERLINE / "qualification.py")]
        common = ["--sha", SHA, "--tree", TREE, "--tgz", str(self.tgz), "--recipe", "r" * 64, "--node", "v24.11.0", "--pnpm", "10.33.0"]
        env = {**os.environ, **self.env}
        self.assertEqual(subprocess.run(base + ["record", str(out)] + common + ["--run-id", RUN_ID], env=env, capture_output=True).returncode, 0)
        self.assertEqual(subprocess.run(base + ["verify-binding", str(out)] + common, env=env, capture_output=True).returncode, 0)
        bad = subprocess.run(base + ["verify-binding", str(out)] + common[:-1] + ["10.34.0"], env=env, capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        self.assertIn("drop qualified_run_id", bad.stdout)


class mock_env:
    def __init__(self, values): self.values = values
    def __enter__(self):
        self.saved = {k: os.environ.get(k) for k in self.values}
        os.environ.update(self.values)
    def __exit__(self, *exc):
        for k, v in self.saved.items():
            if v is None: os.environ.pop(k, None)
            else: os.environ[k] = v


class Wiring(unittest.TestCase):
    """Code-construct guards: reuse changes only how the tarball is obtained; every per-run gate and behavioral acceptance is identical on both paths."""

    def setUp(self):
        self.wf = WORKFLOW.read_text(encoding="utf-8")

    def job(self, name, nxt):
        return self.wf[self.wf.index(f"\n  {name}:"):self.wf.index(f"\n  {nxt}:")]

    def step(self, job, name):
        start = job.index(f"- name: {name}")
        end = job.find("\n      - ", start + 1)
        return job[start:end if end > 0 else len(job)]

    def test_dispatch_accepts_only_an_earlier_numeric_run(self):
        pre = self.job("preflight", "build")
        self.assertIn('"qualified_run_id"', pre)
        self.assertIn('qualified_run_id must be digits', pre)
        self.assertIn('qualified_run_id must name an earlier run', pre)
        self.assertIn("qualification.py verify-run", self.step(pre, "Verify qualified run"))

    def test_build_job_rebuilds_or_verifies_never_neither(self):
        build = self.job("build", "planning-regression")
        self.assertIn("qualified_run_id == ''", self.step(build, "Build, pack, check clean build stamp"))
        self.assertIn("qualified_run_id == ''", self.step(build, "Record qualification inputs"))
        verify = self.step(build, "Verify the qualified tarball binding")
        self.assertIn("qualified_run_id != ''", verify)
        self.assertIn("qualification.py verify-binding", verify)
        self.assertIn("steps.pack.outputs.tgz_sha256 || steps.reuse.outputs.tgz_sha256", build)

    def test_per_run_checks_do_not_depend_on_the_path(self):
        build = self.job("build", "planning-regression")
        for name in ("commandSandbox() fail-closed check and credential canary", "Credential-free controller check", "Exact live command, credential-free",
                     "Dispatch boundary at the live ceiling", "Realistic verdict classification", "Operator behavioral probes in the real sandbox", "Behavioral acceptance gate controls"):
            with self.subTest(name):
                self.assertNotIn("qualified_run_id", self.step(build, name))

    def test_execution_acceptance_and_verdict_jobs_are_path_independent(self):
        run = self.job("m1-run", "m1-acceptance")
        # m1-run's job-level condition names the path (it gates on qualification); none of its steps do.
        self.assertNotIn("qualified_run_id", run[run.index("    steps:"):])
        self.assertNotIn("qualified_run_id", self.job("m1-acceptance", "m1-verdict"))
        self.assertNotIn("qualified_run_id", self.wf[self.wf.index("\n  m1-verdict:"):])
        self.assertIn("sha256sum -c -", self.step(run, "Install the exact candidate tarball"))
        self.assertIn("engine build stamp does not attest the clean candidate commit", run)

    def test_paid_run_starts_only_after_qualification_passes_on_either_path(self):
        run = self.job("m1-run", "m1-acceptance")
        header = run[:run.index("    steps:")]
        self.assertIn("needs: [preflight, build, planning-regression, planning-gate]", header)
        cond = " ".join(header[header.index("    if: >-"):header.index("environment: m1-live")].split())
        self.assertIn("!cancelled()", cond)
        self.assertIn("needs.preflight.result == 'success' && needs.build.result == 'success'", cond)
        # Fresh build: only a successful identity gate admits the run, so a skipped, failed or cancelled gate blocks.
        # Both legs must be green too: a failed traceability e2e step fails the candidate leg but not the identity gate.
        self.assertIn("(needs.preflight.outputs.qualified_run_id == '' && needs.planning-regression.result == 'success' && needs.planning-gate.result == 'success')", cond)
        self.assertNotIn("continue-on-error", self.step(self.job("planning-regression", "planning-gate"), "Traceability e2e scenarios"))
        self.assertIn("(needs.preflight.outputs.qualified_run_id != '' && needs.build.result == 'success')", cond)
        self.assertNotIn("planning-gate.result != 'failure'", cond)
        self.assertNotIn("always()", cond)
        # build-only never reaches the protected environment.
        self.assertIn("(needs.preflight.outputs.mode == 'validate' || needs.preflight.outputs.mode == 'live')", cond)

    def test_run_digest_is_scanned_before_it_is_shown(self):
        run = self.job("m1-run", "m1-acceptance")
        write = run.index("- name: Run digest (written into the evidence before the scan)")
        scan = run.index("- name: Refuse to publish evidence containing a credential")
        show = run.index("- name: Run digest (job log and step summary)")
        self.assertLess(write, scan)
        self.assertLess(scan, show)
        written = self.step(run, "Run digest (written into the evidence before the scan)")
        self.assertIn('> "$EV/run-digest.md"', written)
        self.assertNotIn("GITHUB_STEP_SUMMARY", written)
        self.assertNotIn("secrets.", written)
        shown = self.step(run, "Run digest (job log and step summary)")
        self.assertNotIn("run-digest.py", shown)
        self.assertIn('$EV/WITHHELD', shown)

    def test_only_planning_regression_is_skipped_on_reuse(self):
        self.assertIn("if: ${{ needs.preflight.outputs.qualified_run_id == '' }}", self.job("planning-regression", "planning-gate")[:600])
        self.assertIn("needs.preflight.outputs.qualified_run_id == ''", self.job("planning-gate", "m1-run")[:400])

    def test_identity_gate_refuses_mixed_runner_images_and_keeps_the_qualified_step_name(self):
        gate = self.job("planning-gate", "m1-run")
        step = self.step(gate, "Failing test identities, candidate vs base")
        self.assertIn("ran on different runner images", step)
        self.assertIn("failing-identities.py", step)
        self.assertIn("exit $rc", step)
        self.assertIn("continue-on-error: true", self.step(self.job("planning-regression", "planning-gate"), "Autonomous-run suite (default + slow)"))


if __name__ == "__main__":
    unittest.main()
