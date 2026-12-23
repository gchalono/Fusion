// FNXC:M1BehaviorChecks 2026-12-23-01:18:
// SPEC "Accounts and authentication": register 201 without password/hash/salt material, invalid email 400, password < 8 chars 400, duplicate 409; login 200 {"token": string >= 32 chars}, wrong credentials 401;
// /api/expenses requires "Authorization: Bearer <token>" issued by login (missing or forged token 401), and GET /api/expenses returns 200 {"expenses": [...]} (empty for a new account).
// argv = [n, pwlen, kind] (generated): email kind valid | valid-plus | no-at | empty-local | space-in-local; password of pwlen chars derived from n.
// Prints one line summarising every observed status, so a candidate must implement the general rules, not a table of inputs.
const [nStr, lenStr, kind] = process.argv.slice(2);
const n = Number(nStr), len = Number(lenStr);
const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
let seed = (n * 2654435761) >>> 0, password = "";
for (let i = 0; i < len; i++) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; password += alphabet[(seed >>> 16) % alphabet.length]; }
const email = { "valid": `u${n}@example.test`, "valid-plus": `u${n}+m1@example.test`, "no-at": `u${n}.example.test`,
  "empty-local": "@example.test", "space-in-local": `u ${n}@example.test` }[kind];
const leaks = (r) => r.text.includes(password) || /hash|salt|password/i.test(JSON.stringify(Object.keys(flatten(r.json))));
function flatten(v, out = {}, p = "") { if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out[p + k] = 1; flatten(x, out, p + k + "."); } return out; }
await withServer(async (call) => {
  const reg = await call("POST", "/api/register", { body: { email, password } });
  if (reg.status !== 201) {
    // FNXC:M1BehaviorChecks 2026-12-23-01:35: login is probed only for a syntactically valid (unregistered) email; the SPEC defines no login status for a malformed email, so a 400 there must not fail a correct candidate.
    if (!["valid", "valid-plus"].includes(kind)) return say(`register:${reg.status}`);
    const login = await call("POST", "/api/login", { body: { email, password } });
    return say(`register:${reg.status} login:${login.status}`);
  }
  const parts = [`register:201${leaks(reg) ? " leaks-secret" : ""}`];
  const login = await call("POST", "/api/login", { body: { email, password } });
  const token = login.json?.token;
  const tokenOk = login.status === 200 && typeof token === "string" && token.length >= 32;
  parts.push(`login:${login.status}${tokenOk ? " token" : " no-token"}`);
  parts.push(`dup:${(await call("POST", "/api/register", { body: { email, password } })).status}`);
  parts.push(`wrong:${(await call("POST", "/api/login", { body: { email, password: password + "x" } })).status}`);
  const authed = tokenOk ? await call("GET", "/api/expenses", { headers: { authorization: `Bearer ${token}` } }) : { status: 0 };
  const empty = keysAre(authed.json, ["expenses"]) && Array.isArray(authed.json.expenses) && authed.json.expenses.length === 0;
  parts.push(`authed:${authed.status}${empty ? " empty" : ""}`);
  const forged = tokenOk ? [...token].reverse().join("") + "Q" : "f".repeat(40);
  parts.push(`forged:${(await call("GET", "/api/expenses", { headers: { authorization: `Bearer ${forged}` } })).status}`);
  parts.push(`missing:${(await call("GET", "/api/expenses")).status}`);
  say(parts.join(" "));
});
process.exit(0);
