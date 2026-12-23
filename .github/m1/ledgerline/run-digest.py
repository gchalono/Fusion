"""
FNXC:M1Diagnostics 2026-12-23-05:54:
Operator directive (qualification and execution efficiency): a failed M1 run must explain itself in the job log and step summary, so the operator never has to download and reconstruct the evidence artifact by hand.
Motivating incident: run 51236857612 failed at planning with an empty fn stderr; the reason, the spend and the call counts were only in the uploaded artifact, which the coordinating agent could not download.
The digest reads ONLY the evidence directory after the credential scan (exact secrets withhold everything; credential-shaped strings are redacted), and redacts credential-shaped strings again as defense in depth.
FNXC:M1Diagnostics 2026-12-23-06:17:
Integration owner's condition for #116: the digest itself must pass the existing credential scan before it reaches the step summary, the log or the artifact. The workflow now writes it into the evidence BEFORE the scan and shows only the scanned copy; this script's own redaction stays as defense in depth.
Consequence: in the live workflow the delivery verdict and REDACTIONS.json do not exist yet when the digest is written, so those two sections appear only when the script is run on downloaded evidence; the verdict is printed by its own step and the scan reports redactions as a ::warning::.
It is advisory: it never decides success. m1-verdict.py remains the only judge, and this script always exits 0 so it cannot mask or replace a verdict.
Free text (failure reasons, event messages) can contain model- or repository-influenced content, so the summary renders it HTML-escaped inside <pre>, and the workflow prints the log copy between ::stop-commands:: markers so it cannot issue workflow commands.
Usage: run-digest.py EVIDENCE_DIR [TITLE]
"""
import html, json, pathlib, re, sys

CREDENTIAL = re.compile(r"(sk-(proj-)?[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[opsu]_[A-Za-z0-9]{30,})")
MAX_TEXT = 1200
MAX_EVENTS = 12
MAX_STDERR_LINES = 30
ROLES = ("planner", "coder", "reviewer")


def clean(value, limit=MAX_TEXT) -> str:
    text = CREDENTIAL.sub("[REDACTED-CREDENTIAL-SHAPED]", str(value if value is not None else ""))
    return text if len(text) <= limit else text[: limit - 1] + "…"


def pre(value, limit=MAX_TEXT) -> str:
    return "<pre>" + html.escape(clean(value, limit)) + "</pre>"


def load(path: pathlib.Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def read(path: pathlib.Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return ""


def run_dir(ev: pathlib.Path):
    """The single non-hidden run directory, the same selection rule as the receipt step; None when absent or ambiguous."""
    runs = ev / "runs"
    dirs = sorted(p for p in runs.iterdir() if p.is_dir() and not p.name.startswith(".")) if runs.is_dir() else []
    return dirs[0] if len(dirs) == 1 else None


def usd(value) -> str:
    return f"${value:.4f}" if isinstance(value, (int, float)) else "n/a"


def digest(ev: pathlib.Path, title: str) -> str:
    out = [f"## {html.escape(title)}"]
    if (ev / "WITHHELD").is_file():
        out.append("**Evidence withheld by the credential scan.** " + pre(read(ev / "WITHHELD")))
        return "\n\n".join(out) + "\n"
    exit_code = read(ev / "fn-exit-code").strip() or "n/a"
    run = run_dir(ev)
    state = (load(run / "state.json") if run else None) or {}
    metrics = (load(run / "execution-metrics.json") if run else None) or {}
    receipt = load(ev / "m1-receipt.json") or {}
    ledger = load(ev / "ledger.json")
    rows = [
        ("fn exit code", exit_code),
        ("run", run.name if run else "(no single run directory: the engine stopped before creating one, or several exist)"),
        ("outcome / phase", f"{state.get('outcome', 'n/a')} / {state.get('phase', 'n/a')}"),
        ("completed phases", ", ".join(state.get("completedPhases") or []) or "none"),
        ("delivered commit", receipt.get("deliveredCommit") or state.get("commit") or "none"),
        ("pull request", receipt.get("pullRequestUrl") or state.get("prUrl") or "none"),
    ]
    out.append("| | |\n|---|---|\n" + "\n".join(f"| {k} | {html.escape(clean(v, 300))} |" for k, v in rows))
    if state.get("failureReason") or state.get("failureClass"):
        evidence = state.get("failureEvidence")
        out.append("### Failure\n"
                   f"class: `{clean(state.get('failureClass') or 'unclassified', 80)}`; recoverable: `{state.get('failureRecoverable')}`"
                   + (f"; evidence: `{clean(json.dumps(evidence, sort_keys=True), 300)}`" if evidence else "")
                   + "\n" + pre(state.get("failureReason")))
    budget = state.get("budget") or {}
    if budget or ledger:
        out.append("### Spend\n"
                   f"committed {usd(budget.get('committedUsd'))}, pending {usd(budget.get('pendingUsd'))} of {usd(budget.get('limitUsd'))}; "
                   f"reservations {budget.get('reservations', 'n/a')}, settled {budget.get('settled', 'n/a')}, refused {budget.get('refused', 'n/a')}"
                   + (f"; shared ledger committed {usd(ledger.get('committedUsd'))}" if isinstance(ledger, dict) and "committedUsd" in ledger else ""))
    per_role = metrics.get("perRole") or {}
    if per_role:
        lines = ["### Model usage", "| role | calls | tool calls | input (cached) | output | cost |", "|---|---|---|---|---|---|"]
        for role in ROLES:
            r = per_role.get(role) or {}
            lines.append(f"| {role} | {r.get('modelCalls', 0)} | {r.get('toolCalls', 0)} | {r.get('inputTokens', 0)} ({r.get('cachedInputTokens', 0)}) | {r.get('outputTokens', 0)} | {usd(r.get('costUsd', 0))} |")
        out.append("\n".join(lines))
    turns = state.get("turns") or []
    if turns:
        lines = ["### Turns", "| # | role | stage | wall | error | calls | in / out |", "|---|---|---|---|---|---|---|"]
        for i, t in enumerate(turns[-40:], start=max(1, len(turns) - 39)):
            lines.append(f"| {i} | {clean(t.get('role'), 20)} | {clean(t.get('stage'), 30)} | {round((t.get('wallMs') or 0) / 1000, 1)} s | {t.get('error')} | {t.get('modelCalls', 0)} | {t.get('inputTokens', 0)} / {t.get('outputTokens', 0)} |")
        out.append("\n".join(lines))
    events = [e for e in (load_line(line) for line in read(run / "events.jsonl").splitlines()) if e] if run else []
    if events:
        out.append(f"### Last {min(MAX_EVENTS, len(events))} of {len(events)} events\n"
                   + pre("\n".join(f"{e.get('at', '')} [{e.get('phase', '')}] {e.get('type', '')}{' (' + str(e['role']) + ')' if e.get('role') else ''}: {clean(e.get('message'), 400)}" for e in events[-MAX_EVENTS:]), 8000))
    stderr = [line for p in sorted(ev.glob("run-*.stderr")) for line in read(p).splitlines()]
    if not run or not state:
        out.append(f"### fn stderr (last {MAX_STDERR_LINES} lines)\n" + pre("\n".join(stderr[-MAX_STDERR_LINES:]) or "(empty)", 6000))
    verdict = read(ev / "delivery-verdict.txt").strip()
    if verdict:
        out.append("### Delivery verdict\n" + pre(verdict, 2000))
    if (ev / "REDACTIONS.json").is_file():
        out.append("Credential-shaped strings were redacted in the evidence (REDACTIONS.json).")
    return "\n\n".join(out) + "\n"


def load_line(line: str):
    try:
        value = json.loads(line)
        return value if isinstance(value, dict) else None
    except ValueError:
        return None


def main(argv) -> int:
    ev = pathlib.Path(argv[1])
    title = argv[2] if len(argv) > 2 else "M1 run digest"
    try:
        sys.stdout.write(digest(ev, title))
    except Exception as error:  # Advisory only: a digest failure must never change the job result.
        sys.stdout.write(f"## {html.escape(title)}\n\ndigest unavailable: {html.escape(clean(repr(error), 300))}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
