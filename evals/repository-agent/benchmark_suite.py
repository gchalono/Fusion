"""Run ten independent synthetic repository tasks through the batch controller.

Offline CLI uses scripted positive controls only, no credentials, provider
transport, or paid inference. The injectable attempt seam is for a future
separately authorized gateway; do not pass a direct provider transport.

FNXC:RepositoryBenchmark 2026-12-18-22:21:
One failed candidate must not discard the other task results. Report local
and independent acceptance separately, preserve every review artifact, and
use a fresh committed repository and private case manifest for each task.
"""
import argparse
import hashlib
import json
from pathlib import Path
import secrets
import tempfile

import batch_repair
from benchmark_tasks import TASK_BY_ID, cases
from repository_agent import Refused, canonical, capture, digest, git, materialize, private_new
from repo_acceptance import grade
from sandbox import run_tests_feedback, run_benchmark_probe

CLASSIFICATION = "OFFLINE_SCRIPTED_BENCHMARK_NOT_MODEL_PERFORMANCE"
MODEL = "synthetic-repair-control"


def public_tests(spec):
    lines = ["import unittest", "from solution import solve", "", "class PublicTests(unittest.TestCase):"]
    if spec.check_unchanged:
        lines.insert(0,"from copy import deepcopy")
    for n, value in enumerate(spec.public_inputs):
        expected = spec.oracle(value)
        # Repr of trusted catalog inputs, not arbitrary user data.
        lines.append(f"    def test_case_{n:02d}(self):")
        if spec.check_unchanged:
            lines += [f"        value = {value!r}", "        original = deepcopy(value)",
                      f"        self.assertEqual(solve(value), {expected!r})",
                      "        self.assertEqual(value, original)", ""]
        else:
            lines += [f"        self.assertEqual(solve({value!r}), {expected!r})", ""]
    return "\n".join(lines) + "\n"


def fixture(spec, root):
    repo = Path(root) / "repo"
    repo.mkdir()
    files = {p: text.encode() for p, text in spec.baseline.items()}
    files["tests/test_public.py"] = public_tests(spec).encode()
    materialize(files, repo)
    git(repo, "init", "-q", "--initial-branch=wip/benchmark-fixture")
    git(repo, "add", "--", *files)
    git(repo, "-c", "user.name=Fusion Synthetic Fixture",
        "-c", "user.email=fusion-fixture@example.invalid", "commit", "-qm", "Frozen synthetic repair baseline")
    return repo, sorted(files), sorted(spec.baseline)


def compare(spec, values, answers):
    if type(answers) is not list or len(answers) != len(values):
        raise Refused("benchmark_probe_report_shape")
    expected = [{"value": spec.oracle(value), "unchanged": True} for value in values]
    passed = sum(canonical(a) == canonical(b) for a, b in zip(answers, expected))
    return {"tests": len(expected), "passed": passed, "failed": len(expected)-passed,
            "independent_acceptance": passed == len(expected)}


def freeze_inputs(spec, seed, out):
    # The private inputs are not copied to either the source or model context.
    vectors = cases(spec, seed)
    private_new(out / "heldout.json", canonical(vectors))
    return vectors


def attempt(spec, *, root, seed, model, dispatch, checker, probe,
            classification=CLASSIFICATION, expected=None, system=batch_repair.SYSTEM,
            round_limit=batch_repair.ROUNDS):
    out = Path(root)
    out.mkdir(mode=0o700, exist_ok=False)
    vectors = freeze_inputs(spec, seed, out)
    result = {"task_id": spec.id, "state": "INCOMPLETE", "model_rounds": 0,
              "local_passed": False, "independent_passed": 0,
              "independent_tests": len(vectors), "case_manifest_sha256": digest(canonical(vectors))}
    def counted(raw, remaining):
        result["model_rounds"] += 1
        return dispatch(raw, remaining)
    # Each repo is ephemeral; exported review patch and audit remain private.
    try:
        with tempfile.TemporaryDirectory(prefix="fusion-benchmark-repo-") as tmp:
            repo, includes, editable = fixture(spec, tmp)
            snapshot = capture(repo, includes, editable)
            result["baseline_manifest_sha256"] = digest(canonical({p: digest(v) for p,v in snapshot.files.items()}))
            if expected is not None and (expected["source_sha256"] != result["baseline_manifest_sha256"] or
                    expected["cases_sha256"] != result["case_manifest_sha256"]):
                raise Refused("benchmark_signed_fixture_mismatch")
            report = batch_repair.run_batch(repo, includes, editable, out/"review",
                objective=spec.objective, model=model, dispatch=counted, checker=checker,
                classification=classification, max_seconds=90, system=system, round_limit=round_limit)
            result["local_passed"] = bool(report["local_tests"]["passed"])
            result["changed_files"] = report["changed_files"]
            verified = grade(snapshot, (out/"review/candidate.patch").read_bytes(), vectors,
                             probe=probe, compare_answers=lambda v,a: compare(spec,v,a))
            if (verified["candidate_manifest"] != report["candidate_manifest"] or
                    verified["case_manifest_sha256"] != result["case_manifest_sha256"] or
                    git(repo, "status", "--porcelain")):
                raise Refused("benchmark_provenance_mismatch")
            result["independent_passed"] = verified["passed"]
            result["state"] = "REVIEW_REQUIRED" if verified["independent_acceptance"] else "INDEPENDENT_REJECTION"
    except (Refused, OSError) as error:
        # FNXC:RepositoryBenchmark 2026-12-19-08:32:
        # Stable controller codes distinguish exhausted rounds, invalid output,
        # and a terminal gateway refusal without exposing arbitrary exceptions.
        safe_codes = {"benchmark_gateway_blocked", "model_gateway_refused",
                      "invalid_batch_model_response", "repair_round_limit",
                      "unchanged_candidate", "baseline_already_passes",
                      "benchmark_signed_fixture_mismatch", "benchmark_provenance_mismatch",
                      "sandbox_unavailable", "sandbox_test_process_failed", "sandbox_test_timeout"}
        code = error.args[0] if isinstance(error, Refused) and error.args else None
        result["failure"] = code if type(code) is str and code in safe_codes else "task_incomplete"
    private_new(out/"result.json", canonical(result))
    return result


def scripted_dispatch(spec):
    # Positive controls exercise the real edit/export/test pipeline. They
    # deliberately supply authored edits, and cannot measure AI capability.
    edits = [{"path": p, "content": value} for p,value in spec.repaired.items()
             if spec.baseline[p] != value]
    def dispatch(raw, remaining):
        ctx = json.loads(json.loads(raw)["messages"][1]["content"])
        if ctx["objective"] != spec.objective or set(ctx["files"]) != set(spec.baseline) | {"tests/test_public.py"}:
            raise Refused("scripted_task_context_mismatch")
        reply = {"model": MODEL, "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                 "choices": [{"finish_reason": "tool_calls", "message": {"role": "assistant",
                    "content": None, "tool_calls": [{"type": "function", "function": {"name": "replace_files",
                    "arguments": canonical({"edits": edits}).decode()}}]}}]}
        return 200, "application/json", canonical(reply)
    return dispatch


def run_offline(output, *, seed, selected=None, checker=run_tests_feedback, probe=run_benchmark_probe,
                catalog=None, system=batch_repair.SYSTEM, classification=CLASSIFICATION):
    # FNXC:RepositoryBenchmark 2026-12-19-18:50:
    # An offline successor may supply a separate catalog; the signed ten-task
    # launcher continues to use its original fixture catalog and protocol.
    catalog = TASK_BY_ID if catalog is None else catalog
    selected = list(catalog) if selected is None else list(selected)
    if not selected or len(set(selected)) != len(selected) or not all(s in catalog for s in selected):
        raise Refused("benchmark_task_selection")
    out = Path(output).absolute()
    out.mkdir(mode=0o700, exist_ok=False)
    results = []
    for task_id in selected:
        spec = catalog[task_id]
        derived = int.from_bytes(hashlib.sha256(canonical([seed,task_id])).digest()[:16], "big")
        result = attempt(spec, root=out/task_id, seed=derived, model=MODEL,
                         dispatch=scripted_dispatch(spec), checker=checker, probe=probe,
                         system=system, classification=classification)
        results.append(result)
    summary = {"classification": classification, "tasks": len(results),
               "local_passed": sum(r["local_passed"] for r in results),
               "independent_accepted": sum(r["state"] == "REVIEW_REQUIRED" for r in results),
               "independent_cases": sum(r["independent_tests"] for r in results),
               "independent_passed": sum(r["independent_passed"] for r in results),
               "scripted_requests": sum(r["model_rounds"] for r in results),
               "paid_model_requests": 0, "results": results}
    private_new(out/"summary.json", canonical(summary))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=None, help="Optional reproducible offline seed")
    parser.add_argument("--task", choices=tuple(TASK_BY_ID), action="append")
    args = parser.parse_args()
    result = run_offline(args.output, seed=args.seed if args.seed is not None else secrets.randbits(128),
                         selected=args.task)
    print(json.dumps({k:v for k,v in result.items() if k != "results"}, sort_keys=True))
    return 0 if result["tasks"] == result["independent_accepted"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
