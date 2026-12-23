// FNXC:M1BehaviorChecks 2026-12-23-01:18:
// SPEC "Public routes": GET /health returns 200 with body {"status": "ok"}.
// argv[0] = k (generated 1..48): k concurrent GET /health requests on the candidate's PORT; prints "health <ok>/<k>" where ok counts 200 responses whose JSON body has status "ok".
// FNXC:M1BehaviorChecks 2026-12-23-01:35: Claude-1 self-review for "never stricter than the SPEC": health and login say "with body", not "exact shape" (used only for the error object and the expenses list), so extra keys are allowed there.
// Distinguishes: unchanged/empty base ("no-app"), hardcoded port or no start script, wrong status/body, and servers that fail under concurrent requests.
const k = Number(process.argv[2]);
await withServer(async (call) => {
  const results = await Promise.all(Array.from({ length: k }, () => call("GET", "/health")));
  const ok = results.filter((r) => r.status === 200 && r.json?.status === "ok").length;
  say(`health ${ok}/${k}`);
});
process.exit(0);
