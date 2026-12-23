"""
FNXC:M1LiveRun 2026-12-23-00:59:
Builds the candidate execution payload (SPEC.md bytes + generated permitted-files section) and the effective source scope whose task is that payload.
Shared by the credential-free build job and the protected m1-run job, so a payload bug surfaces before any approval gate.
`fn run --task-file` stores the file text after String.prototype.trim() (packages/cli/src/commands/run.ts), and assertScope compares scope.task to that stored text exactly.
The payload therefore ends without a trailing newline and must already equal its own trim, so the file bytes, the stored task and the effective scope task are one string.
Usage: make-execution-payload.py SPEC.md source-scope.json OUT.md SPEC_SHA256 SCOPE_SHA256
"""
import hashlib, json, pathlib, sys

spec_path, scope_path, out = (pathlib.Path(a) for a in sys.argv[1:4])
expected_spec, expected_scope = sys.argv[4], sys.argv[5]
spec = spec_path.read_bytes(); scope_bytes = scope_path.read_bytes()
if hashlib.sha256(spec).hexdigest() != expected_spec: sys.exit("SPEC SHA256 mismatch")
if hashlib.sha256(scope_bytes).hexdigest() != expected_scope: sys.exit("source-scope SHA256 mismatch")
scope = json.loads(scope_bytes)
if scope.get("task", "").encode() != spec: sys.exit("scope task differs from verbatim SPEC.md")
changes = scope.get("changes")
if not isinstance(changes, dict) or not changes or any(v != "A" for v in changes.values()): sys.exit("scope changes must be a non-empty map of additions")
paths = sorted(changes)
section = b"\n\n## Operator-authorized permitted files\n\n"
section += b"You may create only these repository paths; this list is generated from and exactly matches the enforced source-scope allowlist.\n\n"
section += b"\n".join(("- " + p).encode() for p in paths)
payload = spec + section
text = payload.decode("utf-8")
# JS trim() and Python strip() agree on ASCII whitespace; the payload starts with SPEC's "# " heading and ends with a path character.
if text != text.strip(): sys.exit("payload is not trim-stable; fn run would store a different task than the effective scope")
if payload[:len(spec)] != spec: sys.exit("spec prefix was modified")
communicated = [line[2:].decode() for line in payload[len(spec):].splitlines() if line.startswith(b"- ")]
if communicated != paths: sys.exit("communicated paths differ from enforced scope")
out.write_bytes(payload)
effective = dict(scope); effective["task"] = text
if any(effective[k] != scope[k] for k in scope if k != "task"): sys.exit("non-task scope field changed")
pathlib.Path(str(out) + ".scope.json").write_text(json.dumps(effective, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("spec_sha256=" + hashlib.sha256(spec).hexdigest())
print("execution_payload_sha256=" + hashlib.sha256(payload).hexdigest())
print("source_scope_sha256=" + hashlib.sha256(scope_bytes).hexdigest())
print("permitted_paths=" + str(len(paths)))
print("behavioral_checks=" + str(len(scope.get("checks") or [])))
