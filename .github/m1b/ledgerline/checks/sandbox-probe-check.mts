/*
FNXC:M1BehaviorChecks 2026-12-23-01:24:
Credential-free pre-approval proof that the three operator probes run inside the candidate engine's real OS sandbox, launched exactly as observeBehavior launches them
(behaviorProbeCommand with the controller Node runtime, read-only checkout as cwd, network "loopback", private /tmp, probe directory mounted read-only, 15 s timeout, exit 0 and <= 4096 chars required).
Without it, a probe that cannot serve or reach loopback would first fail at approval, after paid planning and coding, as an inconclusive observation.
Runs each check's fixed cases on the empty base (must equal `before`) and on the SPEC-following test fixture (must equal `expected`).
Usage (from packages/engine of the candidate): tsx sandbox-probe-check.mts <source-scope.json> <fixture-dir> <scratch-dir>
*/
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
const engine = resolve("src/autonomous-run");
const { commandSandbox, runSandboxed } = await import(join(engine, "sandbox.ts"));
const { prepareNodeRuntime } = await import(join(engine, "runtimes.ts"));
const { behaviorProbeCommand, probeFilename } = await import(join(engine, "behavior-runtime.ts"));
const { behavioralContract } = await import(join(engine, "behavior-evidence.ts"));
const [scopeFile, fixtureDir, scratch] = process.argv.slice(2);
const checks = behavioralContract(JSON.parse(readFileSync(scopeFile, "utf8")));
const sandbox = await commandSandbox();
if (sandbox.kind !== "bwrap" || !sandbox.limits) throw new Error("sandbox is not bwrap with limits; refusing");
mkdirSync(scratch, { recursive: true });
const { runtime, problems } = await prepareNodeRuntime({ dir: join(scratch, "runtime") });
if (!runtime) throw new Error("no approved sandbox Node runtime: " + problems.join("; "));
const base = mkdtempSync(join(scratch, "base-")), cand = mkdtempSync(join(scratch, "fixture-"));
cpSync(fixtureDir, cand, { recursive: true });
let failed = 0;
for (const [k, check] of checks.entries()) {
  const probeRoot = mkdtempSync(join(scratch, `probe-${k}-`));
  const probe = join(probeRoot, probeFilename(check.probe.runtime));
  writeFileSync(probe, check.probe.source, { mode: 0o400 });
  for (const t of check.cases) for (const [label, cwd, want] of [["base", base, t.before], ["fixture", cand, t.expected]] as const) {
    const r = await runSandboxed(sandbox, behaviorProbeCommand(check.probe.runtime, probe, t.argv, undefined, join(runtime.bin, "node")),
      { cwd, writable: [cwd], readOnlyWorkspace: true, readOnly: [probeRoot], network: "loopback", runtime }, { maxOutputChars: 8192, timeoutMs: 15000 });
    const ok = r.exitCode === 0 && !r.timedOut && r.output === want;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} check ${k + 1} ${label} ${JSON.stringify(t.argv)} exit=${r.exitCode} ${r.timedOut ? "timeout " : ""}${JSON.stringify(r.output.slice(0, 200))}`);
  }
}
if (failed) { console.error(`${failed} sandboxed probe observation(s) did not match`); process.exit(1); }
console.log("sandboxed probes: every case reproduced on the empty base and the SPEC-following fixture");
