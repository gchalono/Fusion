/**
 * FNXC:AutonomousRunIsolation 2026-12-21-11:27:
 * Audit finding "insufficient execution isolation", reproduced: verify commands and agent shells inherited the controller's provider keys and its egress proxy, so a command could make paid model requests outside the spending ceiling.
 * Safety of these tests: provider hostnames are only ever sent to a fake upstream proxy, or as a bare CONNECT with no request after it, so even a broken filter cannot issue a real API request.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, get as httpGet } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyUsage, type CreateRoleAgentOptions, type RoleAgent } from "../agents.js";
import { isDeniedHost, MAX_RECORDED_REFUSALS, startEgressFilter, untrustedChildEnv, type EgressFilter } from "../child-network.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(server: Server | ReturnType<typeof createHttpServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => { (server as { closeAllConnections?: () => void }).closeAllConnections?.(); server.close(() => resolve()); }));
  return (server.address() as AddressInfo).port;
}

async function filter(options: Parameters<typeof startEgressFilter>[0] = {}): Promise<EgressFilter> {
  const f = await startEgressFilter(options);
  closers.push(() => f.close());
  return f;
}

/** Send a CONNECT to the proxy and return the response head plus anything echoed after the tunnel opened. */
function tunnel(proxyUrl: string, authority: string, payload = ""): Promise<string> {
  const { port } = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(Number(port), "127.0.0.1");
    let data = "";
    let sent = false;
    socket.on("connect", () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    socket.on("data", (chunk) => {
      data += chunk.toString();
      if (!sent && data.includes("\r\n\r\n") && data.startsWith("HTTP/1.1 200") && payload) {
        sent = true;
        socket.write(payload);
      }
      if (!payload || data.includes(payload) || !data.startsWith("HTTP/1.1 200")) setTimeout(() => socket.end(), 20);
    });
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
    setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
  });
}

async function echoServer(): Promise<number> {
  return listen(createServer((socket) => socket.pipe(socket)));
}

/** A fake upstream proxy: records every request head and answers CONNECT with `status`, then echoes. */
async function fakeUpstream(status = "200 Connection Established"): Promise<{ url: string; heads: string[] }> {
  const heads: string[] = [];
  const server = createServer((socket) => {
    let head = "";
    const onData = (chunk: Buffer) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      heads.push(head.slice(0, end));
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      if (!status.startsWith("200")) return socket.end();
      const rest = head.slice(end + 4);
      if (rest) socket.write(rest);
      socket.pipe(socket);
    };
    socket.on("data", onData);
  });
  const port = await listen(server);
  return { url: `http://user:p%40ss@127.0.0.1:${port}`, heads };
}

describe("isDeniedHost", () => {
  it.each(["api.openai.com", "API.OpenAI.com.", "eastus.openai.azure.com", "api.anthropic.com", "generativelanguage.googleapis.com", "openrouter.ai", "bedrock-runtime.us-east-1.amazonaws.com", "custom-llm.example.net",
    "us-central1-aiplatform.googleapis.com", "myres.cognitiveservices.azure.com", "proj.services.ai.azure.com", "chatgpt.com", "api.githubcopilot.com", "api.individual.githubcopilot.com", "models.github.ai",
    // Re-review R4: mTLS endpoints, regional Vertex mTLS and the Copilot proxy.
    "generativelanguage.mtls.googleapis.com", "aiplatform.mtls.googleapis.com", "europe-west4-aiplatform.mtls.googleapis.com", "copilot-proxy.githubusercontent.com"])("denies %s", (host) => {
    expect(isDeniedHost(host, ["custom-llm.example.net"])).toBe(true);
  });
  it.each(["api.openai.com.evil.example", "registry.npmjs.org", "pypi.org", "github.com", "openai.com.example", "s3.us-east-1.amazonaws.com", "127.0.0.1", "storage.googleapis.com", "aiplatform.googleapis.com.evil.example", "blob.core.windows.net", "raw.githubusercontent.com", "storage.mtls.googleapis.com"])("allows %s", (host) => {
    expect(isDeniedHost(host)).toBe(false);
  });
});

describe("egress filter", () => {
  it("refuses a CONNECT to a provider host and records it, without contacting the upstream", async () => {
    const upstream = await fakeUpstream();
    const refused: string[] = [];
    const f = await filter({ upstream: upstream.url, onRefusal: (r) => refused.push(r.host) });
    const response = await tunnel(f.url, "api.openai.com:443");
    expect(response).toMatch(/^HTTP\/1\.1 403/);
    expect(response).toContain("may not contact model-provider APIs");
    expect(refused).toEqual(["api.openai.com"]);
    expect(f.refusals.map((r) => r.host)).toEqual(["api.openai.com"]);
    expect(upstream.heads).toEqual([]);
  });

  it("records and reports only the first refusals of a command that keeps retrying, and counts the rest", async () => {
    const refused: string[] = [];
    const f = await filter({ onRefusal: (r) => refused.push(r.host) });
    for (let i = 0; i < MAX_RECORDED_REFUSALS + 5; i++) expect(await tunnel(f.url, "api.anthropic.com:443")).toMatch(/^HTTP\/1\.1 403/);
    expect(f.refusals).toHaveLength(MAX_RECORDED_REFUSALS);
    expect(refused).toHaveLength(MAX_RECORDED_REFUSALS);
    expect(f.refusedTotal()).toBe(MAX_RECORDED_REFUSALS + 5);
  });

  it("chains allowed CONNECTs through the upstream proxy with its credentials", async () => {
    const upstream = await fakeUpstream();
    const f = await filter({ upstream: upstream.url });
    const response = await tunnel(f.url, "registry.npmjs.org:443", "ping-through-tunnel");
    expect(response).toMatch(/^HTTP\/1\.1 200/);
    expect(response).toContain("ping-through-tunnel");
    expect(upstream.heads).toHaveLength(1);
    expect(upstream.heads[0]).toMatch(/^CONNECT registry\.npmjs\.org:443 HTTP\/1\.1/);
    expect(upstream.heads[0]).toContain(`Proxy-Authorization: Basic ${Buffer.from("user:p@ss").toString("base64")}`);
  });

  it("relays an upstream refusal instead of opening the tunnel", async () => {
    const upstream = await fakeUpstream("407 Proxy Authentication Required");
    const f = await filter({ upstream: upstream.url });
    expect(await tunnel(f.url, "registry.npmjs.org:443", "x")).toMatch(/^HTTP\/1\.1 407/);
  });

  it("connects directly without an upstream, and for NO_PROXY hosts", async () => {
    const echo = await echoServer();
    const direct = await filter();
    expect(await tunnel(direct.url, `127.0.0.1:${echo}`, "direct-echo")).toContain("direct-echo");
    const upstream = await fakeUpstream();
    const bypass = await filter({ upstream: upstream.url, noProxy: "localhost,127.0.0.1" });
    expect(await tunnel(bypass.url, `127.0.0.1:${echo}`, "bypass-echo")).toContain("bypass-echo");
    expect(upstream.heads).toEqual([]);
  });

  it("refuses plain-HTTP requests to provider hosts and forwards others", async () => {
    const app = await listen(createHttpServer((_req, res) => res.end("hello from app")));
    const f = await filter();
    const get = (url: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const { port } = new URL(f.url);
      httpGet({ host: "127.0.0.1", port: Number(port), path: url, headers: { host: new URL(url).host } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      }).on("error", reject);
    });
    expect(await get("http://api.anthropic.com/v1/messages")).toMatchObject({ status: 403 });
    expect(await get(`http://127.0.0.1:${app}/`)).toEqual({ status: 200, body: "hello from app" });
    expect(f.refusals.map((r) => r.host)).toEqual(["api.anthropic.com"]);
  });
});

describe("untrustedChildEnv", () => {
  it("blanks credentials, redirects HOME and git config, and routes every proxy variable through the filter", () => {
    const env = untrustedChildEnv({
      filter: { url: "http://127.0.0.1:9" }, home: "/runs/x/child-home",
      base: { HOME: "/root", OPENAI_API_KEY: "sk-test-do-not-record", GH_TOKEN: "t", SSH_AUTH_SOCK: "/s", AWS_SECRET_ACCESS_KEY: "a", HTTPS_PROXY: "http://upstream:3128", PATH: "/bin", GIT_TERMINAL_PROMPT: "0" },
    });
    expect(env).toMatchObject({ OPENAI_API_KEY: "", GH_TOKEN: "", SSH_AUTH_SOCK: "", AWS_SECRET_ACCESS_KEY: "", HOME: "/runs/x/child-home", GIT_CONFIG_GLOBAL: "/dev/null", npm_config_cache: "/root/.npm" });
    for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) expect(env[key]).toBe("http://127.0.0.1:9");
    // R11: the filter is an HTTP proxy; an inherited ALL_PROXY (often read as SOCKS) is cleared rather than pointed at it.
    expect(env.ALL_PROXY).toBe("");
    expect(env.all_proxy).toBe("");
    expect(env.NO_PROXY).toBe("localhost,127.0.0.1,::1");
    expect(env.PATH).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT).toBeUndefined();
  });

  it("blanks database passwords, DSNs, webhooks and CI job tokens (re-review R4)", () => {
    const secrets = { MYSQL_PWD: "p", SENTRY_DSN: "https://k@o.ingest.sentry.io/1", SLACK_WEBHOOK_URL: "https://hooks.slack.com/x", CI_JOB_JWT: "j", PGPASSFILE: "/root/.pgpass", PGPASSWORD: "p" };
    const env = untrustedChildEnv({ home: "/runs/x/child-home", base: { HOME: "/root", ...secrets, LANG: "C.UTF-8" } });
    for (const key of Object.keys(secrets)) expect(env[key], key).toBe("");
    expect(env.LANG).toBeUndefined();
  });

  it("keeps toolchains installed in the real home reachable and gives commands a git identity", () => {
    const real = mkdtempSync(join(tmpdir(), "fusion-real-home-"));
    for (const dir of [".rustup", ".cargo", ".pyenv", "go", ".volta"]) mkdirSync(join(real, dir));
    const env = untrustedChildEnv({ home: "/runs/x/child-home", base: { HOME: real, VOLTA_HOME: "/opt/volta" } });
    expect(env).toMatchObject({ RUSTUP_HOME: join(real, ".rustup"), CARGO_HOME: join(real, ".cargo"), PYENV_ROOT: join(real, ".pyenv"), GOPATH: join(real, "go") });
    // Absent in the real home: left alone. Already set: inherited unchanged.
    expect(env.NVM_DIR).toBeUndefined();
    expect(env.VOLTA_HOME).toBeUndefined();
    expect(env).toMatchObject({ GIT_AUTHOR_NAME: "Fusion run", GIT_COMMITTER_EMAIL: "fusion-run@localhost" });
  });

  it("blanks PATs and URLs with embedded passwords, and points every config location into the scratch home", () => {
    const home = "/runs/x/child-home";
    const env = untrustedChildEnv({
      home,
      base: { HOME: "/root", GITHUB_PAT: "ghp_x", PAT: "p", PATH: "/bin", DATABASE_URL: "postgres://app:hunter2@db.internal/app", MIRROR: "https://user:pw@mirror.example/simple", PUBLIC_URL: "https://example.com/a@b", XDG_CONFIG_HOME: "/root/.config", KUBECONFIG: "/root/.kube/config" },
    });
    expect(env).toMatchObject({ GITHUB_PAT: "", PAT: "", DATABASE_URL: "", MIRROR: "" });
    expect(env.PATH).toBeUndefined();
    expect(env.PUBLIC_URL).toBeUndefined();
    for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "CLOUDSDK_CONFIG", "KUBECONFIG", "DOCKER_CONFIG", "NPM_CONFIG_USERCONFIG", "npm_config_userconfig", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE", "AZURE_CONFIG_DIR", "NETRC", "GNUPGHOME"]) {
      expect(env[key], key).toMatch(new RegExp(`^${home}/`));
    }
  });
});

describe("pipeline: untrusted commands run restricted", () => {
  const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
  const CRITERIA = ["value.txt contains 42", ...STANDARD_CRITERIA];
  const approve = json({ verdict: "approve", summary: "ok", criteria: CRITERIA.map((_, i) => ({ id: i + 1, met: true, evidence: "e" })), findings: [] });
  // Opens a bare CONNECT through the proxy the command was given and prints the status line; it never sends a request through the tunnel.
  const PROBE = [
    "const net = require('node:net');",
    "console.log('key=[' + (process.env.OPENAI_API_KEY ?? 'unset') + '] home=[' + process.env.HOME + ']');",
    "const proxy = new URL(process.env.HTTPS_PROXY);",
    "if (!['127.0.0.1', 'localhost'].includes(proxy.hostname)) { console.log('proxy=not-filtered'); process.exit(0); }",
    "const s = net.connect(Number(proxy.port), proxy.hostname, () => s.write('CONNECT api.openai.com:443 HTTP/1.1\\r\\nHost: api.openai.com:443\\r\\n\\r\\n'));",
    "s.once('data', (d) => { console.log('proxy=' + d.toString().split('\\r\\n')[0]); s.destroy(); });",
    "s.on('error', (e) => console.log('proxy-error=' + e.message));",
  ].join("\n");

  it("gives verify commands and agent shells no credentials, a scratch HOME and the provider-refusing filter", async () => {
    const repo = mkdtempSync(join(tmpdir(), "fusion-isolation-repo-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "value.txt"), "1\n");
    writeFileSync(join(repo, "probe.js"), `${PROBE}\n`);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    const agentEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
    const events: string[] = [];
    const saved = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-test-do-not-record";
    try {
      const result = await runAutonomousTask({
        repo, task: "Make value.txt contain 42.", runsRoot: mkdtempSync(join(tmpdir(), "fusion-isolation-runs-")),
        isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: "grep -q 42 value.txt && node probe.js",
        agentFactory: async (options: CreateRoleAgentOptions) => {
          agentEnvs.push(options.env);
          return {
            role: options.role,
            prompt: async () => {
              if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: [CRITERIA[0]], verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
              if (options.role === "coder") {
                writeFileSync(join(options.cwd, "value.txt"), "42\n");
                return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
              }
              return { text: approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
            },
            usage: () => emptyUsage(),
            dispose: async () => {},
          } as unknown as RoleAgent;
        },
        onEvent: (e) => events.push(`${e.type}:${e.message}`),
      });
      const state = result.state as RunState;
      const output = state.verifications[0]!.outputTail;
      expect(output).toContain("key=[]");
      expect(output).toContain(`home=[${join(dirname(result.reportPath), "child-home")}]`);
      expect(output).toMatch(/proxy=HTTP\/1\.1 403/);
      expect(events.some((e) => e.startsWith("egress-refused:") && e.includes("api.openai.com"))).toBe(true);
      expect(agentEnvs.length).toBeGreaterThanOrEqual(3);
      for (const env of agentEnvs) expect(env).toMatchObject({ OPENAI_API_KEY: "", HOME: join(dirname(result.reportPath), "child-home"), HTTPS_PROXY: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) });
      expect(state.outcome).toBe("success");
    } finally {
      if (saved === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = saved;
    }
  });
  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-18:41:
   * Re-review R11b: only the first MAX_RECORDED_REFUSALS refusals are recorded; the run must still close with one event that counts the rest, or the excess vanishes from the record.
   */
  it("records the first refusals of a retrying command individually and closes with one event counting the rest", async () => {
    const repo = mkdtempSync(join(tmpdir(), "fusion-isolation-repo-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "value.txt"), "1\n");
    // Sequential CONNECTs, each waiting for the 403, so every attempt reaches the filter.
    writeFileSync(join(repo, "retry.js"), [
      "const net = require('node:net');",
      "const proxy = new URL(process.env.HTTPS_PROXY);",
      `let left = ${MAX_RECORDED_REFUSALS + 3};`,
      "const once = () => { if (left-- === 0) return; const s = net.connect(Number(proxy.port), proxy.hostname, () => s.write('CONNECT api.openai.com:443 HTTP/1.1\\r\\nHost: api.openai.com:443\\r\\n\\r\\n')); s.once('data', () => { s.destroy(); once(); }); s.on('error', () => once()); };",
      "once();",
    ].join("\n") + "\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    const events: string[] = [];
    await runAutonomousTask({
      repo, task: "Make value.txt contain 42.", runsRoot: mkdtempSync(join(tmpdir(), "fusion-isolation-runs-")),
      isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: "node retry.js && grep -q 42 value.txt",
      agentFactory: async (options: CreateRoleAgentOptions) => ({
        role: options.role,
        prompt: async () => {
          if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: [CRITERIA[0]], verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
          if (options.role === "coder") {
            writeFileSync(join(options.cwd, "value.txt"), "42\n");
            return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
          }
          return { text: approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      }) as unknown as RoleAgent,
      onEvent: (e) => events.push(`${e.type}:${e.message}`),
    });
    const refused = events.filter((e) => e.startsWith("egress-refused:"));
    expect(refused.filter((e) => e.includes("api.openai.com"))).toHaveLength(MAX_RECORDED_REFUSALS);
    // The verify command runs twice, in the workspace and again on the clean checkout of the delivery commit, each run making MAX_RECORDED_REFUSALS + 3 refused requests.
    const unrecorded = 2 * (MAX_RECORDED_REFUSALS + 3) - MAX_RECORDED_REFUSALS;
    expect(refused.filter((e) => /further refused request/.test(e))).toEqual([expect.stringMatching(new RegExp(`^egress-refused:${unrecorded} further refused request\\(s\\)`))]);
  });
});
