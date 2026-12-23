"""
FNXC:M1Qualification 2026-12-23-05:54:
Operator directive (qualification and execution efficiency): separate engine qualification from routine task execution, and let a dispatch reuse a previously qualified, immutable candidate tarball instead of rebuilding it and rerunning the regression suites for an identical candidate.
Reuse is opt-in (dispatch.json qualified_run_id) and fails closed: any mismatch refuses the dispatch, and the operator drops qualified_run_id to rebuild normally.
Qualification is bound to every input that determines the tarball bytes:
- candidate commit and tree (they cover the lockfile, the build scripts and the pinned setup action);
- the build recipe: the build job's env block plus its pack step, hashed from the workflow file (recipe);
- the toolchain that ran the pack step: node and pnpm versions, and the runner OS (ImageOS);
- the tarball's own sha256.
The runner image version is recorded for audit but not bound: runtime conditions are re-proven on every dispatch by the per-run checks (sandbox canary, zero-spend, exact command, dispatch boundary, probes, acceptance controls, credentials), and m1-run re-checks the installed bytes' build stamp.
FNXC:M1Qualification 2026-12-23-06:17:
Integration owner's condition for #116: a different runner ImageVersion is accepted only when ImageOS, node, pnpm and the tarball sha256 all match, and the drift is reported as a ::warning:: and in the step summary; a different ImageOS refuses.
No ImageVersion component is bound, deliberately. Its leading component is the image's weekly build date (for example 20261214.1), so binding any "major series" would expire every qualification within a week without adding a check: node is installed from nodejs.org at a pinned, sha256-verified version (not the image's), pnpm's version is bound, the tarball bytes are bound, and the reuse path's own build job re-runs every per-run check on the current image before m1-run may start.
A qualified run must have passed the build job and planning-regression gate steps (traceability e2e, zero new failing identities) for the same candidate, from this repository's M1-B workflow on its dedicated branch.
Subcommands:
  recipe WORKFLOW                                   print the build-recipe sha256
  record OUT --sha S --tree T --tgz F --recipe R --node N --pnpm P --run-id I
  verify-run RUN.json JOBS.json ARTIFACTS.json --repo R --sha S --run-id I
  verify-binding QUALIFICATION.json --sha S --tree T --tgz F --recipe R --node N --pnpm P
"""
import argparse, hashlib, json, os, pathlib, re, sys

SCHEMA = "fusion-m1-qualification-v1"
WORKFLOW_PATH = ".github/workflows/m1b-live-run.yml"
BRANCH = "ci/m1b-live-run"
BUILD_JOB = "Build and pack candidate (no secrets)"
PACK_STEP = "Build, pack, check clean build stamp"
GATE_STEPS = ("Traceability e2e scenarios", "Failing test identities, candidate vs base")


def recipe(workflow_text: str) -> str:
    """sha256 over the build job's env block and its pack step, the only workflow text that shapes the tarball bytes."""
    start = workflow_text.index("\n  build:\n")
    end = re.compile(r"\n  [A-Za-z0-9_-]+:\n").search(workflow_text, start + 1)
    job = workflow_text[start:end.start() if end else len(workflow_text)]
    env = re.search(r"\n    env:\n((?:      .*\n)+)", job)
    step_start = job.index(f"- name: {PACK_STEP}")
    step_end = job.find("\n      - ", step_start + 1)
    step = job[step_start:step_end if step_end > 0 else len(job)]
    if not env:
        raise ValueError("build job has no env block")
    return hashlib.sha256((env.group(1) + "\n" + step).encode("utf-8")).hexdigest()


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def record(sha, tree, tgz, recipe_sha, node, pnpm, run_id) -> dict:
    return {
        "schema": SCHEMA, "candidateSha": sha, "candidateTree": tree, "tarballSha256": sha256_file(tgz),
        "buildRecipeSha256": recipe_sha, "node": node, "pnpm": pnpm,
        "imageOS": os.environ.get("ImageOS", ""), "imageVersion": os.environ.get("ImageVersion", ""), "qualifiedByRunId": str(run_id),
    }


def verify_run(run: dict, jobs: list, artifacts: list, repo: str, sha: str, run_id: str) -> list:
    """Problems that disqualify a run as the qualification source for `sha`; empty when it qualifies."""
    problems = []
    if str(run.get("id")) != str(run_id): problems.append(f"run id {run.get('id')} is not {run_id}")
    if run.get("path") != WORKFLOW_PATH: problems.append(f"run is not the M1-B workflow ({run.get('path')})")
    if (run.get("repository") or {}).get("full_name") != repo or (run.get("head_repository") or {}).get("full_name") != repo:
        problems.append("run is not from this repository's own branch")
    if run.get("head_branch") != BRANCH: problems.append(f"run head branch {run.get('head_branch')} is not {BRANCH}")
    if run.get("event") != "pull_request": problems.append(f"run event {run.get('event')} is not pull_request")
    if run.get("status") != "completed": problems.append(f"run is {run.get('status')}, not completed")
    build = [j for j in jobs if j.get("name") == BUILD_JOB]
    if len(build) != 1 or build[0].get("conclusion") != "success":
        problems.append("the run's build job did not succeed")
    steps = [s for j in jobs if str(j.get("name", "")).startswith("Planning traceability regression") for s in (j.get("steps") or [])]
    for gate in GATE_STEPS:
        # Matrix jobs carry a skipped copy of a step that runs in another leg (the trace e2e step in the base leg); exactly one copy must have run, and it must have succeeded.
        matching = [s for s in steps if str(s.get("name", "")).startswith(gate) and s.get("conclusion") != "skipped"]
        if len(matching) != 1 or matching[0].get("conclusion") != "success":
            problems.append(f"planning-regression gate step '{gate}' did not succeed")
    for prefix in ("m1-candidate-tgz", "m1-planning-regression"):
        name = f"{prefix}-{sha}-{run_id}"
        found = [a for a in artifacts if a.get("name") == name]
        if len(found) != 1: problems.append(f"artifact {name} is missing")
        elif found[0].get("expired"): problems.append(f"artifact {name} has expired")
    return problems


def verify_binding(q: dict, sha, tree, tgz, recipe_sha, node, pnpm) -> list:
    """Problems that make the qualified tarball unusable for this dispatch; empty when every bound input is unchanged."""
    expected = {"schema": SCHEMA, "candidateSha": sha, "candidateTree": tree, "buildRecipeSha256": recipe_sha, "node": node, "pnpm": pnpm,
                "imageOS": os.environ.get("ImageOS", "")}
    problems = [f"{k}: qualified {q.get(k)!r}, now {v!r}" for k, v in expected.items() if q.get(k) != v]
    actual = sha256_file(tgz)
    if q.get("tarballSha256") != actual: problems.append(f"tarballSha256: qualified {q.get('tarballSha256')!r}, downloaded bytes {actual!r}")
    return problems


def image_drift(q: dict) -> str:
    """Report (never refuse) a runner ImageVersion that differs from the qualified run's; ImageOS itself is bound in verify_binding."""
    qualified, current = q.get("imageVersion", ""), os.environ.get("ImageVersion", "")
    return "" if qualified == current else f"runner ImageVersion differs: qualified {qualified!r} ({q.get('imageOS', '')}), current {current!r}; accepted because ImageOS, node, pnpm and the tarball sha256 match"

def main(argv) -> int:
    p = argparse.ArgumentParser(prog="qualification.py")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("recipe"); r.add_argument("workflow")
    common = dict(sha=None, tree=None, tgz=None, recipe=None, node=None, pnpm=None)
    rec = sub.add_parser("record"); rec.add_argument("out")
    vb = sub.add_parser("verify-binding"); vb.add_argument("qualification")
    for sp in (rec, vb):
        for k in common: sp.add_argument(f"--{k}", required=True)
    rec.add_argument("--run-id", required=True)
    vr = sub.add_parser("verify-run")
    for k in ("run", "jobs", "artifacts"): vr.add_argument(k)
    for k in ("repo", "sha", "run-id"): vr.add_argument(f"--{k}", required=True)
    a = p.parse_args(argv[1:])
    if a.cmd == "recipe":
        print(recipe(pathlib.Path(a.workflow).read_text(encoding="utf-8")))
        return 0
    if a.cmd == "record":
        q = record(a.sha, a.tree, a.tgz, a.recipe, a.node, a.pnpm, a.run_id)
        pathlib.Path(a.out).write_text(json.dumps(q, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(json.dumps(q, sort_keys=True))
        return 0
    if a.cmd == "verify-run":
        load = lambda f: json.loads(pathlib.Path(f).read_text(encoding="utf-8"))
        jobs = load(a.jobs); artifacts = load(a.artifacts)
        problems = verify_run(load(a.run), jobs.get("jobs", jobs) if isinstance(jobs, dict) else jobs,
                              artifacts.get("artifacts", artifacts) if isinstance(artifacts, dict) else artifacts, a.repo, a.sha, a.run_id)
    else:
        problems = verify_binding(json.loads(pathlib.Path(a.qualification).read_text(encoding="utf-8")), a.sha, a.tree, a.tgz, a.recipe, a.node, a.pnpm)
    for m in problems: print(f"::error::qualification refused: {m}")
    if problems:
        print("drop qualified_run_id from dispatch.json to rebuild and requalify this candidate")
        return 1
    if a.cmd == "verify-binding":
        drift = image_drift(json.loads(pathlib.Path(a.qualification).read_text(encoding="utf-8")))
        if drift:
            print(f"::warning::{drift}")
            summary = os.environ.get("GITHUB_STEP_SUMMARY")
            if summary:
                with open(summary, "a", encoding="utf-8") as f: f.write(f"**Qualified tarball reused across runner images:** {drift}\n")
    print(f"qualification ok: {a.cmd}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
