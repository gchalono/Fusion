import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const controls = resolve(root, "controls");
const required = JSON.parse(readFileSync(resolve(root, "required-checks.json"), "utf8"));
const probe = resolve(root, "ledgerline-blackbox.probe.mjs");
const scratch = process.argv[2] ?? "/tmp/fusion-m1-acceptance-controls";
mkdirSync(scratch, { recursive: true });
const cases = [
  { id: "corrected-reference", dir: resolve(controls, "corrected"), commit: "1111111111111111111111111111111111111111", pass: true },
  { id: "exact-m1a-delivery", dir: resolve(controls, "defective-m1a-9d7d0d3"), commit: "9d7d0d3229d734f6a47e617a6933b630fc7f3420", pass: false, failures: ["summary-exact", "unexpected-patch-fields-rejected-or-stripped", "body-over-64kb-413"] },
  { id: "historical-defective-control", dir: resolve(controls, "defective-51277139284"), commit: "4444444444444444444444444444444444444444", pass: false, failures: ["patch-cannot-change-id-or-owner", "unexpected-patch-fields-rejected-or-stripped", "body-over-64kb-413"] },
  { id: "hardcoded-summary-control", dir: resolve(controls, "hardcoded-summary"), commit: "5555555555555555555555555555555555555555", pass: false, failures: ["summary-exact"] },
];

let failed = false;
for (const c of cases) {
  const proc = spawnSync(process.execPath, [probe, c.dir, c.commit, "-", scratch, `${c.id}.json`], {
    cwd: c.dir, encoding: "utf8", timeout: 180_000, maxBuffer: 16 << 20,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", CI: "1" },
  });
  const line = (proc.stdout ?? "").split("\n").find((x) => x.startsWith("M1B_RESULT "));
  let results = [];
  try { results = line ? JSON.parse(line.slice("M1B_RESULT ".length)).results : []; } catch {}
  const byId = new Map(results.map((x) => [x.id, x]));
  const missing = required.filter((id) => !byId.has(id));
  const failedIds = required.filter((id) => byId.has(id) && !byId.get(id).ok);
  const allPass = proc.status === 0 && missing.length === 0 && failedIds.length === 0;
  const expectedFailuresPresent = (c.failures ?? []).every((id) => failedIds.includes(id));
  const ok = c.pass ? allPass : !allPass && expectedFailuresPresent;
  writeFileSync(join(scratch, `${c.id}-summary.json`), JSON.stringify({
    control: c.id, controlCommit: c.commit, suiteSize: required.length,
    observedResults: results.length, missing, failed: failedIds,
    expectedFailuresPresent, verdict: ok ? "pass" : "fail",
  }, null, 2) + "\n");
  console.log(`${ok ? "PASS" : "FAIL"} ${c.id}: required=${required.length}; observed=${results.length}; failed=${failedIds.length}; missing=${missing.length}; expected-failures=${expectedFailuresPresent}`);
  if (!ok) {
    console.error(`  probe exit=${proc.status} signal=${proc.signal}; observed failures=${failedIds.join(",")}; missing=${missing.join(",")}`);
    if (proc.error) console.error(`  runner error=${proc.error.message}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
