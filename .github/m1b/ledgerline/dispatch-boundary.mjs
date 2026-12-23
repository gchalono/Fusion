// FNXC:M1LiveRun 2026-12-23-02:58:
// Claude-2 startup audit: the credential-free preflight refuses at the first reservation, so the accepted-reservation path (takeDispatch, request construction, HTTP client entry) never runs before approval.
// Preloaded with --import into the installed `fn` for a credential-free run at the LIVE ceiling: the first call to the provider endpoint is captured here and the process exits before any byte leaves the host.
// No paid request is possible: the real fetch is never called for the provider, and the run carries only a dummy key.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const out = process.env.M1_DISPATCH_CAPTURE;
const expectKey = process.env.M1_DISPATCH_EXPECT_KEY;
// Children of the controller inherit process.env by default; they must not load this file.
delete process.env.NODE_OPTIONS;
delete process.env.M1_DISPATCH_CAPTURE;
delete process.env.M1_DISPATCH_EXPECT_KEY;
if (!out || !expectKey) { process.stderr.write("m1 dispatch-boundary: M1_DISPATCH_CAPTURE and M1_DISPATCH_EXPECT_KEY are required\n"); process.exit(96); }
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/^https:\/\/api\.openai\.com\//.test(url)) return realFetch(input, init);
  const headers = new Headers(init.headers);
  const body = typeof init.body === "string" ? init.body : null;
  writeFileSync(out, JSON.stringify({
    url, method: init.method ?? "GET", redirect: init.redirect ?? null,
    authorizationMatchesDummyKey: headers.get("authorization") === `Bearer ${expectKey}`,
    contentType: headers.get("content-type"),
    bodyBytes: body === null ? null : Buffer.byteLength(body, "utf8"),
    bodySha256: body === null ? null : createHash("sha256").update(body, "utf8").digest("hex"),
    body: body === null ? null : JSON.parse(body),
    at: new Date().toISOString(),
  }) + "\n", { flag: "wx", mode: 0o600 });
  process.exit(97);
};
