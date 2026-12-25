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

FNXC:ArtifexEvidence 2026-12-25-22:45:
Operator-authorized correction before the paid RC2 smoke (reviewer and adjudicator on a separately priced stronger model):
  - planner, coder and reviewer models are recorded separately, each with its source: the run state (`state.models`), the executed `fn run` command
    printed in the job log (`--model` applies to every role; `--planner-model`/`--coder-model`/`--reviewer-model` override), or, as a flagged
    last resort, the workflow env block (configured, not executed);
  - each role's configured input, cached-input and output prices (and the long-context tier, where one exists) are recorded per model identity;
  - per-role token usage (run state) and settled cost are preserved, and settled cost is checked against token-based bounds at the role's prices;
  - a missing reviewer model is never filled with the coder's or the planner's; it stays null and is listed in `evidenceProblems`;
  - every missing or inconsistent item is listed in `evidenceProblems` with kind "missing", "inconsistent" or "warning".
Standard library only. Usage:
  evidence_record.py --job-log run.log [--run-meta run.json] [--approvals approvals.json] [--pr-meta pr.json] [--json out.json] [--markdown out.md]
  evidence_record.py --run-dir <dir> [--job-log run.log] [...]   (run state for models and tokens; job log for the executed command and env)
"""
import argparse
import json
import re
import shlex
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
        # FNXC:ArtifexEvidence 2026-12-25-22:45: keys are redacted too; price schedules are keyed by model identity, which comes from run inputs.
        return {redact(k): redact(v) for k, v in value.items()}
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
    for key in ENV_KEYS:
        # A key printed with no value (e.g. `REVIEWER_MODEL: ""` -> `REVIEWER_MODEL: `) is recorded as "" so "configured empty" differs from "absent".
        m = re.search(rf"^\s+{key}:[ \t]*(\S*)[ \t]*$", text, re.M)
        if m:
            env[key] = m.group(1).strip('"')
    m = re.search(r"workflow-ref=(\S+) workflow-commit=([0-9a-f]{40})", text)
    if m:
        env["WORKFLOW_REF"], env["WORKFLOW_COMMIT"] = m.group(1), m.group(2)
    env["FN_COMMAND"] = fn_command(lines)
    return summary or {}, events, report, env


ENV_KEYS = ("MODEL", "REVIEWER_MODEL", "THINKING", "MAX_COST_USD", "PRICE_INPUT", "PRICE_OUTPUT", "PRICE_CACHED", "PRICE_CACHE_WRITE",
            "LONG_CONTEXT_THRESHOLD", "PRICE_LONG_INPUT", "PRICE_LONG_OUTPUT", "REVIEWER_PRICE_INPUT", "REVIEWER_PRICE_OUTPUT", "REVIEWER_PRICE_CACHED",
            "CANDIDATE_COMMIT", "CANDIDATE_TREE")


def fn_command(lines):
    """Flags of the last executed `fn run ...` line the smoke workflow prints (`printf '%q ' fn "${args[@]}"`), or None when it is absent."""
    found = None
    for line in lines:
        if line.startswith("fn run "):
            found = line
    if found is None:
        return None
    try:
        words = shlex.split(found)
    except ValueError:
        return {"__unparsed__": True}
    flags = {}
    for i, w in enumerate(words):
        if w.startswith("--"):
            flags[w] = words[i + 1] if i + 1 < len(words) and not words[i + 1].startswith("--") else True
    return flags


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
        "usage": usage,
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


ROLES = ("planner", "coder", "reviewer")


def number(value):
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def role_models(state_models, cmd, env, problems):
    """Per-role model identity with its source. Precedence: run state, executed command, workflow env (flagged). Disagreements are flagged; nothing is substituted across roles."""
    sources = {}
    if isinstance(state_models, dict):
        sources["run state"] = {r: state_models.get(r) for r in ROLES if isinstance(state_models.get(r), str) and state_models.get(r) not in ("", "default")}
    if cmd and not cmd.get("__unparsed__"):
        every = cmd.get("--model") if isinstance(cmd.get("--model"), str) else None
        sources["executed command"] = {r: v for r in ROLES if isinstance(v := (cmd.get(f"--{r}-model") if isinstance(cmd.get(f"--{r}-model"), str) else every), str)}
    elif cmd and cmd.get("__unparsed__"):
        problems.append({"kind": "inconsistent", "field": "fnCommand", "problem": "the executed fn command line could not be parsed"})
    if env.get("MODEL"):
        configured = {"planner": env["MODEL"], "coder": env["MODEL"]}
        if env.get("REVIEWER_MODEL"):
            configured["reviewer"] = env["REVIEWER_MODEL"]
        elif "REVIEWER_MODEL" in env:  # configured empty: the workflow then passes no --reviewer-model and --model applies to the reviewer
            configured["reviewer"] = env["MODEL"]
        sources["workflow env (configured)"] = configured
    out = {}
    for role in ROLES:
        values = {src: m[role] for src, m in sources.items() if m.get(role)}
        chosen = next(((src, values[src]) for src in ("run state", "executed command", "workflow env (configured)") if src in values), None)
        if len(set(values.values())) > 1:
            problems.append({"kind": "inconsistent", "field": f"models.{role}", "problem": f"sources disagree on the {role} model: {json.dumps(values, sort_keys=True)}"})
        if chosen is None:
            problems.append({"kind": "missing", "field": f"models.{role}", "problem": f"no {role} model is recorded (no run state, no executed command, no workflow configuration for this role); it is left null, not substituted"})
            out[role] = {"model": None, "source": None}
            continue
        if chosen[0] == "workflow env (configured)":
            problems.append({"kind": "warning", "field": f"models.{role}", "problem": f"the {role} model comes from the workflow configuration only; the executed command and run state were not available to confirm it"})
        out[role] = {"model": chosen[1], "source": chosen[0]}
    return out


def price_schedules(cmd, env, models, problems):
    """Configured price schedules (USD per 1M tokens) per model identity, and each role's schedule. Executed command first, workflow env second (flagged)."""
    use_cmd = bool(cmd) and not cmd.get("__unparsed__")
    def get(flag, key):
        if use_cmd:
            return number(cmd.get(flag)) if flag in cmd else None
        return number(env.get(key)) if env.get(key) not in (None, "") else None
    if not use_cmd and any(env.get(k) for k in ("PRICE_INPUT", "REVIEWER_PRICE_INPUT")):
        problems.append({"kind": "warning", "field": "pricing", "problem": "prices come from the workflow configuration only; the executed command was not available to confirm them"})
    primary_model = (models.get("planner") or {}).get("model")
    schedules = {}
    primary = {"inputPer1M": get("--price-input", "PRICE_INPUT"), "cachedInputPer1M": get("--price-cached", "PRICE_CACHED"),
               "outputPer1M": get("--price-output", "PRICE_OUTPUT"), "cacheWritePer1M": get("--price-cache-write", "PRICE_CACHE_WRITE")}
    threshold = get("--long-context-threshold", "LONG_CONTEXT_THRESHOLD")
    long_in, long_out = get("--price-long-input", "PRICE_LONG_INPUT"), get("--price-long-output", "PRICE_LONG_OUTPUT")
    primary["longContext"] = {"thresholdInputTokens": threshold, "inputPer1M": long_in if long_in is not None else primary["inputPer1M"],
                              "outputPer1M": long_out if long_out is not None else primary["outputPer1M"]} if threshold is not None else None
    if primary["inputPer1M"] is not None or primary["outputPer1M"] is not None:
        schedules[primary_model or "(planner model unknown)"] = {**primary, "appliesTo": "planner model (--price-*)"}
    reviewer = {"inputPer1M": get("--reviewer-price-input", "REVIEWER_PRICE_INPUT"), "cachedInputPer1M": get("--reviewer-price-cached", "REVIEWER_PRICE_CACHED"),
                "outputPer1M": get("--reviewer-price-output", "REVIEWER_PRICE_OUTPUT"), "cacheWritePer1M": None,
                "longContext": None, "note": "no long-context tier: the configured rates apply to every request of this model"}
    reviewer_model = (models.get("reviewer") or {}).get("model")
    if reviewer["inputPer1M"] is not None or reviewer["outputPer1M"] is not None:
        if reviewer_model is None:
            problems.append({"kind": "inconsistent", "field": "pricing.reviewer", "problem": "a reviewer price schedule is configured but the reviewer model is not recorded"})
        elif reviewer_model == primary_model:
            problems.append({"kind": "inconsistent", "field": "pricing.reviewer", "problem": f"a separate reviewer price schedule is configured but the reviewer uses the planner's model {reviewer_model}"})
        else:
            schedules[reviewer_model] = {**reviewer, "appliesTo": "reviewer model (--reviewer-price-*)"}
    for sched in schedules.values():
        for k in ("inputPer1M", "outputPer1M"):
            if sched[k] is None:
                problems.append({"kind": "missing", "field": "pricing", "problem": f"{sched['appliesTo']}: {k} is not recorded"})
    by_role = {}
    for role in ROLES:
        m = (models.get(role) or {}).get("model")
        if m is None:
            by_role[role] = None
        elif m in schedules:
            by_role[role] = m
        else:
            by_role[role] = None
            if schedules:
                problems.append({"kind": "missing", "field": f"pricing.{role}", "problem": f"no price schedule is recorded for the {role} model {m}"})
    if not schedules:
        problems.append({"kind": "missing", "field": "pricing", "problem": "no price schedule is recorded (no executed command or workflow price configuration)"})
    return schedules, by_role


def role_usage(summary, schedules, by_role, problems):
    """Per-role calls, tokens and settled cost; settled cost is checked against token-based bounds at the role's own prices."""
    usage = summary.get("usage") if isinstance(summary.get("usage"), dict) else None
    calls, costs = summary.get("modelCalls") or {}, summary.get("costUsd") or {}
    if usage is None:
        problems.append({"kind": "missing", "field": "usage.tokens", "problem": "per-role token usage is not in this evidence (the job log prints calls and settled cost only); pass --run-dir with the run state for tokens"})
    out = {}
    for role in sorted(set(ROLES) | set(calls) | set(costs) | set(usage or {})):
        u = (usage or {}).get(role) or {}
        tokens = None
        if usage is not None and u:
            total_in, cached, write = (int(u.get(k) or 0) for k in ("inputTokens", "cachedInputTokens", "cacheWriteTokens"))
            tokens = {"inputTotal": total_in, "uncachedInput": total_in - cached - write, "cachedInput": cached, "cacheWrite": write, "output": int(u.get("outputTokens") or 0)}
        settled = number(u.get("costUsd")) if u else None
        settled = settled if settled is not None else number(costs.get(role))
        entry = {"model": None, "modelCalls": u.get("modelCalls", calls.get(role)) if u else calls.get(role), "tokens": tokens, "settledCostUsd": settled}
        sched = schedules.get(by_role.get(role)) if by_role.get(role) else None
        if tokens and sched and sched.get("inputPer1M") is not None and sched.get("outputPer1M") is not None and settled is not None:
            entry["costBoundsUsd"] = bounds = cost_bounds(tokens, sched)
            if settled < bounds["low"] - 1e-9:
                problems.append({"kind": "inconsistent", "field": f"usage.{role}", "problem": f"settled cost ${settled:.6f} is below the token-based minimum ${bounds['low']:.6f} at the {role} model's configured prices"})
            elif settled > bounds["high"] + 1e-9:
                problems.append({"kind": "warning", "field": f"usage.{role}", "problem": f"settled cost ${settled:.6f} exceeds the token-based maximum ${bounds['high']:.6f}; a request without usage is charged its full reservation, or the provider reported a higher cost"})
        out[role] = entry
    return out


def cost_bounds(tokens, sched):
    """Cost of the role's token totals at standard rates (low) and, where a long-context tier exists, entirely at long rates (high); per-request tier membership is not in the totals."""
    def at(input_rate, output_rate, scale):
        cached = (sched["cachedInputPer1M"] if sched.get("cachedInputPer1M") is not None else sched["inputPer1M"]) * scale
        write = (sched["cacheWritePer1M"] if sched.get("cacheWritePer1M") is not None else sched["inputPer1M"] * 1.25) * scale
        return (tokens["uncachedInput"] * input_rate + tokens["cachedInput"] * cached + tokens["cacheWrite"] * write + tokens["output"] * output_rate) / 1e6
    low = at(sched["inputPer1M"], sched["outputPer1M"], 1.0)
    lc = sched.get("longContext")
    high = at(lc["inputPer1M"], lc["outputPer1M"], lc["inputPer1M"] / sched["inputPer1M"]) if lc and sched["inputPer1M"] else low
    return {"low": round(low, 9), "high": round(max(low, high), 9)}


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
    problems = []
    models = role_models(summary.get("models"), env.get("FN_COMMAND"), env, problems)
    schedules, by_role = price_schedules(env.get("FN_COMMAND"), env, models, problems)
    usage = role_usage(summary, schedules, by_role, problems)
    for role, entry in usage.items():
        entry["model"] = (models.get(role) or {}).get("model")
        entry["priceSchedule"] = by_role.get(role)
    role_costs = [e["settledCostUsd"] for r, e in usage.items() if r in ROLES and e["settledCostUsd"] is not None]
    committed = number((summary.get("budget") or {}).get("committedUsd"))
    if role_costs and committed is not None and abs(sum(role_costs) - committed) > 1e-6:
        problems.append({"kind": "inconsistent", "field": "cost", "problem": f"per-role settled costs sum to ${sum(role_costs):.6f} but the budget guard committed ${committed:.6f}"})
    record = {
        "schema": "artifex-evidence/2",
        "task": {"specification": section(report, "Assignment"), "title": (re.search(r"^# Fusion run report: (.+)$", report, re.M) or [None, None])[1]},
        "repository": {"name": bullet(report, "Repository") or summary.get("repo"), "baseBranchLine": bullet(report, "Branch"),
                       "baseCommit": summary.get("baseCommit") or ((pr_meta or {}).get("base") or {}).get("sha")},
        "engine": {"provenance": bullet(report, "Provenance"), "candidateCommit": env.get("CANDIDATE_COMMIT"), "candidateTree": env.get("CANDIDATE_TREE"),
                   "workflowRef": env.get("WORKFLOW_REF"), "workflowCommit": env.get("WORKFLOW_COMMIT"), "thinking": env.get("THINKING")},
        "models": models,
        "pricing": {"schedulesUsdPer1M": schedules or None, "scheduleByRole": by_role, "maxCostUsd": number((env.get("FN_COMMAND") or {}).get("--max-cost-usd")) or number(env.get("MAX_COST_USD"))},
        "usageByRole": usage,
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
        "evidenceProblems": problems,
    }
    return redact(record)


def markdown(r):
    v, d, c = r["verificationAndApproval"], r["delivery"], r["cost"]
    rows = [
        ("Task", r["task"]["title"]), ("Repository", r["repository"]["name"]), ("Engine", r["engine"]["provenance"] or r["engine"]["candidateCommit"]),
        ("Candidate commit / tree", f'{r["engine"]["candidateCommit"]} / {r["engine"]["candidateTree"]}'),
        *[(f"{role.capitalize()} model", role_line(r, role)) for role in ROLES],
        ("Cost (USD)", f'{c["totalUsd"]} (by role {json.dumps(c["byRoleUsd"])}; budget {json.dumps(c["budget"])})'),
        ("Duration", r["duration"]["engineReported"]), ("Model calls", json.dumps(r["calls"]["modelCallsByRole"])), ("Tool calls", json.dumps(r["calls"]["toolCallsByRole"])),
        ("Review rounds", f'{r["review"]["rounds"]} (grace {r["review"]["graceRounds"]})'), ("Verifications passed", f'{r["tests"]["passed"]}/{r["tests"]["total"]}'),
        ("Coder turns after first review", r["correctiveCoding"]["coderTurnsAfterFirstReview"]), ("Human interventions", json.dumps(r["humanInterventions"])),
        ("Delivery", f'{d["deliveredAs"] or "none"}: {d["pr"] or "no PR"} @ {d["commit"]}'),
        ("Outcome", f'{v["deliveryOutcome"]} (engine {v["engineOutcome"]}; approved {v["approved"]}; review {v["review"]})'),
        ("Independent acceptance", "pending: filled by the independent evaluator"),
    ]
    out = ["| Field | Value |", "|---|---|"] + [f"| {k} | {str(val).replace('|', '/')} |" for k, val in rows]
    if r["evidenceProblems"]:
        out += ["", "**Missing or inconsistent evidence:**"] + [f"- {p['kind']}: {p['field']}: {p['problem']}" for p in r["evidenceProblems"]]
    if r["unresolvedFindings"]:
        out += ["", "**Unresolved at delivery:**"] + [f"- {x}" for x in r["unresolvedFindings"]]
    return "\n".join(out) + "\n"


def role_line(r, role):
    m = r["models"].get(role) or {}
    u = r["usageByRole"].get(role) or {}
    sched = (r["pricing"]["schedulesUsdPer1M"] or {}).get(r["pricing"]["scheduleByRole"].get(role) or "")
    prices = (f'in ${sched["inputPer1M"]} / cached ${sched["cachedInputPer1M"] if sched["cachedInputPer1M"] is not None else sched["inputPer1M"]} / out ${sched["outputPer1M"]} per 1M'
              + (f'; above {int(sched["longContext"]["thresholdInputTokens"])} input tokens in ${sched["longContext"]["inputPer1M"]} / out ${sched["longContext"]["outputPer1M"]}' if sched.get("longContext") else "")) if sched else "prices not recorded"
    tokens = f'; tokens {json.dumps(u["tokens"])}' if u.get("tokens") else ""
    return f'{m.get("model") or "NOT RECORDED"} ({m.get("source") or "no source"}); {prices}; calls {u.get("modelCalls")}; settled ${u.get("settledCostUsd")}{tokens}'


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    p.add_argument("--job-log")
    p.add_argument("--run-dir")
    p.add_argument("--run-meta")
    p.add_argument("--approvals")
    p.add_argument("--pr-meta", help="gh api repos/<owner>/<repo>/pulls/<n> output: base commit, head, draft and merged state")
    p.add_argument("--json")
    p.add_argument("--markdown")
    a = p.parse_args(argv)
    if not (a.job_log or a.run_dir):
        p.error("pass --job-log, --run-dir, or both")
    summary, events, report, env = from_run_dir(a.run_dir) if a.run_dir else ({}, [], "", {})
    if a.job_log:
        log_summary, log_events, log_report, env = from_job_log(a.job_log)
        # The run state is authoritative for what it holds; the job log adds the executed command, the env block and anything the state lacks.
        summary = {**log_summary, **{k: v for k, v in summary.items() if v is not None}}
        events, report = events or log_events, report or log_report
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
