"""Pre-upload credential scan for the spec-only smoke evidence.

FNXC:SpecOnlySmoke 2026-12-24-11:00:
Operator directive after live run 51557681503 (DealSpec#23 comment 8030217447): no smoke evidence is published unless it has been scanned for credentials first.
Scope is exactly what the workflow uploads: every regular file under ev/, and the RUNS_ROOT upload globs below (the run's repo checkout is never uploaded and is not scanned).
An exact configured secret value deletes the file that holds it. A credential-shaped string (OpenAI or GitHub token form) is redacted in place, and the pre-redaction sha256 goes to ev/REDACTIONS.json.
Any hit of either kind deletes ev/exchanges.json and exits 3, so the restricted exchanges upload, which requires this scan to succeed, never runs on a hit.
FNXC:SpecOnlySmoke 2026-12-24-11:03: exit 0 (clean) and 3 (hit, handled) are the only codes that mean every file was scanned; the workflow publishes the candidate artifact only on those, so a scanner crash (any other code) uploads nothing unscanned (M1 lane review, DealSpec#23 8030662305).
The log and ev/WITHHELD name files and counts only, never matched text.

Usage: scan-evidence.py <secret-values-file> <ev-dir> <runs-root>
"""
import hashlib
import json
import pathlib
import re
import sys

RUN_UPLOAD_GLOBS = (
    "candidate.json", "candidate.patch", "candidate-*.patch", "state.json", "events.jsonl",
    "report.md", "provenance.json", "verify-*.log", "clean-verify.log",
)
SCAN_HIT = 3
SHAPED = re.compile(rb"(sk-(proj-)?[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[opsu]_[A-Za-z0-9]{30,})")


def files_to_scan(ev: pathlib.Path, runs: pathlib.Path) -> list[pathlib.Path]:
    found = set()
    if ev.is_dir():
        found.update(p for p in ev.rglob("*") if p.is_file() and not p.is_symlink())
    if runs.is_dir():
        for run in (d for d in runs.iterdir() if d.is_dir() and not d.is_symlink()):
            for pattern in RUN_UPLOAD_GLOBS:
                found.update(p for p in run.glob(pattern) if p.is_file() and not p.is_symlink())
    return sorted(found)


def main(secrets_file: str, ev_dir: str, runs_root: str) -> int:
    ev, runs = pathlib.Path(ev_dir), pathlib.Path(runs_root)
    secret_path = pathlib.Path(secrets_file)
    secrets = [s for s in (secret_path.read_bytes().splitlines() if secret_path.is_file() else []) if s.strip()]
    # A run whose reviewer uses another model also writes ev/exchanges.<model>.json; every recording is restricted the same way.
    recordings = set(ev.glob("exchanges*.json"))
    withheld, redactions = [], []

    def label(p: pathlib.Path) -> str:
        for root, name in ((ev, "ev"), (runs, "runs")):
            try:
                return f"{name}/{p.relative_to(root)}"
            except ValueError:
                pass
        return p.name

    for f in files_to_scan(ev, runs):
        data = f.read_bytes()
        if any(s in data for s in secrets):
            f.unlink()
            withheld.append({"file": label(f), "reason": "configured secret value"})
            continue
        new, n = SHAPED.subn(b"[REDACTED-CREDENTIAL-SHAPED]", data)
        if not n:
            continue
        if f in recordings:
            f.unlink()
            withheld.append({"file": label(f), "reason": f"{n} credential-shaped string(s)"})
            continue
        redactions.append({"file": label(f), "matches": n, "sha256BeforeRedaction": hashlib.sha256(data).hexdigest()})
        f.write_bytes(new)

    hit = bool(withheld or redactions)
    for exchanges in sorted(recordings):
        if hit and exchanges.exists():
            exchanges.unlink()
            withheld.append({"file": label(exchanges), "reason": "withheld because the evidence contained a credential hit"})
    ev.mkdir(parents=True, exist_ok=True)
    if redactions:
        (ev / "REDACTIONS.json").write_text(json.dumps(redactions, indent=2) + "\n")
    if withheld:
        (ev / "WITHHELD").write_text(json.dumps(withheld, indent=2) + "\n")
    if not hit:
        print("evidence scan: no credential values or credential-shaped strings")
        return 0
    print("::error::credential scan hit; exchanges.json withheld: " + json.dumps({"withheld": withheld, "redacted": redactions}))
    return SCAN_HIT


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: scan-evidence.py <secret-values-file> <ev-dir> <runs-root>")
    sys.exit(main(*sys.argv[1:]))
