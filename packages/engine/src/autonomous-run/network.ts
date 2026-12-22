/*
FNXC:AutonomousRun 2026-12-20-23:22:
Live `fn run` requests to api.openai.com failed with `getaddrinfo ENOTFOUND` in a sandbox whose only egress is an HTTPS proxy, even though plain `node` fetch with NODE_USE_ENV_PROXY=1 reached the API.
Root cause: Pi depends on undici@8, whose `lib/global.js` installs a plain `Agent` at module load whenever its own `undici.globalDispatcher.2` slot is empty.
Node 22 keeps its env-proxy dispatcher in the v1 slot only, so importing the agent runtime silently replaced the proxy-aware dispatcher and every provider request bypassed HTTPS_PROXY.
Pi's own `configureHttpDispatcher` would repair this but is only called from Pi's CLI entrypoints and is not exported.
Requirement: when a proxy is configured in the environment, model traffic must go through it, so re-install an `EnvHttpProxyAgent` from the same undici before sessions are created.
With no proxy variables set this is a no-op, so direct-egress hosts keep the existing dispatcher.
*/
import { EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";

const PROXY_ENV_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;

/** Idle body/headers timeout for provider streams; matches Pi's CLI default of 5 minutes. */
const PROVIDER_HTTP_IDLE_TIMEOUT_MS = 300_000;

export function proxyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return PROXY_ENV_KEYS.some((key) => Boolean(env[key]?.trim()));
}

/**
 * Ensure global fetch routes through the environment's HTTP(S) proxy.
 * Returns true when a proxy dispatcher is (now) installed, false when no proxy is configured.
 * Idempotent: an existing `EnvHttpProxyAgent` is left in place.
 */
export function ensureProxyAwareDispatcher(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!proxyConfigured(env)) return false;
  if (getGlobalDispatcher() instanceof EnvHttpProxyAgent) return true;
  setGlobalDispatcher(
    new EnvHttpProxyAgent({
      bodyTimeout: PROVIDER_HTTP_IDLE_TIMEOUT_MS,
      headersTimeout: PROVIDER_HTTP_IDLE_TIMEOUT_MS,
    }),
  );
  return true;
}
