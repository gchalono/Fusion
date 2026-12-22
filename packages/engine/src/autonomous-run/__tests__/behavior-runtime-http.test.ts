import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behaviorCommand } from "../behavior-runtime.js";

const code = `
import http from "node:http";
const n = Number(process.argv[2]);
const app = http.createServer((req,res) => {
  if (req.method !== "GET" || req.url !== "/double?n=" + n) {
    res.writeHead(404); res.end("not found"); return;
  }
  res.setHeader("content-type","application/json");
  res.end(JSON.stringify({result:n*2}));
});
app.listen(0, "127.0.0.1", async () => {
  try {
    const {port} = app.address();
    const response = await fetch("http://127.0.0.1:" + port + "/double?n=" + n);
    console.log(JSON.stringify(await response.json()));
  } finally { app.close(); }
});
`;
function observe(input: string, script: string): string {
  const dir = mkdtempSync(join(tmpdir(), "fusion-behavior-http-"));
  writeFileSync(join(dir, "api.mjs"), script);
  return execFileSync("/bin/sh", ["-c", behaviorCommand("node", "api.mjs", [input], undefined, process.execPath)], { cwd: dir, encoding: "utf8" }).trim();
}
describe("self-contained Node HTTP operator check (offline)", () => {
  it("can exercise an API using private loopback, varying independent inputs", () => {
    expect(observe("7", code)).toBe('{"result":14}');
    expect(observe("-13", code)).toBe('{"result":-26}');
  });
  it("detects a hardcoded response using an independent generated input", () => {
    const hardcoded = code.replace("n*2", "14");
    expect(observe("7", hardcoded)).toBe(observe("7", code));
    expect(observe("-13", hardcoded)).not.toBe(observe("-13", code));
  });
  it("does not need external network or a second backend process", () => {
    expect(observe("0", code)).toBe('{"result":0}');
  });
});
