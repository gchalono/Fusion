// FNXC:M1BehaviorChecks 2026-12-23-01:18:
// SPEC "Public routes": GET /health returns 200 with body {"status": "ok"}.
// argv[0] = k (generated 1..48): k concurrent GET /health requests on the candidate's PORT; prints "health <ok>/<k>" where ok counts exact 200 + {"status":"ok"} responses.
// Distinguishes: unchanged/empty base ("no-app"), hardcoded port or no start script, wrong status/body, and servers that fail under concurrent requests.
const k = Number(process.argv[2]);
await withServer(async (call) => {
  const results = await Promise.all(Array.from({ length: k }, () => call("GET", "/health")));
  const ok = results.filter((r) => r.status === 200 && keysAre(r.json, ["status"]) && r.json.status === "ok").length;
  say(`health ${ok}/${k}`);
});
process.exit(0);
