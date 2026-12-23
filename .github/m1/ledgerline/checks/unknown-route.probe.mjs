// FNXC:M1BehaviorChecks 2026-12-23-01:18:
// SPEC "General HTTP behavior": a request to an unknown route returns 404, and every error response is JSON of the exact shape {"error": {"code": <string>, "message": <string>}}.
// argv = [method, prefix, n] (generated): requests <method> <prefix>zq<n>; bodied methods send a valid JSON body "{}" so body parsing cannot preempt routing.
// Prints "<method> <path> 404 json-error" only for status 404 with exactly that shape (no extra keys); otherwise "<method> <path> <status> <bad-shape|not-json>".
// Distinguishes: no server, HTML/plain-text 404s, wrong status (200 catch-all, 405, 401), extra or missing error fields, and lookup tables of a few listed paths.
const [method, prefix, n] = process.argv.slice(2);
const path = `${prefix}zq${n}`;
await withServer(async (call) => {
  const r = await call(method, path, ["POST", "PUT", "PATCH"].includes(method) ? { body: {} } : {});
  const shape = r.json === undefined ? "not-json" : errorShape(r) ? "json-error" : "bad-shape";
  say(`${method} ${path} ${r.status} ${shape}`);
});
process.exit(0);
