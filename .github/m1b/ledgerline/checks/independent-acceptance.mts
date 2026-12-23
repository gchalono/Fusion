/*
FNXC:M1BIndependentAcceptance 2026-12-23-07:58:
Operator directive (M1-B): passing the original three operator probes is insufficient; the delivered application must also pass independent black-box acceptance that the coding and review agents never see.
Runs checks/independent/ledgerline-blackbox.probe.mjs once against the DELIVERED pull-request head, inside the candidate engine's real OS sandbox (bwrap with limits, loopback network only, read-only checkout, private /tmp), in the credential-free acceptance job.
The verdict is computed here from REQUIRED, not from the probe: every required id must be reported and pass, so a candidate that crashes the probe, or a probe edit that drops a check, fails.
Output: independent-acceptance.json (schema fusion-m1b-independent-acceptance-v1: commit, tree, probeSha256, verdict, results, missing, failed).
Usage (from packages/engine of the candidate): tsx independent-acceptance.mts <delivered-checkout> <delivered-commit> <delivered-tree|-> <scratch-dir> <out.json>
*/
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, cpSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const engine = resolve("src/autonomous-run");
const { commandSandbox, runSandboxed } = await import(join(engine, "sandbox.ts"));
const { prepareNodeRuntime } = await import(join(engine, "runtimes.ts"));
const { behaviorProbeCommand } = await import(join(engine, "behavior-runtime.ts"));

/** Every check the delivered application must pass; mirrors the probe's ids, defects confirmed in M1 run 51277139284 marked. */
export const REQUIRED = [
  "start-script", "server-starts", "health", "index-html", "unknown-route-404", "invalid-json-400",
  "body-over-64kb-413", // M1 #5 defect: connection reset instead of 413
  "body-under-64kb-accepted",
  "register-201-no-secret", "register-bad-email-400", "register-short-password-400", "register-duplicate-409", "login-wrong-401", "login-token",
  "expenses-missing-token-401", "expenses-forged-token-401", "summary-missing-token-401",
  // M1 #5 defect: a JSON null body crashed the server process
  ...["null", "[]", "42", "\"text\""].flatMap((raw) => [`register-body-${raw}-400`, `login-body-${raw}-4xx`, `create-body-${raw}-400`]),
  "create-201-unwrapped",
  ...["fractional", "zero", "negative", "string-amount", "impossible-day", "other-format", "blank-category", "long-category", "long-note"].map((n) => `create-invalid-${n}-400`),
  "create-boundary-201", "list-exact-shape", "list-sorted-date-desc", "list-own-only", "list-filters-combine", "list-pagination",
  "get-own-200", "patch-200-full-object", "patch-invalid-400-unchanged", "patch-body-null-400",
  "other-user-GET-404", "other-user-PATCH-404", "other-user-DELETE-404", "nonexistent-404",
  "patch-cannot-change-id-or-owner", // M1 #5 defect: PATCH re-assigned id and owner
  "delete-204-then-404", "summary-exact", "summary-month-13-400", "parallel-creates-unique", "parallel-no-lost-writes",
  "data-file-written", "password-not-plaintext", "restart-login", "restart-modification-persists", "restart-parallel-persist",
  "data-file-default", // SPEC default ./data.json
  "npm-test-first-run", "npm-test-repeatable", // M1 #5 defect: fixed /tmp paths made the second `npm test` fail
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [deliveredDir, commit, treeArg, scratch, outFile] = process.argv.slice(2);
  const tree = treeArg === "-" ? null : treeArg;
  if (tree !== null && !/^[0-9a-f]{40}$/.test(tree ?? "")) throw new Error("delivered tree must be a full SHA or -");
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("delivered commit must be a full SHA");
  const probeSource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "independent", "ledgerline-blackbox.probe.mjs"), "utf8");
  const sandbox = await commandSandbox();
  if (sandbox.kind !== "bwrap" || !sandbox.limits) throw new Error("sandbox is not bwrap with limits; refusing");
  mkdirSync(scratch, { recursive: true });
  const { runtime, problems } = await prepareNodeRuntime({ dir: join(scratch, "runtime") });
  if (!runtime) throw new Error("no approved sandbox Node runtime: " + problems.join("; "));
  const cand = mkdtempSync(join(scratch, "delivered-"));
  cpSync(deliveredDir, cand, { recursive: true });
  const probeRoot = mkdtempSync(join(scratch, "independent-"));
  const probe = join(probeRoot, "probe.mjs");
  writeFileSync(probe, probeSource, { mode: 0o400 });
  const r = await runSandboxed(sandbox, behaviorProbeCommand("node", probe, [], undefined, join(runtime.bin, "node")),
    { cwd: cand, writable: [cand], readOnlyWorkspace: true, readOnly: [probeRoot], network: "loopback", runtime }, { maxOutputChars: 262144, timeoutMs: 600_000 });
  const line = r.output.split("\n").reverse().find((l: string) => l.startsWith("M1B_RESULT "));
  let results: { id: string; ok: boolean; detail: string }[] = [];
  try { results = line ? JSON.parse(line.slice("M1B_RESULT ".length)).results : []; } catch { results = []; }
  const byId = new Map(results.map((x) => [x.id, x]));
  const missing = REQUIRED.filter((id) => !byId.has(id));
  const failed = results.filter((x) => !x.ok).map((x) => x.id);
  const passed = r.exitCode === 0 && !r.timedOut && missing.length === 0 && failed.length === 0 && REQUIRED.every((id) => byId.get(id)?.ok === true);
  writeFileSync(outFile, JSON.stringify({
    schema: "fusion-m1b-independent-acceptance-v1", kind: "independent black-box acceptance (never shown to the coding or review agents)",
    commit, tree, probeSha256: createHash("sha256").update(probeSource).digest("hex"), required: REQUIRED.length,
    exitCode: r.exitCode, timedOut: Boolean(r.timedOut), verdict: passed ? "pass" : "fail", missing, failed, results,
    outputTail: line ? undefined : r.output.slice(-4000),
  }, null, 2) + "\n");
  for (const x of results) console.log(`${x.ok ? "ok  " : "FAIL"} ${x.id}${x.ok ? "" : " -- " + x.detail}`);
  if (missing.length) console.log(`missing: ${missing.join(", ")}`);
  if (!passed) { console.error(`independent acceptance FAILED: ${failed.length} failed, ${missing.length} missing, exit=${r.exitCode} timedOut=${Boolean(r.timedOut)}`); process.exit(1); }
  console.log(`independent acceptance passed: ${REQUIRED.length} required checks on ${commit}`);
}
