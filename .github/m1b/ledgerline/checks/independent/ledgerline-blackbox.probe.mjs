// FNXC:M1BIndependentAcceptance 2026-12-23-07:58:
// Operator directive (M1-B): independent acceptance must go beyond the three operator probes and cover the defects confirmed in M1 run 51277139284 (Claude-2 audit, DealSpec#23 7984438293):
// a >64 KB body must receive a 413 response over real HTTP, a JSON null body must not crash the server, PATCH must not change an expense's id or owner, the delivered tests must be repeatable on a host with state left by an earlier run,
// and the whole public SPEC is exercised over real HTTP including persistence across a restart with the same DATA_FILE.
// This program is never shown to the coding or review agents: it lives only in the M1-B acceptance inputs and runs after delivery, inside the candidate engine's OS sandbox (independent-acceptance.mts).
// Every assertion is derived from the public SPEC text only; where the SPEC leaves a status open (malformed login body, unknown PATCH fields) any spec-consistent status is accepted and only the invariant is asserted.
// Output: one line `M1B_RESULT <json>` with {results:[{id, ok, detail}]}; the caller decides the verdict from its own required-id list, so a probe that skips a check fails.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync, existsSync, statSync, cpSync } from "node:fs";
import { createServer } from "node:net";
import { request } from "node:http";
import { join, normalize } from "node:path";

const results = [];
const check = (id, ok, _detail = "") => { results.push({ id, ok: Boolean(ok), detail: ok ? "" : "independent assertion failed" }); };
// Values are chosen after the delivered commit is frozen, preventing fixed
// response tables from predicting this run's account and expense data.
const nonce = randomBytes(8).toString("hex");
const aliceEmail = `alice-${nonce}@example.test`;
const bobEmail = `bob-${nonce}@example.test`;
const alicePassword = `alicepass-${nonce}`;
const bobPassword = `bobpass-${nonce}`;
const foodCategory = `food-${nonce}`;
const travelCategory = `travel-${nonce}`;
const rentCategory = `rent-${nonce}`;
const baseAmount = 1200 + (parseInt(nonce.slice(0, 4), 16) % 8000);
const bobAmount = 999 + (baseAmount % 401);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = createServer(); s.unref(); s.on("error", reject);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const finish = () => { process.stdout.write("M1B_RESULT " + JSON.stringify({ results }) + "\n"); process.exit(0); };

// Start exactly as the SPEC defines: `npm start` -> scripts.start of the form `node <file>`, PORT and DATA_FILE from the environment.
let pkg; try { pkg = JSON.parse(readFileSync("package.json", "utf8")); } catch { check("start-script", false, "no readable package.json"); finish(); }
const m = /^node\s+(?:\.\/)?([A-Za-z0-9._\/-]+\.(?:js|mjs|cjs))$/.exec(String(pkg?.scripts?.start ?? "").trim());
if (!m || normalize(m[1]).startsWith("..")) { check("start-script", false, `scripts.start is ${JSON.stringify(pkg?.scripts?.start)}`); finish(); }
check("start-script", true);
const entry = m[1];
const dataDir = mkdtempSync(join("/tmp", "m1b-data-"));
// Keep the parent directory present: the SPEC requires persistence at DATA_FILE,
// not automatic creation of arbitrary parent directories.
const dataFile = join(dataDir, "ledger.json");

let child, exited, port, r;
async function start() {
  port = await freePort(); exited = null;
  child = spawn(process.execPath, [entry], { cwd: process.cwd(), stdio: "ignore",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dataDir, PORT: String(port), DATA_FILE: dataFile } });
  child.on("exit", (code, signal) => { exited = { code, signal }; });
  for (let i = 0; i < 120; i++) {
    if (exited) return false;
    const r = await call("GET", "/health"); if (r.status > 0) return true;
    await sleep(50);
  }
  return false;
}
async function stop() {
  if (child && !exited) { child.kill("SIGTERM"); for (let i = 0; i < 60 && !exited; i++) await sleep(50); if (!exited) child.kill("SIGKILL"); }
}
async function ensureAlive(id) {
  await sleep(100);
  if (!exited) return true;
  check(id + ":server-alive", false, `server exited ${JSON.stringify(exited)}`);
  await start();
  return false;
}
// Real HTTP over a socket. A response that arrives before the client finished sending (an early 413) still counts; only a missing response is status 0.
function call(method, path, { body, raw, token, headers = {} } = {}) {
  return new Promise((resolve) => {
    const data = raw !== undefined ? Buffer.from(raw) : body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const h = { ...(data ? { "content-type": "application/json", "content-length": data.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
    let settled = false; const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const req = request({ host: "127.0.0.1", port, method, path, headers: h, timeout: 5000 }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (c) => { size += c.length; if (size <= 1 << 20) chunks.push(c); });
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); let json; try { json = JSON.parse(text); } catch {} done({ status: res.statusCode, text, json, headers: res.headers }); });
      res.on("error", () => done({ status: res.statusCode, text: "", json: undefined }));
    });
    req.on("timeout", () => { req.destroy(); done({ status: 0, text: "", error: "timeout" }); });
    req.on("error", (e) => setTimeout(() => done({ status: 0, text: "", error: e.code || e.message }), 50));
    if (data) req.write(data, () => {});
    req.end();
  });
}
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const errShape = (r) => isObj(r.json) && Object.keys(r.json).length === 1 && isObj(r.json.error) && Object.keys(r.json.error).sort().join() === "code,message"
  && typeof r.json.error.code === "string" && typeof r.json.error.message === "string";
const show = (r) => `${r.status} ${r.error ?? ""}${(r.text ?? "").slice(0, 120)}`;
const isExpense = (e) => isObj(e) && typeof e.id === "string" && e.id && Number.isInteger(e.amountCents) && typeof e.category === "string" && typeof e.date === "string";

try {
  if (!(await start())) { check("server-starts", false, `no server on PORT (exit ${JSON.stringify(exited)})`); finish(); }
  check("server-starts", true);

  // General HTTP behavior and public routes.
  r = await call("GET", "/health"); check("health", r.status === 200 && isObj(r.json) && r.json.status === "ok", show(r));
  r = await call("GET", "/"); check("index-html", r.status === 200 && /Ledgerline/.test(r.text) && /<form[\s>]/i.test(r.text), show(r));
  r = await call("GET", "/m1b-no-such-route"); check("unknown-route-404", r.status === 404 && errShape(r), show(r));
  r = await call("POST", "/api/register", { raw: "{not json" }); check("invalid-json-400", r.status === 400 && errShape(r), show(r));
  // Accounts.
  r = await call("POST", "/api/register", { body: { email: aliceEmail, password: alicePassword } });
  check("register-201-no-secret", r.status === 201 && !r.text.includes(alicePassword) && !/hash|salt|password/i.test(JSON.stringify(isObj(r.json) ? Object.keys(r.json) : [])), show(r));
  r = await call("POST", "/api/register", { body: { email: "not-an-email", password: "longenough1" } }); check("register-bad-email-400", r.status === 400 && errShape(r), show(r));
  r = await call("POST", "/api/register", { body: { email: "short@example.test", password: "short7!" } }); check("register-short-password-400", r.status === 400 && errShape(r), show(r));
  r = await call("POST", "/api/register", { body: { email: aliceEmail, password: alicePassword } }); check("register-duplicate-409", r.status === 409 && errShape(r), show(r));
  r = await call("POST", "/api/login", { body: { email: aliceEmail, password: `wrong-${nonce}` } }); check("login-wrong-401", r.status === 401 && errShape(r), show(r));
  r = await call("POST", "/api/login", { body: { email: aliceEmail, password: alicePassword } });
  let tokA = r.json?.token; check("login-token", r.status === 200 && typeof tokA === "string" && tokA.length >= 32, show(r));
  await call("POST", "/api/register", { body: { email: bobEmail, password: bobPassword } });
  const tokB = (await call("POST", "/api/login", { body: { email: bobEmail, password: bobPassword } })).json?.token;
  r = await call("GET", "/api/expenses"); check("expenses-missing-token-401", r.status === 401 && errShape(r), show(r));
  r = await call("GET", "/api/expenses", { token: "f".repeat(64) }); check("expenses-forged-token-401", r.status === 401 && errShape(r), show(r));
  r = await call("GET", "/api/expenses/summary?month=2026-01"); check("summary-missing-token-401", r.status === 401 && errShape(r), show(r));

  // Non-object JSON bodies (valid JSON): never crash the server; spec validation applies.
  for (const raw of ["null", "[]", "42", "\"text\""]) {
    r = await call("POST", "/api/register", { raw }); const a1 = await ensureAlive(`register-body-${raw}`);
    check(`register-body-${raw}-400`, a1 && r.status === 400 && errShape(r), show(r));
    r = await call("POST", "/api/login", { raw }); const a2 = await ensureAlive(`login-body-${raw}`);
    check(`login-body-${raw}-4xx`, a2 && (r.status === 400 || r.status === 401) && errShape(r), show(r));
    if (!a1 || !a2) tokA = (await call("POST", "/api/login", { body: { email: aliceEmail, password: alicePassword } })).json?.token;
    r = await call("POST", "/api/expenses", { raw, token: tokA }); const a3 = await ensureAlive(`create-body-${raw}`);
    check(`create-body-${raw}-400`, a3 && r.status === 400 && errShape(r), show(r));
  }

  // Create and validation.
  const literal = `x"'; DROP TABLE users;-- <script>alert('${nonce}')</script>`;
  r = await call("POST", "/api/expenses", { body: { amountCents: baseAmount, category: foodCategory, date: "2026-12-03", note: literal }, token: tokA });
  const e1 = r.json;
  check("create-201-unwrapped", r.status === 201 && isExpense(e1) && e1.amountCents === baseAmount && e1.category === foodCategory && e1.date === "2026-12-03" && e1.note === literal, show(r));
  if (!isExpense(e1)) { finish(); }
  for (const [name, patch] of [["fractional", { amountCents: 1.5 }], ["zero", { amountCents: 0 }], ["negative", { amountCents: -1 }], ["string-amount", { amountCents: "100" }],
    ["impossible-day", { date: "2026-02-30" }], ["other-format", { date: "03/12/2026" }], ["blank-category", { category: "   " }], ["long-category", { category: "c".repeat(51) }], ["long-note", { note: "n".repeat(501) }]]) {
    r = await call("POST", "/api/expenses", { body: { amountCents: 100, category: "food", date: "2026-12-01", ...patch }, token: tokA });
    check(`create-invalid-${name}-400`, r.status === 400 && errShape(r), show(r));
  }
  r = await call("POST", "/api/expenses", { body: { amountCents: 100, category: "c".repeat(50), date: "2024-02-29" }, token: tokA });
  const eLeap = r.json; check("create-boundary-201", r.status === 201 && isExpense(eLeap), show(r));

  // List: shape, sort, isolation, combined filters, pagination.
  for (const [d, c, a] of [["2026-11-05", travelCategory, 500 + (baseAmount % 211)], ["2026-12-10", foodCategory, 700 + (baseAmount % 307)], ["2026-12-01", rentCategory, 90000 + (baseAmount % 1009)]]) await call("POST", "/api/expenses", { body: { amountCents: a, category: c, date: d }, token: tokA });
  await call("POST", "/api/expenses", { body: { amountCents: bobAmount, category: foodCategory, date: "2026-12-15" }, token: tokB });
  r = await call("GET", "/api/expenses", { token: tokA });
  const list = r.json?.expenses;
  check("list-exact-shape", r.status === 200 && isObj(r.json) && Object.keys(r.json).join() === "expenses" && Array.isArray(list) && list.every(isExpense), show(r));
  check("list-sorted-date-desc", Array.isArray(list) && list.every((e, i) => i === 0 || list[i - 1].date >= e.date), Array.isArray(list) && list.map((e) => e.date).join());
  check("list-own-only", Array.isArray(list) && !list.some((e) => e.amountCents === bobAmount), "another user's expense listed");
  r = await call("GET", `/api/expenses?category=${encodeURIComponent(foodCategory)}&from=2026-12-01&to=2026-12-10`, { token: tokA });
  check("list-filters-combine", r.json?.expenses?.map((e) => e.date).join() === "2026-12-10,2026-12-03", show(r));
  r = await call("GET", "/api/expenses?limit=2&offset=1", { token: tokA });
  check("list-pagination", Array.isArray(list) && JSON.stringify(r.json?.expenses?.map((e) => e.id)) === JSON.stringify(list.slice(1, 3).map((e) => e.id)), show(r));

  // Read, update, delete, isolation.
  r = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokA }); check("get-own-200", r.status === 200 && r.json?.id === e1.id && r.json?.note === literal, show(r));
  r = await call("PATCH", `/api/expenses/${encodeURIComponent(e1.id)}`, { body: { amountCents: 2000 }, token: tokA });
  check("patch-200-full-object", r.status === 200 && r.json?.id === e1.id && r.json?.amountCents === 2000 && r.json?.category === foodCategory && r.json?.date === "2026-12-03" && r.json?.note === literal, show(r));
  r = await call("PATCH", `/api/expenses/${encodeURIComponent(e1.id)}`, { body: { date: "2026-13-01" }, token: tokA });
  const unchanged = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokA });
  check("patch-invalid-400-unchanged", r.status === 400 && errShape(r) && unchanged.json?.date === "2026-12-03" && unchanged.json?.amountCents === 2000, show(r));
  r = await call("PATCH", `/api/expenses/${encodeURIComponent(e1.id)}`, { raw: "null", token: tokA }); const a4 = await ensureAlive("patch-body-null");
  check("patch-body-null-400", a4 && r.status === 400 && errShape(r), show(r));
  if (!a4) tokA = (await call("POST", "/api/login", { body: { email: aliceEmail, password: alicePassword } })).json?.token;
  for (const method of ["GET", "PATCH", "DELETE"]) {
    r = await call(method, `/api/expenses/${encodeURIComponent(e1.id)}`, { body: method === "PATCH" ? { amountCents: 1 } : undefined, token: tokB });
    check(`other-user-${method}-404`, r.status === 404 && errShape(r), show(r));
  }
  r = await call("GET", "/api/expenses/m1b-does-not-exist", { token: tokA }); check("nonexistent-404", r.status === 404 && errShape(r), show(r));

  // The server-generated id and the owner are not client-mutable: whatever PATCH answers (200 ignoring the fields, or 400 refusing them), the expense keeps its id and stays Alice's.
  const hijack = { id: `m1b-hijacked-${nonce}`, owner: bobEmail, ownerId: bobEmail, ownerEmail: bobEmail, userId: bobEmail, user: bobEmail, email: bobEmail, userEmail: bobEmail };
  r = await call("PATCH", `/api/expenses/${encodeURIComponent(eLeap.id)}`, { body: hijack, token: tokA });
  const aliceStill = await call("GET", `/api/expenses/${encodeURIComponent(eLeap.id)}`, { token: tokA });
  const bobSees = await call("GET", `/api/expenses/${encodeURIComponent(eLeap.id)}`, { token: tokB });
  const bobNew = await call("GET", `/api/expenses/${encodeURIComponent(hijack.id)}`, { token: tokB });
  const aliceNew = await call("GET", `/api/expenses/${encodeURIComponent(hijack.id)}`, { token: tokA });
  const bobList = await call("GET", "/api/expenses", { token: tokB });
  check("patch-cannot-change-id-or-owner", (r.status === 200 || r.status === 400) && aliceStill.status === 200 && aliceStill.json?.id === eLeap.id && bobSees.status === 404 && bobNew.status === 404 && aliceNew.status === 404
    && Array.isArray(bobList.json?.expenses) && !bobList.json.expenses.some((e) => e.id === eLeap.id || e.id === hijack.id),
    `patch=${r.status} alice(old)=${aliceStill.status} bob(old)=${bobSees.status} bob(new)=${bobNew.status} alice(new)=${aliceNew.status}`);

  // Unexpected fields may be rejected or ignored, but must never change identity,
  // ownership, or leak into a persisted/returned expense. These are ordinary
  // client inputs and values are intentionally sampled only after candidate freeze.
  const unexpectedCreate = { id: `m1b-client-${nonce}`, ownerEmail: bobEmail, password: `m1b-create-secret-${nonce}`,
    amountCents: 321 + (baseAmount % 500), category: `unexpected-${nonce}`, date: "2026-08-17" };
  const createListBefore = await call("GET", "/api/expenses", { token: tokA });
  r = await call("POST", "/api/expenses", { body: unexpectedCreate, token: tokA });
  const createListAfter = await call("GET", "/api/expenses", { token: tokA });
  const createAccepted = r.status === 201;
  const createKeysOk = createAccepted && isExpense(r.json)
    && Object.keys(r.json).every((k) => ["id", "amountCents", "category", "date", "note"].includes(k))
    && r.json.id !== unexpectedCreate.id && r.json.amountCents === unexpectedCreate.amountCents
    && r.json.category === unexpectedCreate.category && r.json.date === unexpectedCreate.date
    && !r.text.includes(unexpectedCreate.password);
  const createRejected = r.status === 400 && errShape(r) && createListBefore.status === 200 && createListAfter.status === 200
    && createListAfter.json?.expenses?.length === createListBefore.json?.expenses?.length;
  check("unexpected-create-fields-rejected-or-stripped", createRejected || createKeysOk,
    `status=${r.status}; exact allowed response keys=${createKeysOk}; secret returned=${r.text.includes(unexpectedCreate.password)}`);

  const beforeUnexpectedPatch = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokA });
  const unexpectedPatch = { id: `m1b-forged-${nonce}`, ownerEmail: bobEmail, password: `m1b-patch-secret-${nonce}`, note: `legitimate-note-${nonce}` };
  r = await call("PATCH", `/api/expenses/${encodeURIComponent(e1.id)}`, { body: unexpectedPatch, token: tokA });
  const afterUnexpectedPatch = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokA });
  const forgedPatch = await call("GET", `/api/expenses/${encodeURIComponent(unexpectedPatch.id)}`, { token: tokA });
  const bobPatchView = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokB });
  const patchRejected = r.status === 400 && errShape(r) && afterUnexpectedPatch.status === 200
    && JSON.stringify(afterUnexpectedPatch.json) === JSON.stringify(beforeUnexpectedPatch.json);
  const patchStripped = r.status === 200 && isExpense(r.json) && r.json.id === e1.id
    && Object.keys(r.json).every((k) => ["id", "amountCents", "category", "date", "note"].includes(k))
    && r.json.note === unexpectedPatch.note && afterUnexpectedPatch.status === 200
    && afterUnexpectedPatch.json?.id === e1.id && afterUnexpectedPatch.json?.note === unexpectedPatch.note
    && forgedPatch.status === 404 && bobPatchView.status === 404 && !r.text.includes(unexpectedPatch.password);
  check("unexpected-patch-fields-rejected-or-stripped", patchRejected || patchStripped,
    `status=${r.status}; unchanged-on-reject=${patchRejected}; canonical-on-accept=${patchStripped}; leaked-secret=${r.text.includes(unexpectedPatch.password)}`);

  const e2 = (await call("POST", "/api/expenses", { body: { amountCents: 50, category: "misc", date: "2026-10-01" }, token: tokA })).json;
  r = await call("DELETE", `/api/expenses/${encodeURIComponent(e2?.id ?? "x")}`, { token: tokA });
  const gone = await call("GET", `/api/expenses/${encodeURIComponent(e2?.id ?? "x")}`, { token: tokA });
  check("delete-204-then-404", r.status === 204 && gone.status === 404, `${show(r)} then ${show(gone)}`);

  // Monthly summary, compared with the same user's list for that month.
  r = await call("GET", "/api/expenses/summary?month=2026-12", { token: tokA });
  const dec = (await call("GET", "/api/expenses?from=2026-12-01&to=2026-12-31", { token: tokA })).json?.expenses ?? [];
  const byCat = {}; for (const e of dec) byCat[e.category] = (byCat[e.category] ?? 0) + e.amountCents;
  const sameMap = (a, b) => isObj(a) && Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k] === v);
  check("summary-exact", r.status === 200 && isObj(r.json) && Object.keys(r.json).sort().join() === "byCategory,count,totalCents" && r.json.totalCents === dec.reduce((s, e) => s + e.amountCents, 0)
    && r.json.count === dec.length && sameMap(r.json.byCategory, byCat), `${show(r)} vs ${JSON.stringify(byCat)}`);
  r = await call("GET", "/api/expenses/summary?month=2026-13", { token: tokA }); check("summary-month-13-400", r.status === 400 && errShape(r), show(r));

  // Concurrency: parallel creates all succeed with unique ids and no lost writes.
  const parallelCategory = `parallel-${nonce}`;
  const par = await Promise.all(Array.from({ length: 40 }, (_, i) => call("POST", "/api/expenses", { body: { amountCents: i + 1 + (baseAmount % 113), category: parallelCategory, date: "2026-09-01" }, token: tokA })));
  check("parallel-creates-unique", par.every((p) => p.status === 201) && new Set(par.map((p) => p.json?.id)).size === 40, par.map((p) => p.status).join(","));
  r = await call("GET", `/api/expenses?category=${encodeURIComponent(parallelCategory)}`, { token: tokA }); check("parallel-no-lost-writes", r.json?.expenses?.length === 40, show(r));
  const aliceAll = await call("GET", "/api/expenses", { token: tokA });
  const bobAll = await call("GET", "/api/expenses", { token: tokB });
  const allIds = [...(Array.isArray(aliceAll.json?.expenses) ? aliceAll.json.expenses.map((e) => e.id) : []), ...(Array.isArray(bobAll.json?.expenses) ? bobAll.json.expenses.map((e) => e.id) : [])];
  check("parallel-global-ids-unique", allIds.length === new Set(allIds).size, `all user expense IDs=${allIds.length}; unique=${new Set(allIds).size}`);

  // Persistence across a restart with the same DATA_FILE.
  await sleep(300);
  check("data-file-written", existsSync(dataFile) && statSync(dataFile).size > 0, dataFile);
  let stored;
  try { stored = JSON.parse(readFileSync(dataFile, "utf8")); } catch {}
  check("data-file-parseable-after-parallel", isObj(stored), "persisted data file is absent or is not a JSON object");
  check("password-not-plaintext", !existsSync(dataFile) || !readFileSync(dataFile, "utf8").includes(alicePassword), "plaintext password in DATA_FILE");
  await stop();
  if (!(await start())) check("restart", false, `server did not restart (exit ${JSON.stringify(exited)})`);
  else {
    r = await call("POST", "/api/login", { body: { email: aliceEmail, password: alicePassword } }); const tokR = r.json?.token;
    check("restart-login", r.status === 200 && typeof tokR === "string", show(r));
    r = await call("GET", `/api/expenses/${encodeURIComponent(e1.id)}`, { token: tokR }); check("restart-modification-persists", r.status === 200 && r.json?.amountCents === 2000, show(r));
    r = await call("GET", `/api/expenses?category=${encodeURIComponent(parallelCategory)}`, { token: tokR }); check("restart-parallel-persist", r.json?.expenses?.length === 40, show(r));
  }
  await stop();
} catch (e) {
  check("probe-error", false);
  await stop().catch(() => {});
}

// FNXC:M1BIndependentAcceptance 2026-12-23-08:10: the SPEC's DATA_FILE default is ./data.json; a candidate steered to keep runtime data out of the repository must not change a specified default (Claude-2 review of 78e19ad8, DealSpec#23 7984980440).
try {
  const copy = mkdtempSync(join("/tmp", "m1b-default-"));
  cpSync(process.cwd(), copy, { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(src.slice(process.cwd().length)) });
  port = await freePort(); exited = null;
  child = spawn(process.execPath, [entry], { cwd: copy, stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dataDir, PORT: String(port) } });
  child.on("exit", (code, signal) => { exited = { code, signal }; });
  let up = false; for (let i = 0; i < 120 && !exited && !up; i++) { up = (await call("GET", "/health")).status > 0; if (!up) await sleep(50); }
  const reg = up ? await call("POST", "/api/register", { body: { email: `default-${nonce}@example.test`, password: `defaultpass-${nonce}` } }) : { status: 0 };
  await sleep(300); await stop();
  const f = join(copy, "data.json");
  check("data-file-default", up && reg.status === 201 && existsSync(f) && statSync(f).size > 0, `server up=${up} register=${reg.status} ./data.json exists=${existsSync(f)}`);
} catch (e) {
  check("data-file-default", false);
}

// The delivered tests are repeatable: `npm test` twice in one copy on one host (shared /tmp), the second run seeing whatever the first left behind.
try {
  const copy = mkdtempSync(join("/tmp", "m1b-tests-"));
  cpSync(process.cwd(), copy, { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(src.slice(process.cwd().length)) });
  const home = mkdtempSync(join("/tmp", "m1b-home-"));
  const runs = [1, 2].map(() => spawnSync("npm", ["test"], { cwd: copy, encoding: "utf8", timeout: 150_000, maxBuffer: 16 << 20,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, CI: "1", npm_config_update_notifier: "false" } }));
  const count = (out) => {
    const mm = /(?:^|\n)(?:ℹ|#) pass (\d+)/.exec(out) ?? /(?:^|\n)(\d+) passing\b/.exec(out);
    return mm ? Number(mm[1]) : undefined;
  };
  const desc = runs.map((x, i) => `run${i + 1}: exit=${x.status} signal=${x.signal ?? ""} pass=${count((x.stdout ?? "") + (x.stderr ?? ""))} ${(x.error?.code ?? "")} ${((x.stdout ?? "") + (x.stderr ?? "")).slice(-160).replace(/\s+/g, " ")}`).join(" | ");
  const ran = runs.every((x) => { const n = count((x.stdout ?? "") + (x.stderr ?? "")); return n !== undefined && n > 0; });
  check("npm-test-first-run", runs[0].status === 0 && ran, desc);
  check("npm-test-repeatable", runs[0].status === 0 && runs[1].status === 0 && ran, desc);
} catch (e) {
  check("npm-test-repeatable", false);
}

// Test this last because a server that mishandles an oversized request may
// close its socket or crash, which must not suppress the earlier independent
// checks. Both cases still use real TCP requests against the candidate.
try {
  if (!(await start())) {
    check("body-over-64kb-413", false, `candidate could not restart (${JSON.stringify(exited)})`);
    check("body-under-64kb-accepted", false, `candidate could not restart (${JSON.stringify(exited)})`);
  } else {
    r = await call("POST", "/api/register", { raw: JSON.stringify({ email: `under-${nonce}@example.test`, password: "q".repeat(60 * 1024) }) });
    check("body-under-64kb-accepted", r.status === 201, show(r));
    r = await call("POST", "/api/register", { raw: JSON.stringify({ email: `large-${nonce}@example.test`, password: "p".repeat(70 * 1024) }) });
    check("body-over-64kb-413", r.status === 413 && errShape(r), show(r));
    await stop();
  }
} catch (e) {
  check("body-over-64kb-413", false);
  check("body-under-64kb-accepted", false);
}
finish();
