// Mirrors observeBehavior's judging order (base controls -> reference vs cases -> candidate cases -> generated inputs) without the OS sandbox.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
const { behavioralContract, propertyInputs } = await import(process.env.ENGINE_BEHAVIOR_EVIDENCE!);
const [scopeFile, baseDir, ...cands] = process.argv.slice(2);
const scope = JSON.parse(readFileSync(scopeFile, "utf8"));
const checks = behavioralContract(scope);
const work = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "judge-"));
const run = (probe: string, cwd: string, argv: string[]) => {
  try { return execFileSync(process.execPath, ["--no-warnings", probe, ...argv], { cwd, env: { PATH: "/usr/bin:/bin" }, timeout: 15000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e: any) { return "INCONCLUSIVE(" + (e.status ?? e.signal) + "):" + (e.stdout ?? ""); }
};
const ref = (file: string, argv: string[]) => execFileSync("/usr/bin/python3", ["-I", "-S", "-B", file, ...argv], { encoding: "utf8" });
const secret = randomBytes(32).toString("hex"), tree = randomBytes(20).toString("hex");
checks.forEach((c, k) => {
  const probe = join(work, `probe-${k}.mjs`), reference = join(work, `reference-${k}.py`);
  writeFileSync(probe, c.probe!.source); writeFileSync(reference, c.property!.reference);
  const label = c.criterion.slice(0, 40);
  for (const t of c.cases) { const b = run(probe, baseDir, t.argv); if (b !== t.before) throw new Error(`${label}: base control ${JSON.stringify(b)} != ${JSON.stringify(t.before)}`); }
  for (const t of c.cases) if (ref(reference, t.argv) !== t.expected) throw new Error(`${label}: reference disagrees`);
  const gen = propertyInputs(c.property!, "policy-digest-local", tree, c.criterion, secret);
  for (const cand of cands) {
    let verdict = "PASS";
    for (const t of c.cases) { const o = run(probe, cand, t.argv); if (o !== t.expected) { verdict = `FAIL case ${JSON.stringify(t.argv)} -> ${o.trim()}`; break; } }
    if (verdict === "PASS") for (const a of gen) { const o = run(probe, cand, a), e = ref(reference, a); if (o !== e) { verdict = `FAIL generated ${JSON.stringify(a)} -> ${o.trim()} (want ${e.trim()})`; break; } }
    console.log(`[check ${k + 1}] ${cand.split("/").pop()!.padEnd(18)} ${verdict.slice(0, 150)}`);
  }
});
