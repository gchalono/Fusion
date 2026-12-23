/*
FNXC:M1LiveRun 2026-12-23-02:38:
Operator directive (M1 final remediation): a successful workflow requires affirmative behavioral acceptance evidence, not just command completion.
Credential-free behavioral acceptance of the DELIVERED pull-request head, run after delivery in a job without secrets.
Uses the operator's three SPEC-derived probes from the pinned source scope, inside the candidate engine's real OS sandbox, launched as observeBehavior launches them.
- Every check's reference must reproduce its fixed cases (trusted reference sanity).
- Every fixed case on the delivered checkout must equal `expected`.
- `property.count` generated inputs per check, drawn with a fresh random secret created now (after the model finished, so it cannot be anticipated), must equal the trusted reference's output.
Any mismatch, timeout, non-zero exit or missing observation fails. This is supervised evidence from operator-controlled checks, not independent acceptance.
Output: behavioral-acceptance.json in the contract m1-verdict.py checks (schema fusion-m1-behavioral-acceptance-v1: commit, tree, probes[{id, criterion, verdict}], verdict, observations).
Usage (from packages/engine of the candidate): tsx acceptance.mts <source-scope.json> <delivered-checkout> <delivered-commit> <delivered-tree|-> <scratch-dir> <out.json>
*/
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, cpSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
const engine = resolve("src/autonomous-run");
const { commandSandbox, runSandboxed } = await import(join(engine, "sandbox.ts"));
const { prepareNodeRuntime } = await import(join(engine, "runtimes.ts"));
const { behaviorProbeCommand, probeFilename } = await import(join(engine, "behavior-runtime.ts"));
const { behavioralContract, propertyInputs } = await import(join(engine, "behavior-evidence.ts"));
const [scopeFile, deliveredDir, commit, treeArg, scratch, outFile] = process.argv.slice(2);
const tree = treeArg === "-" ? null : treeArg;
if (tree !== null && !/^[0-9a-f]{40}$/.test(tree)) throw new Error("delivered tree must be a full SHA or -");
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("delivered commit must be a full SHA");
const scopeText = readFileSync(scopeFile, "utf8");
const checks = behavioralContract(JSON.parse(scopeText));
const sandbox = await commandSandbox();
if (sandbox.kind !== "bwrap" || !sandbox.limits) throw new Error("sandbox is not bwrap with limits; refusing");
mkdirSync(scratch, { recursive: true });
const { runtime, problems } = await prepareNodeRuntime({ dir: join(scratch, "runtime") });
if (!runtime) throw new Error("no approved sandbox Node runtime: " + problems.join("; "));
const cand = mkdtempSync(join(scratch, "delivered-"));
cpSync(deliveredDir, cand, { recursive: true });
const secret = randomBytes(32).toString("hex");
const policy = createHash("sha256").update(scopeText).digest("hex");
const observations: { check: number; criterion: string; kind: "case" | "generated"; argv: string[]; expected: string; actual: string; exitCode: number | null; timedOut: boolean; ok: boolean }[] = [];
for (const [k, check] of checks.entries()) {
  const probeRoot = mkdtempSync(join(scratch, `probe-${k}-`));
  const probe = join(probeRoot, probeFilename(check.probe.runtime));
  writeFileSync(probe, check.probe.source, { mode: 0o400 });
  const reference = join(probeRoot, "reference.py");
  writeFileSync(reference, check.property.reference, { mode: 0o400 });
  const ref = (argv: string[]) => execFileSync("/usr/bin/python3", ["-I", "-S", "-B", reference, ...argv], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  for (const t of check.cases) if (ref(t.argv) !== t.expected) throw new Error(`check ${k + 1}: trusted reference does not reproduce case ${JSON.stringify(t.argv)}`);
  const inputs: ["case" | "generated", string[], string][] = [
    ...check.cases.map(t => ["case", t.argv, t.expected] as ["case", string[], string]),
    ...propertyInputs(check.property, policy, commit, check.criterion, secret).map(a => ["generated", a, ref(a)] as ["generated", string[], string]),
  ];
  for (const [kind, argv, expected] of inputs) {
    const r = await runSandboxed(sandbox, behaviorProbeCommand(check.probe.runtime, probe, argv, undefined, join(runtime.bin, "node")),
      { cwd: cand, writable: [cand], readOnlyWorkspace: true, readOnly: [probeRoot], network: "loopback", runtime }, { maxOutputChars: 8192, timeoutMs: 15000 });
    const ok = r.exitCode === 0 && !r.timedOut && r.output === expected;
    observations.push({ check: k + 1, criterion: check.criterion, kind, argv, expected, actual: r.output, exitCode: r.exitCode, timedOut: Boolean(r.timedOut), ok });
    console.log(`${ok ? "ok  " : "FAIL"} check ${k + 1} ${kind} ${JSON.stringify(argv)} exit=${r.exitCode} ${JSON.stringify(r.output.slice(0, 160))}${ok ? "" : " want " + JSON.stringify(expected.slice(0, 160))}`);
  }
}
const failed = observations.filter(o => !o.ok).length;
const probes = checks.map((c, k) => {
  const mine = observations.filter(o => o.check === k + 1);
  return { id: `check-${k + 1}`, criterion: c.criterion, observations: mine.length, failed: mine.filter(o => !o.ok).length, verdict: mine.length >= 2 && mine.every(o => o.ok) ? "pass" : "fail" };
});
const passed = failed === 0 && probes.every(p => p.verdict === "pass");
// Only the secret's digest is published: the generated inputs themselves are recorded per observation, the secret that drew them is not.
writeFileSync(outFile, JSON.stringify({ schema: "fusion-m1-behavioral-acceptance-v1", kind: "supervised operator-check acceptance; not independent acceptance", commit, tree,
  scopeSha256: policy, secretSha256: createHash("sha256").update(secret).digest("hex"), verdict: passed ? "pass" : "fail", probes, observations }, null, 2) + "\n");
if (!passed) { console.error(`behavioral acceptance FAILED: ${failed} observation(s) did not match`); process.exit(1); }
console.log(`behavioral acceptance passed: ${observations.length} sandboxed observations on ${commit}`);
