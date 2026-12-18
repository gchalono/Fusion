"""Sandbox-only execution of one function on hidden inputs, no expected values."""
import contextlib
import json
import os
import resource
import sys


def lower(kind, cap):
    soft, hard = resource.getrlimit(kind)
    limit = min(v for v in (soft, hard, cap) if v != resource.RLIM_INFINITY)
    resource.setrlimit(kind, (limit, limit))


def observe(inputs, solve):
    answers = []
    for value in inputs:
        before = json.dumps(value, sort_keys=True)
        try:
            result = solve(value)
            answer = {"value": result}
        except Exception:
            answer = {"error": "candidate_exception"}
        answer["unchanged"] = before == json.dumps(value, sort_keys=True)
        # Snapshot return values immediately so a later invocation can't
        # accidentally modify previous observations.
        answers.append(json.loads(json.dumps(answer, allow_nan=False)))
    return answers


def main():
    lower(resource.RLIMIT_AS, 384 * 1024 * 1024)
    lower(resource.RLIMIT_CPU, 10)
    lower(resource.RLIMIT_NPROC, 64)
    lower(resource.RLIMIT_FSIZE, 1024 * 1024)
    inputs = json.loads(sys.stdin.buffer.read(65537))
    sys.path.insert(0, "/work")
    with open(os.devnull, "w") as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        from solution import solve
        answers = observe(inputs, solve)
    print(json.dumps(answers, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
