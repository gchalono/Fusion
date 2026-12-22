/**
 * FNXC:AutonomousRunIsolation 2026-12-21-11:25:
 * Audit finding "insufficient execution isolation" (independently reproduced): coder shells, verification/install commands and the frontend server ran with the controller's full environment, so they inherited provider keys and tokens, and in a sandbox whose provider credential is injected by the egress proxy any of them could make paid model requests (`curl https://api.openai.com/...`) outside the run's spending ceiling.
 * Operator requirement: untrusted execution is isolated from credentials, unrelated repositories, sensitive files and the network; where that is impossible, execution is restricted and the limit documented, and disposable copies are never called a sandbox.
 * What this module does, and nothing more:
 * - untrusted children get credential-named variables blanked, HOME pointed at a per-run scratch home (so ~/.config/gh, ~/.npmrc, ~/.git-credentials, ~/.pi are not found by default), and every proxy variable pointed at a local egress filter;
 * - the egress filter refuses CONNECT and plain-HTTP requests to known model-provider hosts and to the hosts of configured non-loopback custom providers, and forwards everything else to the original upstream proxy (or directly when there is none), so subprocesses cannot spend outside the shared ceiling through the proxy.
 * It is NOT a sandbox: a child that ignores proxy variables, connects by IP address, or reads a sensitive file by absolute path is not stopped, and the filesystem is not isolated. docs/autonomous-run.md says so.
 */
import { existsSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { join } from "node:path";

/** Model-provider API hosts. A host matches an entry when it equals it or is a subdomain of it. */
export const PROVIDER_HOSTS: readonly string[] = [
  "api.openai.com", "openai.azure.com", "api.anthropic.com", "generativelanguage.googleapis.com", "aiplatform.googleapis.com",
  "openrouter.ai", "api.mistral.ai", "api.groq.com", "api.together.xyz", "api.together.ai", "api.x.ai", "api.deepseek.com",
  "api.cohere.com", "api.cohere.ai", "api.fireworks.ai", "api.perplexity.ai", "api-inference.huggingface.co", "router.huggingface.co",
  "inference.ai.azure.com", "models.inference.ai.azure.com", "api.cerebras.ai", "api.moonshot.ai", "dashscope.aliyuncs.com",
  // FNXC:AutonomousRunIsolation 2026-12-21-12:26: independent review (R4) found these provider endpoints missing: Azure AI services, ChatGPT, GitHub Copilot and GitHub Models.
  "cognitiveservices.azure.com", "services.ai.azure.com", "chatgpt.com", "githubcopilot.com", "models.github.ai",
  // FNXC:AutonomousRunIsolation 2026-12-21-18:23: re-review of R4 found the mTLS Gemini/Vertex endpoints and the Copilot proxy still reachable.
  "generativelanguage.mtls.googleapis.com", "aiplatform.mtls.googleapis.com", "copilot-proxy.githubusercontent.com",
];
/** Regional Vertex AI endpoints: <region>-aiplatform.googleapis.com. */
const VERTEX_REGIONAL = /^[a-z0-9-]+-aiplatform(?:\.mtls)?\.googleapis\.com$/;
/** AWS Bedrock runtime endpoints are regional: bedrock-runtime.<region>.amazonaws.com. */
const BEDROCK = /^bedrock(?:-runtime|-agent-runtime)?(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com$/;

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

export function isDeniedHost(host: string, extra: readonly string[] = []): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (BEDROCK.test(h) || VERTEX_REGIONAL.test(h)) return true;
  return [...PROVIDER_HOSTS, ...extra.map(normalizeHost)].some((entry) => entry && (h === entry || h.endsWith(`.${entry}`)));
}

function splitHostPort(authority: string, defaultPort: number): { host: string; port: number } {
  const ipv6 = authority.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (ipv6) return { host: ipv6[1]!, port: Number(ipv6[2] ?? defaultPort) };
  const at = authority.lastIndexOf(":");
  if (at > 0 && /^\d+$/.test(authority.slice(at + 1))) return { host: authority.slice(0, at), port: Number(authority.slice(at + 1)) };
  return { host: authority, port: defaultPort };
}

function bypassesUpstream(host: string, noProxy: string): boolean {
  const h = normalizeHost(host);
  return noProxy.split(/[,\s]+/).map((entry) => normalizeHost(entry.replace(/^\*?\./, ""))).filter(Boolean)
    .some((entry) => entry === "*" || h === entry || h.endsWith(`.${entry}`));
}

export interface EgressRefusal { host: string; at: string }

export const MAX_RECORDED_REFUSALS = 100;

export interface EgressFilter {
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** The first MAX_RECORDED_REFUSALS refusals (each also reported through onRefusal). */
  refusals: EgressRefusal[];
  /** Every refusal, including those past the recording cap. */
  refusedTotal(): number;
  close(): Promise<void>;
}

export interface EgressFilterOptions {
  /** Upstream proxy URL (http: or https:), or undefined for direct connections. */
  upstream?: string;
  /** Hosts that bypass the upstream proxy (NO_PROXY syntax). */
  noProxy?: string;
  /** Additional denied hosts (configured custom providers). */
  deny?: readonly string[];
  onRefusal?: (refusal: EgressRefusal) => void;
}

export const REFUSAL_MESSAGE = "fn run: commands run for an autonomous task may not contact model-provider APIs; model calls are made only by the controller, inside the run's spending ceiling.\n";

/** Open a TCP (or TLS, for an https: upstream) connection to the upstream proxy. */
function openUpstream(upstream: URL): Socket {
  const port = Number(upstream.port || (upstream.protocol === "https:" ? 443 : 80));
  return upstream.protocol === "https:" ? tlsConnect({ host: upstream.hostname, port, servername: upstream.hostname }) : netConnect(port, upstream.hostname);
}

function proxyAuthorization(upstream: URL): string | undefined {
  if (!upstream.username && !upstream.password) return undefined;
  return `Basic ${Buffer.from(`${decodeURIComponent(upstream.username)}:${decodeURIComponent(upstream.password)}`).toString("base64")}`;
}

export async function startEgressFilter(options: EgressFilterOptions = {}): Promise<EgressFilter> {
  const upstream = options.upstream ? new URL(options.upstream) : undefined;
  if (upstream && upstream.protocol !== "http:" && upstream.protocol !== "https:") throw new Error(`unsupported upstream proxy scheme ${upstream.protocol}`);
  const auth = upstream ? proxyAuthorization(upstream) : undefined;
  const refusals: EgressRefusal[] = [];
  let refusedTotal = 0;
  const sockets = new Set<Socket>();
  // FNXC:AutonomousRunIsolation 2026-12-21-12:42: independent review (R11): a command retrying in a loop grew the refusal list and the event log without bound; only the first MAX_RECORDED_REFUSALS are recorded and reported, the rest are counted.
  const refuse = (host: string) => {
    refusedTotal += 1;
    if (refusals.length >= MAX_RECORDED_REFUSALS) return;
    const refusal = { host: normalizeHost(host), at: new Date().toISOString() };
    refusals.push(refusal);
    options.onRefusal?.(refusal);
  };
  const viaUpstream = (host: string) => upstream !== undefined && !bypassesUpstream(host, options.noProxy ?? "");

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400, { "content-type": "text/plain" }).end("fn run egress filter: absolute URL required\n");
      return;
    }
    if (isDeniedHost(target.hostname, options.deny)) {
      refuse(target.hostname);
      res.writeHead(403, { "content-type": "text/plain", connection: "close" }).end(REFUSAL_MESSAGE);
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const forward = viaUpstream(target.hostname)
      ? httpRequest({ host: upstream!.hostname, port: Number(upstream!.port || 80), method: req.method, path: target.href, headers: { ...headers, ...(auth ? { "proxy-authorization": auth } : {}) } })
      : httpRequest(target, { method: req.method, headers });
    forward.on("response", (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    forward.on("error", (error) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`fn run egress filter: ${error.message}\n`);
    });
    req.pipe(forward);
  });

  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    const { host, port } = splitHostPort(req.url ?? "", 443);
    if (isDeniedHost(host, options.deny)) {
      refuse(host);
      client.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(REFUSAL_MESSAGE)}\r\nConnection: close\r\n\r\n${REFUSAL_MESSAGE}`);
      return;
    }
    const authority = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
    const remote = viaUpstream(host) ? openUpstream(upstream!) : netConnect(port, host);
    sockets.add(remote);
    remote.on("close", () => sockets.delete(remote));
    const fail = (status: string) => {
      if (client.writable) client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      remote.destroy();
    };
    remote.on("error", () => fail("502 Bad Gateway"));
    const splice = () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) remote.write(head);
      remote.pipe(client);
      client.pipe(remote);
    };
    if (!viaUpstream(host)) {
      remote.once("connect", splice);
      return;
    }
    const ready = upstream!.protocol === "https:" ? "secureConnect" : "connect";
    remote.once(ready, () => {
      remote.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`);
      let buffered = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        const end = buffered.indexOf("\r\n\r\n");
        if (end < 0) {
          if (buffered.length > 64 * 1024) fail("502 Bad Gateway");
          return;
        }
        remote.off("data", onData);
        const status = buffered.subarray(0, buffered.indexOf("\r\n")).toString("latin1");
        const rest = buffered.subarray(end + 4);
        if (!/^HTTP\/1\.[01] 2\d\d/.test(status)) {
          // Relay the upstream's refusal (status line and headers) to the child, then close.
          client.end(buffered);
          remote.destroy();
          return;
        }
        splice();
        if (rest.length) client.write(rest);
      };
      remote.on("data", onData);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    refusals,
    refusedTotal: () => refusedTotal,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

// FNXC:AutonomousRunIsolation 2026-12-21-18:23: re-review of R4 found MYSQL_PWD, PGPASS, SENTRY_DSN, SLACK_WEBHOOK_URL and CI_JOB_JWT passed through; `_PWD` (never the shell's PWD/OLDPWD), PGPASS, DSN, WEBHOOK and JWT names are now credential-like too.
const CREDENTIAL_ENV = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION|(?:^|_)PAT(?:_|$)|_PWD$|PGPASS|DSN|WEBHOOK|JWT/i;
/** A value carrying a URL with an embedded password (scheme://user:password@host), whatever the variable is called. */
const URL_WITH_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/i;
const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] as const;
/** Kept even though they match the credential pattern: they name no secret and tools break without them. */
const NOT_SECRETS = new Set(["GIT_TERMINAL_PROMPT", "TOKENIZERS_PARALLELISM", "PYTHONDONTWRITEBYTECODE"]);

/**
 * FNXC:AutonomousRunIsolation 2026-12-21-12:29:
 * Independent review (R6): with HOME redirected, toolchain managers that default to ~/<dir> (rustup, cargo, pyenv, asdf, volta, nvm, bun, deno, Go, the pnpm store) found no toolchain, so builds and tests failed for reasons unrelated to the change.
 * Each one that exists in the real home (and is not already set) keeps pointing there. Known trade-off: these directories are shared and writable, and CARGO_HOME can hold a crates.io token (credentials.toml).
 */
const TOOLCHAIN_HOMES: ReadonlyArray<[string, string]> = [
  ["RUSTUP_HOME", ".rustup"], ["CARGO_HOME", ".cargo"], ["PYENV_ROOT", ".pyenv"], ["ASDF_DATA_DIR", ".asdf"], ["VOLTA_HOME", ".volta"],
  ["NVM_DIR", ".nvm"], ["BUN_INSTALL", ".bun"], ["DENO_DIR", ".cache/deno"], ["GOPATH", "go"], ["npm_config_store_dir", ".local/share/pnpm/store"], ["PNPM_HOME", ".local/share/pnpm"],
  ["UV_PYTHON_INSTALL_DIR", ".local/share/uv/python"], ["UV_TOOL_DIR", ".local/share/uv/tools"],
];

export function toolchainHomes(realHome: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, dir] of TOOLCHAIN_HOMES) if (!base[name] && existsSync(join(realHome, dir))) env[name] = join(realHome, dir);
  return env;
}

/** Config and credential locations that tools consult independently of HOME, redirected into the scratch home. */
export function configDirsUnder(home: string): NodeJS.ProcessEnv {
  return {
    XDG_CONFIG_HOME: `${home}/.config`, XDG_DATA_HOME: `${home}/.local/share`, XDG_STATE_HOME: `${home}/.local/state`,
    GH_CONFIG_DIR: `${home}/.config/gh`, CLOUDSDK_CONFIG: `${home}/.config/gcloud`, AZURE_CONFIG_DIR: `${home}/.azure`,
    AWS_CONFIG_FILE: `${home}/.aws/config`, AWS_SHARED_CREDENTIALS_FILE: `${home}/.aws/credentials`,
    KUBECONFIG: `${home}/.kube/config`, DOCKER_CONFIG: `${home}/.docker`, GNUPGHOME: `${home}/.gnupg`, NETRC: `${home}/.netrc`,
    NPM_CONFIG_USERCONFIG: `${home}/.npmrc`, npm_config_userconfig: `${home}/.npmrc`, PIP_CONFIG_FILE: `${home}/.config/pip/pip.conf`,
  };
}

export interface UntrustedEnvOptions {
  filter?: Pick<EgressFilter, "url">;
  /** Per-run scratch HOME; caches keep pointing at the real home so installs stay warm. */
  home?: string;
  base?: NodeJS.ProcessEnv;
}

/**
 * Environment overrides for an untrusted child (merged over the inherited environment by the spawner, so a blank value replaces an inherited secret).
 */
export function untrustedChildEnv(options: UntrustedEnvOptions = {}): NodeJS.ProcessEnv {
  const base = options.base ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) if ((CREDENTIAL_ENV.test(name) || URL_WITH_PASSWORD.test(value ?? "")) && !NOT_SECRETS.has(name)) env[name] = "";
  if (options.filter) {
    for (const key of PROXY_KEYS) env[key] = options.filter.url;
    // FNXC:AutonomousRunIsolation 2026-12-21-12:42: independent review (R11): several tools read ALL_PROXY as a SOCKS proxy, which the filter is not; they get no ALL_PROXY and use the HTTP(S) proxy variables.
    env.ALL_PROXY = env.all_proxy = "";
    env.NO_PROXY = env.no_proxy = "localhost,127.0.0.1,::1";
    env.NODE_USE_ENV_PROXY = "1";
  }
  if (options.home) {
    const realHome = base.HOME;
    env.HOME = options.home;
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_CONFIG_NOSYSTEM = "1";
    // FNXC:AutonomousRunIsolation 2026-12-21-12:26: independent review (R4): tools read their credentials from these locations even when HOME changes, so each points into the scratch home.
    Object.assign(env, configDirsUnder(options.home));
    // Global git config is ignored, so give commits made by commands (tests that build fixture repos, the coder's own commits) an identity; nothing here is delivered.
    for (const role of ["AUTHOR", "COMMITTER"]) {
      env[`GIT_${role}_NAME`] = base[`GIT_${role}_NAME`] || "Fusion run";
      env[`GIT_${role}_EMAIL`] = base[`GIT_${role}_EMAIL`] || "fusion-run@localhost";
    }
    if (realHome) {
      env.XDG_CACHE_HOME = base.XDG_CACHE_HOME || `${realHome}/.cache`;
      env.npm_config_cache = base.npm_config_cache || `${realHome}/.npm`;
      env.PIP_CACHE_DIR = base.PIP_CACHE_DIR || `${realHome}/.cache/pip`;
      Object.assign(env, toolchainHomes(realHome, base));
    }
  }
  return env;
}
