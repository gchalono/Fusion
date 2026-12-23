#!/usr/bin/env python3
"""diagnose.py — first-failure triage for a Fusion `fn run` (live smoke, benchmark arm, or any run with saved records).

  diagnose.py --gh-run RUN_ID [--repo gchalono/Fusion]   read the job log (run state JSON, events.jsonl lines, fn stderr tail)
  diagnose.py --dir PATH                                 read run-*.json / state.json / events.jsonl / *.stderr* under PATH

Prints a Markdown report: the pipeline stage reached, the first concrete failure with its evidence, a suggested category
(infrastructure, spec admission / restriction, model mistake, orchestration defect, evaluation harness), verification and
review summaries, delivery, and the events leading up to the failure. It reuses existing records only; it never calls a model.
Categories are a triage suggestion from recorded evidence; confirm against source before reporting a defect."""
import argparse, json, pathlib, re, subprocess, sys

STAGES = ["acquisition/workspace", "spec admission", "model connectivity", "planning", "tool execution/filesystem",
          "implementation/tests", "review/repair/convergence", "commit/push/PR delivery"]
PHASE_STAGE = {"preparing": 0, "planning": 3, "coding": 4, "verifying": 5, "reviewing": 6, "committing": 7, "delivering": 7, "done": 7}
EVENT_STAGE = {
    "workspace": 0, "provenance": 0, "python-env": 0, "install-failed": 0, "sandbox-runtime": 0, "repo-map": 0, "repo-map-error": 0,
    "run-admission": 1, "verification-basis": 1, "scope-grant": 1,
    "provider-refusal": 2, "usage": 2,
    "plan-normalized": 3, "plan-graph": 3, "staged-tasks-unavailable": 3,
    "scope-violation": 4, "egress-refused": 4, "nudge": 4,
    "verify-passed": 5, "verify-failed": 5, "verify-rejected": 5, "verify-detected": 5, "repair": 5, "recovery": 5,
    "reasoning-escalated": 5, "stall-deferred": 5,
    "review": 6, "review-malformed": 6, "review-escalated": 6, "review-redesign": 6, "review-grace": 6, "unapproved": 6,
    "stalled": 6, "tradeoff-required": 6, "probe-evidence-missing": 6, "probe-evidence-refuted": 6, "browser-evidence-missing": 6,
    "pushed": 7, "pr": 7, "pr-skipped": 7, "pr-recovered": 7, "unverified-delivery-refused": 7, "unverified-delivery-deferred": 7, "report": 7,
}
MODEL_CLASSES = {"auth", "network", "rate_limit", "policy_refusal", "malformed_response", "context_exhaustion", "budget"}
ADMISSION = re.compile(r"behavioral criteria|behavioral procedure|source authori[sz]ation|source scope|scope|admission|operator probe", re.I)
CRASH = re.compile(r"TypeError|ReferenceError|RangeError|SyntaxError|Cannot read propert|is not a function|unhandled|ERR_[A-Z_]+|Traceback", re.I)
INFRA = re.compile(r"bwrap|cgroup|ENOSPC|EACCES|EPERM|ECONNRESET|ETIMEDOUT|ENOTFOUND|getaddrinfo|clone failed|could not read Username|Permission denied \(publickey\)|rate limit|HTTP 5\d\d", re.I)
HARNESS = re.compile(r"unbound variable|command not found|No API key found|OPENAI_API_KEY or|missing from environment|no run state|unknown argument|usage:", re.I)


def json_objects(text):
    """Every JSON object that starts a line (after an optional Actions log prefix)."""
    out = []
    for line in text.splitlines():
        i = line.find("{")
        if i < 0:
            continue
        try:
            out.append(json.loads(line[i:]))
        except ValueError:
            continue
    return out


def load_gh(run_id, repo):
    log = subprocess.run(["gh", "run", "view", str(run_id), "-R", repo, "--log"], capture_output=True, text=True).stdout
    meta = subprocess.run(["gh", "run", "view", str(run_id), "-R", repo, "--json", "status,conclusion,headSha,headBranch,displayTitle,url"],
                          capture_output=True, text=True).stdout
    objs = json_objects(log)
    events = [o for o in objs if isinstance(o, dict) and {"at", "type", "message"} <= o.keys()]
    states = [o for o in objs if isinstance(o, dict) and "outcome" in o and ("runId" in o or "phase" in o)]
    # Drop the workflow's own echoed script lines (Actions marks them with ANSI 36;1) so script text is not read as an error.
    output = "\n".join(l for l in log.splitlines() if "[36;1m" not in l and "##[group]Run " not in l)
    return {"source": f"gh run {run_id}", "meta": json.loads(meta) if meta.strip() else {}, "state": states[-1] if states else None,
            "events": events, "stderr": output}


def load_dir(path):
    p = pathlib.Path(path)
    states = sorted(p.rglob("run-*.json")) + sorted(p.rglob("state.json"))
    state = None
    for f in reversed(states):
        try:
            state = json.loads(f.read_text()); break
        except ValueError:
            continue
    events = []
    for f in sorted(p.rglob("events.jsonl")):
        events += [o for o in json_objects(f.read_text()) if "type" in o]
    stderr = "\n".join(f.read_text(errors="replace") for f in sorted(p.rglob("*stderr*")))
    return {"source": str(p), "meta": {}, "state": state, "events": events, "stderr": stderr}


OUTCOME_EVENTS = {"review-escalated": "review_escalated", "unapproved": "unapproved", "stalled": "stalled", "tradeoff-required": "tradeoff_required",
                  "provider-refusal": "failed", "pushed": "success", "pr": "success"}


def state_from_events(ev):
    """Logs that print events but no state JSON (e.g. the spec-only smoke workflow): rebuild the fields diagnose() needs."""
    if not ev:
        return None
    outcome = None
    for e in ev:
        outcome = OUTCOME_EVENTS.get(e.get("type"), outcome)
    failing = next((e for e in reversed(ev) if e.get("type") in OUTCOME_EVENTS and OUTCOME_EVENTS[e["type"]] != "success"), None)
    phase = (failing or ev[-1]).get("phase")
    return {"outcome": outcome or "unknown", "phase": phase, "failureReason": (failing or {}).get("message"), "derivedFromEvents": True,
            "pushed": any(e.get("type") == "pushed" for e in ev), "prUrl": next((e.get("message") for e in ev if e.get("type") == "pr"), None)}


def diagnose(d):
    s, ev, err = d["state"], d["events"], d["stderr"] or ""
    s = s or state_from_events(ev)
    reached = max([EVENT_STAGE.get(e.get("type"), -1) for e in ev] + [PHASE_STAGE.get((s or {}).get("phase"), -1)] + [-1])
    if not s:
        h = HARNESS.search(err) or CRASH.search(err) or INFRA.search(err)
        return {"stage": "before run state", "category": "evaluation harness" if h and HARNESS.search(err) else ("orchestration defect" if h and CRASH.search(err) else "infrastructure" if h else "unknown"),
                "evidence": (h.group(0) if h else "no run state and no recognizable error in the log"), "reached": reached, "outcome": None}
    outcome, reason, cls, phase = s.get("outcome"), str(s.get("failureReason") or ""), s.get("failureClass"), s.get("phase")
    if outcome == "success":
        stage = STAGES[7]
        if not (s.get("pushed") or s.get("prUrl")) and (s.get("delivery") or {}).get("push", True):
            return {"stage": stage, "category": "orchestration defect", "evidence": "outcome success without push/PR", "reached": reached, "outcome": outcome}
        return {"stage": "none (run succeeded)", "category": "-", "evidence": f"delivered: pushed={s.get('pushed')} pr={s.get('prUrl')}", "reached": reached, "outcome": outcome}
    if cls in MODEL_CLASSES or re.search(r"model error|provider", reason, re.I):
        stage = STAGES[2]
        cat = "infrastructure" if cls in {"auth", "network", "rate_limit", "budget"} else "model mistake" if cls in {"malformed_response", "policy_refusal", "context_exhaustion"} else "infrastructure"
    elif phase == "preparing":
        stage = STAGES[1] if ADMISSION.search(reason) else STAGES[0]
        cat = "unnecessary restriction / spec admission" if stage == STAGES[1] else ("infrastructure" if INFRA.search(reason + err) else "orchestration defect")
    else:
        stage = STAGES[PHASE_STAGE.get(phase, 5)]
        if CRASH.search(reason) or CRASH.search(err[-4000:]):
            cat = "orchestration defect"
        elif INFRA.search(reason):
            cat = "infrastructure"
        elif outcome in ("stalled", "review_escalated") or "malformed" in reason:
            cat = "orchestration defect (convergence) — check whether repairs changed the tree"
        elif outcome in ("unapproved", "failed") and any(e.get("type") == "verify-failed" for e in ev):
            cat = "model mistake (implementation does not pass verification) — confirm the verifier is correct"
        elif any(e.get("type") in ("scope-violation", "egress-refused") for e in ev):
            cat = "restriction (scope/egress) — check whether the refused action was necessary"
        elif outcome in ("budget_exhausted", "timed_out"):
            cat = "recovery/efficiency (limit reached)"
        else:
            cat = "unclassified — read the events below"
    return {"stage": stage, "category": cat, "evidence": f"outcome={outcome} phase={phase} failureClass={cls} failureReason={reason[:400]!r}", "reached": reached, "outcome": outcome}


def report(d):
    s, ev = d["state"] or {}, d["events"]
    r = diagnose(d)
    m = d["meta"]
    print(f"### Fusion run diagnosis — {d['source']}")
    if m:
        print(f"- workflow: {m.get('displayTitle')} on `{m.get('headBranch')}` @ `{(m.get('headSha') or '')[:12]}` — {m.get('status')} {m.get('conclusion')}")
    print(f"- **first failure stage:** {r['stage']}")
    print(f"- **suggested category:** {r['category']}")
    print(f"- **evidence:** {r['evidence']}")
    print(f"- furthest stage reached: {STAGES[r['reached']] if r['reached'] >= 0 else 'none recorded'}")
    usage = s.get("usage") or {}
    calls = sum((u or {}).get("modelCalls", 0) or 0 for u in usage.values()); cost = sum((u or {}).get("costUsd", 0) or 0 for u in usage.values())
    if s:
        print(f"- model calls {calls}, cost ${cost:.4f} (diagnostic), duration {round((s.get('durationMs') or 0) / 1000)} s, files changed {len(s.get('filesChanged') or [])}")
        print(f"- delivery: commit={str(s.get('commit'))[:12]} pushed={s.get('pushed')} pr={s.get('prUrl')}")
    vers = s.get("verifications") or []
    if vers:
        print(f"- verifications ({len(vers)}): " + "; ".join(f"`{str(v.get('command'))[:60]}` → {'pass' if v.get('passed') else 'exit ' + str(v.get('exitCode'))}" for v in vers[-6:]))
    revs = s.get("reviews") or []
    if revs:
        print(f"- reviews ({len(revs)}): " + ", ".join(str(x.get("verdict")) for x in revs))
    if ev:
        counts = {}
        for e in ev:
            counts[e.get("type")] = counts.get(e.get("type"), 0) + 1
        print("- event counts: " + ", ".join(f"{k}×{v}" for k, v in sorted(counts.items(), key=lambda kv: -kv[1])[:20]))
        print("\n<details><summary>last events</summary>\n")
        for e in ev[-25:]:
            print(f"    {e.get('at', '')[11:19]} {e.get('phase', ''):10} {e.get('type', ''):24} {str(e.get('message', ''))[:160]}")
        print("\n</details>")
    # Known review-convergence patterns from earlier live runs (ledger 8006716605): flag them when they recur.
    log = d["stderr"] or ""
    flags = []
    if re.search(r"fusion-review-[^/\s]*/base\b", log):
        flags.append("reviewer probes/reproductions ran in the base checkout (`…/fusion-review-*/base`), not the candidate copy (F2)")
    if re.search(r"\[S-\d+\][^|\n]{0,80}(controller-added)[^|\n]{0,120}:\s*\|", log) or re.search(r"\]\s*[A-Z][a-z]+( [a-z]+){0,2}:\s*\|", log):
        flags.append("a requirement consisting only of a heading label (e.g. `Requirements:`) is in the traceability table (F1)")
    if re.search(r"No module named", log) and any(e.get("type") == "verify-passed" for e in ev):
        flags.append("`No module named …` in review while controller verification passed: probe cwd/import path mismatch")
    if flags:
        print("- **red flags:** " + "; ".join(flags))
    tail = [l for l in (d["stderr"] or "").splitlines() if CRASH.search(l) or INFRA.search(l) or HARNESS.search(l)]
    if tail:
        print("\n<details><summary>error lines from stderr/log</summary>\n")
        for l in tail[-12:]:
            print("    " + l[-220:])
        print("\n</details>")


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--gh-run"); a.add_argument("--repo", default="gchalono/Fusion"); a.add_argument("--dir")
    o = a.parse_args()
    if not (o.gh_run or o.dir):
        a.error("--gh-run or --dir is required")
    report(load_gh(o.gh_run, o.repo) if o.gh_run else load_dir(o.dir))
