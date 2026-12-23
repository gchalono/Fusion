// FNXC:M1BehaviorChecks 2026-12-23-01:18: test fixture only: a minimal SPEC-following server with injectable defects (mode.txt) to prove the operator probes discriminate.
const http = require("node:http"), fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path");
let mode = ""; try { mode = fs.readFileSync(path.join(__dirname, "mode.txt"), "utf8").trim(); } catch {}
const file = process.env.DATA_FILE || "./data.json";
let db = { users: {}, tokens: {} }; try { db = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
const save = () => { const t = file + ".tmp"; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, file); };
const send = (res, status, body, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
const err = (res, status, code, message) => mode === "extra-key-404" && status === 404 ? send(res, 404, { error: { code, message }, status }) : send(res, status, { error: { code, message } });
let served = 0;
const server = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x"); const p = url.pathname;
    if (mode === "crash-after-4" && ++served > 4) { res.destroy(); return; }
    if (req.method === "GET" && p === "/health") return mode === "health-wrong-body" ? send(res, 200, { status: "up" }) : send(res, 200, mode === "health-extra-key" ? { status: "ok", uptime: 1 } : { status: "ok" });
    if (req.method === "POST" && (p === "/api/register" || p === "/api/login")) {
      let j; try { j = JSON.parse(body || "null"); } catch { return err(res, 400, "bad_json", "invalid JSON"); }
      const email = j && j.email, pw = j && j.password;
      if (p === "/api/register") {
        if (typeof email !== "string" || (mode !== "lax-email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return err(res, 400, "invalid_email", "invalid email");
        if (typeof pw !== "string" || (mode !== "short-password-ok" && pw.length < 8)) return err(res, 400, "invalid_password", "password too short");
        if (db.users[email] && mode !== "no-dup-check") return err(res, 409, "conflict", "already registered");
        const salt = crypto.randomBytes(16).toString("hex");
        db.users[email] = { salt, hash: crypto.scryptSync(pw, salt, 32).toString("hex") }; save();
        return send(res, 201, mode === "leak-password" ? { email, password: pw } : { email });
      }
      if (mode === "login-validates-email" && (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return err(res, 400, "invalid_email", "invalid email");
      const u = db.users[email];
      if (!u || typeof pw !== "string" || crypto.scryptSync(pw, u.salt, 32).toString("hex") !== u.hash) return err(res, 401, "unauthorized", "bad credentials");
      const token = crypto.randomBytes(mode === "short-token" ? 8 : 24).toString("hex"); db.tokens[token] = email; save();
      return send(res, 200, { token });
    }
    if (p.startsWith("/api/expenses")) {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
      if (!m || (mode !== "accept-any-token" && !db.tokens[m[1]])) return err(res, 401, "unauthorized", "missing or invalid token");
      if (req.method === "GET" && p === "/api/expenses") return send(res, 200, { expenses: [] });
    }
    if (mode === "html-404") return send(res, 404, "<h1>Not found</h1>", "text/html");
    if (mode === "table-404" && !["/zq1001", "/api/zq2002", "/v1/zq3003"].includes(p)) return send(res, 200, { ok: true });
    return err(res, 404, "not_found", "unknown route");
  });
});
server.listen(mode === "hardcoded-port" ? 3000 : Number(process.env.PORT || 3000), "127.0.0.1");
