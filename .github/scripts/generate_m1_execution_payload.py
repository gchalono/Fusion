#!/usr/bin/env python3
"""Generate the candidate-visible M1 task and scope binding deterministically."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def generate(spec_path: Path, scope_path: Path, output_path: Path,
             expected_spec_sha256: str, expected_scope_sha256: str) -> dict[str, str | int]:
    spec = spec_path.read_bytes()
    scope_bytes = scope_path.read_bytes()
    if sha256(spec) != expected_spec_sha256:
        raise ValueError("SPEC SHA256 mismatch")
    if sha256(scope_bytes) != expected_scope_sha256:
        raise ValueError("source-scope SHA256 mismatch")
    scope = json.loads(scope_bytes)
    if scope.get("task", "").encode() != spec:
        raise ValueError("scope task differs from verbatim SPEC.md")
    changes = scope.get("changes")
    if not isinstance(changes, dict) or not changes or any(v != "A" for v in changes.values()):
        raise ValueError("scope changes must be a non-empty map of additions")

    paths = sorted(changes)
    marker = b"\n\n## Operator-authorized permitted files\n\n"
    section = marker + b"You may create only these repository paths; this list is generated from and exactly matches the enforced source-scope allowlist.\n\n"
    section += b"".join(("- " + path + "\n").encode() for path in paths)
    payload = spec + section
    output_path.write_bytes(payload)

    effective = dict(scope)
    effective["task"] = payload.decode("utf-8")
    effective_path = Path(str(output_path) + ".scope.json")
    effective_path.write_text(json.dumps(effective, ensure_ascii=False, indent=2) + chr(10), encoding="utf-8")
    if any(effective[key] != scope[key] for key in scope if key != "task"):
        raise ValueError("non-task scope field changed")
    if payload[:len(spec)] != spec:
        raise ValueError("spec prefix was modified")
    suffix = payload[len(spec):]
    communicated = [line[2:].decode() for line in suffix.splitlines() if line.startswith(b"- ")]
    if communicated != paths:
        raise ValueError("communicated paths differ from enforced scope")
    return {
        "spec_sha256": sha256(spec),
        "execution_payload_sha256": sha256(payload),
        "source_scope_sha256": sha256(scope_bytes),
        "effective_scope_sha256": sha256(effective_path.read_bytes()),
        "permitted_paths": len(paths),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("spec", type=Path)
    parser.add_argument("source_scope", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("spec_sha256")
    parser.add_argument("source_scope_sha256")
    args = parser.parse_args()
    for key, value in generate(args.spec, args.source_scope, args.output, args.spec_sha256, args.source_scope_sha256).items():
        print(f"{key}={value}")


if __name__ == "__main__":
    main()
