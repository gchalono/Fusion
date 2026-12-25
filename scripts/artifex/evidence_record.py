#!/usr/bin/env python3
"""
FNXC:ArtifexEvidence 2026-12-25-20:37:
Reproducible, public-safe evidence record for one Fusion/Artifex demonstration run (Artifex release, DealSpec#23).
It reuses evidence the engine and the smoke workflow already produce and never builds a new evaluation platform:
  - a run directory (state.json, events.jsonl, report.md) from a local run or the uploaded fusion-smoke-<run> artifact, or
  - the scanned job log of a spec-only-smoke run (`gh run view <id> --log`), which prints the same state summary, the events and report.md;
  - optionally GitHub run metadata and environment approvals (`gh api .../runs/<id>` and `.../runs/<id>/approvals`) for human interventions.
It never reads exchanges.json (private provider exchanges) or sealed acceptance material, and it redacts token-shaped strings from every text field.
Independent correctness is not computed here: it is a field the independent evaluator fills (Claude 4), so workflow success is never presented as acceptance.
Standard library only. Usage:
  evidence_record.py --job-log run.log [--run-meta run.json] [--approvals approvals.json] [--json out.json] [--markdown out.md]
  evidence_record.py --run-dir <dir> [...]
"""
import argparse
import json
import re
import sys
from pathlib import Path

# FNXC:ArtifexEvidence 2026-12-25-20:37: credentials never reach a published record; the patterns cover provider keys, GitHub tokens, bearer/basic headers and URL userinfo.
SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"(?i)(authorization:\s*(?:bearer|basic|token)\s+)[^\s\"']+"),
    re.compile(r"(?i)(https?://)[^/\s:@]+:[^/\s@]+@"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
]


def redact(value):
    if isinstance(value, str):
        for pattern in SECRET_PATTERNS:
            value = pattern.sub(lambda m: (m.group(1) if m.lastindex else "") + "[REDACTED]", value)
        return value
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    return value


def strip_log_prefix(line):
    """`gh run view --log` lines are `job<TAB>step<TAB>timestamp text`; keep the text."""
    parts = line.split("\t", 2)
    text = parts[2] if len(parts) == 3 else line
    return re.sub(r"^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?", "", text)


def group(lines, name):
    out, inside = [], False
    for line in lines:
        if line.startswith("##[group]"):
            inside = line[len("##[group]"):].strip() == name
            continue
        if line.startswith("##[endgroup]"):
            if inside:
                return out
            continue
        if inside:
            out.append(line)
    return out


def from_job_log(path):
    lines = [strip_log_prefix(l.rstrip("\n")) for l in Path(path).read_text(encoding="utf-8", errors="replace").splitlines()]
    text = "\n".join(lines)
    summary = None
    anchor = text.find("##[group]fn stderr")
    start = text.find("\n{\n", anchor if anchor >= 0 else 0)
    if start >= 0:
        try:
            summary, _ = json.JSONDecoder().raw_decode(text[start + 1:])
        except json.JSONDecodeError:
            summary = None
    events = []
    for line in group(lines, "events"):
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    report = "\n".join(group(lines, "report.md"))
    env = {}
    for key in ("MODEL", "THINKING", "MAX_COST_USD", "PRICE_INPUT", "PRICE_OUTPUT", "PRICE_CACHED", "CANDIDATE_COMMIT", "CANDIDATE_TREE"):
        m = re.search(rf"^\s+{key}: (\S+)$", text, re.M)
        if m:
            env[key] = m.group(1)
    m = re.search(r"workflow-ref=(\S+) workflow-commit=([0-9a-f]{40})", text)
    if m:
        env["WORKFLOW_REF"], env["WORKFLOW_COMMIT"] = m.group(1), m.group(2)
    return summary or {}, events, report, env


def from_run_dir(path):
    d = Path(path)
    state = json.loads((d / "state.json").read_text(encoding="utf-8"))
    events = [json.loads(l) for l in (d / "events.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()] if (d / "events.jsonl").exists() else []
    report = (d / "report.md").read_text(encoding="utf-8") if (d / "report.md").exists() else ""
    usage = state.get("usage", {})
    summary = {
        "outcome": state.get("outcome"), "status": state.get("status"), "approval": state.get("approval"),
        "verifications": [{"passed": v.get("passed"), "command": v.get("command")} for v in state.get("verifications", [])],
        "reviews": [{"round": r.get("round"), "verdict": r.get("verdict"), "escalation": r.get("escalation"),
                     "unmet": [c.get("id") for c in (r.get("criteria") or []) if c.get("met") is not True],
                     "findings": [{"id": f.get("id"), "severity": f.get("severity"), "criteria": f.get("criteria"), "validation": (f.get("validation") or {}).get("status")} for f in (r.get("findings") or [])]}
                    for r in state.get("reviews", [])],
        "commit": state.get("commit"), "pushed": state.get("pushed"), "branch": state.get("branch"), "pr": state.get("prUrl") or state.get("pr"),
        "deliveredAs": state.get("deliveredAs"), "repairIterations": state.get("repairIterations"),
        "modelCalls": {k: v.get("modelCalls") for k, v in usage.items()}, "costUsd": {k: v.get("costUsd") for k, v in usage.items()},
        "budget": {k: state.get("budget", {}).get(k) for k in ("limitUsd", "committedUsd", "refused")},
        "models": state.get("models"), "baseCommit": state.get("baseCommit"), "repo": state.get("repo"), "durationMs": state.get("durationMs"),
    }
    return summary, events, report, {}


def section(report, heading):
    m = re.search(rf"^## {re.escape(heading)}\n(.*?)(?=^## |\Z)", report, re.M | re.S)
    return m.group(1).strip() if m else None


def bullet(report, label):
    m = re.search(rf"^- \*\*{re.escape(label)}:\*\* (.+)$", report, re.M)
    return m.group(1).strip() if m else None


def build(summary, events, report, env, run_meta, approvals, pr_meta=None):
    times = [e.get("at") for e in events if e.get("at")]
    types = [e.get("type") for e in events]
    first_review = next((i for i, e in enumerate(events) if e.get("phase") == "reviewing"), None)
    corrective = sum(1 for i, e in enumerate(events) if e.get("type") == "coder-turn-checkpointed" and first_review is not None and i > first_review)
    tool_calls = {}
    for e in events:
        if e.get("type") == "agent-tool":
            tool_calls[e.get("role") or "unknown"] = tool_calls.get(e.get("role") or "unknown", 0) + 1
    status = summary.get("status") or {}
    duration = bullet(report, "Duration")
    interventions = []
    if run_meta:
        interventions.append({"kind": "dispatch", "by": run_meta.get("triggering_actor", {}).get("login") or run_meta.get("actor", {}).get("login"), "at": run_meta.get("created_at"), "event": run_meta.get("event")})
    for a in approvals or []:
        interventions.append({"kind": "environment approval", "by": (a.get("user") or {}).get("login"), "state": a.get("state"), "environments": [x.get("name") for x in a.get("environments", [])]})
    record = {
        "schema": "artifex-evidence/1",
        "task": {"specification": section(report, "Assignment"), "title": (re.search(r"^# Fusion run report: (.+)$", report, re.M) or [None, None])[1]},
        "repository": {"name": bullet(report, "Repository") or summary.get("repo"), "baseBranchLine": bullet(report, "Branch"),
                       "baseCommit": summary.get("baseCommit") or ((pr_meta or {}).get("base") or {}).get("sha")},
        "engine": {"provenance": bullet(report, "Provenance"), "candidateCommit": env.get("CANDIDATE_COMMIT"), "candidateTree": env.get("CANDIDATE_TREE"),
                   "workflowRef": env.get("WORKFLOW_REF"), "workflowCommit": env.get("WORKFLOW_COMMIT"), "thinking": env.get("THINKING")},
        "models": summary.get("models") or ({"all roles": env["MODEL"]} if env.get("MODEL") else None),
        "pricing": {k: env[k] for k in ("PRICE_INPUT", "PRICE_OUTPUT", "PRICE_CACHED", "MAX_COST_USD") if k in env} or None,
        "cost": {"byRoleUsd": summary.get("costUsd"), "totalUsd": round(sum(v or 0 for v in (summary.get("costUsd") or {}).values()), 6), "budget": summary.get("budget")},
        "duration": {"engineReported": duration, "engineMs": summary.get("durationMs"), "firstEvent": times[0] if times else None, "lastEvent": times[-1] if times else None},
        "calls": {"modelCallsByRole": summary.get("modelCalls"), "toolCallsByRole": tool_calls or None},
        "review": {"rounds": len(summary.get("reviews") or []), "perRound": summary.get("reviews"), "graceRounds": types.count("review-grace")},
        "tests": {"verifications": summary.get("verifications"), "passed": sum(1 for v in summary.get("verifications") or [] if v.get("passed")), "total": len(summary.get("verifications") or [])},
        "correctiveCoding": {"coderTurnsAfterFirstReview": corrective, "repairIterations": summary.get("repairIterations"),
                             "priorFindingRechecks": [e.get("message") for e in events if e.get("type") == "prior-findings-recheck"]},
        "humanInterventions": interventions or None,
        "delivery": {"deliveredAs": summary.get("deliveredAs"), "commit": summary.get("commit"), "pushed": summary.get("pushed"), "branch": summary.get("branch"), "pr": summary.get("pr") or bullet(report, "Pull request"),
                     "status": status.get("delivery"), "prDraft": (pr_meta or {}).get("draft"), "prHead": ((pr_meta or {}).get("head") or {}).get("sha"),
                     "prMerged": (pr_meta or {}).get("merged")},
        "verificationAndApproval": {"engineOutcome": summary.get("outcome"), "deliveryOutcome": status.get("outcome"), "execution": status.get("execution"), "verification": status.get("verification"),
                                    "review": status.get("review"), "approved": bool(summary.get("approval")), "verificationBasis": bullet(report, "Verification basis")},
        "unresolvedFindings": status.get("outstanding"),
        "independentAcceptance": {"note": "filled by the independent evaluator; not derived from the run", "correctness": None, "verdict": None, "reference": None},
    }
    return redact(record)


def markdown(r):
    v, d, c = r["verificationAndApproval"], r["delivery"], r["cost"]
    rows = [
        ("Task", r["task"]["title"]), ("Repository", r["repository"]["name"]), ("Engine", r["engine"]["provenance"] or r["engine"]["candidateCommit"]),
        ("Candidate commit / tree", f'{r["engine"]["candidateCommit"]} / {r["engine"]["candidateTree"]}'), ("Models", json.dumps(r["models"])),
        ("Cost (USD)", f'{c["totalUsd"]} (by role {json.dumps(c["byRoleUsd"])}; budget {json.dumps(c["budget"])})'),
        ("Duration", r["duration"]["engineReported"]), ("Model calls", json.dumps(r["calls"]["modelCallsByRole"])), ("Tool calls", json.dumps(r["calls"]["toolCallsByRole"])),
        ("Review rounds", f'{r["review"]["rounds"]} (grace {r["review"]["graceRounds"]})'), ("Verifications passed", f'{r["tests"]["passed"]}/{r["tests"]["total"]}'),
        ("Coder turns after first review", r["correctiveCoding"]["coderTurnsAfterFirstReview"]), ("Human interventions", json.dumps(r["humanInterventions"])),
        ("Delivery", f'{d["deliveredAs"] or "none"}: {d["pr"] or "no PR"} @ {d["commit"]}'),
        ("Outcome", f'{v["deliveryOutcome"]} (engine {v["engineOutcome"]}; approved {v["approved"]}; review {v["review"]})'),
        ("Independent acceptance", "pending: filled by the independent evaluator"),
    ]
    out = ["| Field | Value |", "|---|---|"] + [f"| {k} | {str(val).replace('|', '/')} |" for k, val in rows]
    if r["unresolvedFindings"]:
        out += ["", "**Unresolved at delivery:**"] + [f"- {x}" for x in r["unresolvedFindings"]]
    return "\n".join(out) + "\n"


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--job-log")
    src.add_argument("--run-dir")
    p.add_argument("--run-meta")
    p.add_argument("--approvals")
    p.add_argument("--pr-meta", help="gh api repos/<owner>/<repo>/pulls/<n> output: base commit, head, draft and merged state")
    p.add_argument("--json")
    p.add_argument("--markdown")
    a = p.parse_args(argv)
    summary, events, report, env = from_job_log(a.job_log) if a.job_log else from_run_dir(a.run_dir)
    meta = json.loads(Path(a.run_meta).read_text()) if a.run_meta else None
    approvals = json.loads(Path(a.approvals).read_text()) if a.approvals else None
    pr_meta = json.loads(Path(a.pr_meta).read_text()) if a.pr_meta else None
    record = build(summary, events, report, env, meta, approvals, pr_meta)
    text = json.dumps(record, indent=2)
    if a.json:
        Path(a.json).write_text(text + "\n")
    if a.markdown:
        Path(a.markdown).write_text(markdown(record))
    if not a.json and not a.markdown:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
