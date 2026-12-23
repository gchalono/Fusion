// FNXC:M1BehaviorChecks 2026-12-23-01:18:
// Shared probe prelude, inlined into each operator probe by build-scope.py (a probe is one self-contained private program).
// Starts the candidate exactly as the public SPEC defines: `npm start` -> package.json scripts.start of the form `node <file>`, PORT on a random free loopback port (a hardcoded port fails), DATA_FILE in the private writable /tmp (the checkout is read-only).
// The server's stdio is discarded: the engine compares the probe's combined stdout+stderr byte-for-byte with the operator's expected line.
// Every failure path prints a verdict line and exits 0; a non-zero exit would make the observation inconclusive instead of a failure.
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { createServer, connect } from "node:net";
import { request } from "node:http";
import { join, normalize } from "node:path";

const say = (line) => { process.stdout.write(line + "\n"); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = createServer(); s.unref(); s.on("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
function startCommand() {
  let pkg;
  try { pkg = JSON.parse(readFileSync("package.json", "utf8")); } catch { return { verdict: "no-app" }; }
  const m = /^node\s+(?:\.\/)?([A-Za-z0-9._\/-]+\.(?:js|mjs|cjs))$/.exec(String(pkg?.scripts?.start ?? "").trim());
  if (!m || normalize(m[1]).startsWith("..")) return { verdict: "no-start-script" };
  return { file: m[1] };
}
async function waitForPort(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ok = await new Promise((r) => { const c = connect(port, "127.0.0.1"); c.on("connect", () => { c.destroy(); r(true); }); c.on("error", () => r(false)); });
    if (ok) return true;
    await sleep(50);
  }
  return false;
}
export async function withServer(fn) {
  const cmd = startCommand();
  if (cmd.verdict) return say(cmd.verdict);
  const port = await freePort();
  const dir = mkdtempSync(join("/tmp", "ledgerline-"));
  const child = spawn(process.execPath, [cmd.file], { cwd: process.cwd(), stdio: "ignore",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, PORT: String(port), DATA_FILE: join(dir, "data.json") } });
  let exited = false; child.on("exit", () => { exited = true; });
  try {
    if (!(await waitForPort(port, 6000)) || exited) return say("no-server");
    const call = (method, path, { body, headers = {} } = {}) => new Promise((resolve) => {
      const data = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      const req = request({ host: "127.0.0.1", port, method, path, timeout: 3000,
        headers: { ...(data ? { "content-type": "application/json", "content-length": data.length } : {}), ...headers } }, (res) => {
        const chunks = []; let size = 0;
        res.on("data", (c) => { size += c.length; if (size <= 262144) chunks.push(c); });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8"); let json;
          try { json = JSON.parse(text); } catch { json = undefined; }
          resolve({ status: res.statusCode, text, json });
        });
        res.on("error", () => resolve({ status: 0, text: "", json: undefined }));
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => resolve({ status: 0, text: "", json: undefined }));
      if (data) req.write(data);
      req.end();
    });
    await fn(call);
  } catch {
    say("probe-error");
  } finally {
    child.kill("SIGKILL");
  }
}
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const keysAre = (v, keys) => isObj(v) && Object.keys(v).sort().join(",") === [...keys].sort().join(",");
export const errorShape = (r) => keysAre(r.json, ["error"]) && keysAre(r.json.error, ["code", "message"]) &&
  typeof r.json.error.code === "string" && typeof r.json.error.message === "string";
