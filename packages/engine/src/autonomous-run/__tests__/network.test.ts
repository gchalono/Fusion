import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { getGlobalDispatcher, setGlobalDispatcher, Agent } from "undici";
import { ensureProxyAwareDispatcher, proxyConfigured } from "../network.js";

const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];

describe("ensureProxyAwareDispatcher", () => {
  const savedEnv = Object.fromEntries(PROXY_KEYS.map((k) => [k, process.env[k]]));
  const savedDispatcher = getGlobalDispatcher();
  let proxy: Server | undefined;

  afterEach(async () => {
    for (const k of PROXY_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    setGlobalDispatcher(savedDispatcher);
    await new Promise<void>((resolve) => (proxy ? proxy.close(() => resolve()) : resolve()));
    proxy = undefined;
  });

  it("is a no-op without proxy variables", () => {
    for (const k of PROXY_KEYS) delete process.env[k];
    const plain = new Agent();
    setGlobalDispatcher(plain);
    expect(proxyConfigured()).toBe(false);
    expect(ensureProxyAwareDispatcher()).toBe(false);
    expect(getGlobalDispatcher()).toBe(plain);
  });

  it("routes global fetch through HTTP(S)_PROXY after the runtime replaced the dispatcher with a plain Agent", async () => {
    const seen: string[] = [];
    proxy = createServer((req, res) => {
      seen.push(req.url ?? "");
      res.end("via-proxy");
    });
    await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve));
    const { port } = proxy.address() as AddressInfo;
    for (const k of PROXY_KEYS) delete process.env[k];
    process.env.HTTP_PROXY = `http://127.0.0.1:${port}`;

    // Reproduce the undici@8 module-load side effect: a plain Agent that ignores proxy variables.
    setGlobalDispatcher(new Agent());
    expect(ensureProxyAwareDispatcher()).toBe(true);

    // `.invalid` never resolves, so a 200 proves the request went through the proxy instead of direct DNS.
    const response = await fetch("http://fusion-proxy-check.invalid/v1/models");
    expect(await response.text()).toBe("via-proxy");
    expect(seen).toEqual(["http://fusion-proxy-check.invalid/v1/models"]);
    // Idempotent: a second call keeps the installed proxy dispatcher.
    const installed = getGlobalDispatcher();
    expect(ensureProxyAwareDispatcher()).toBe(true);
    expect(getGlobalDispatcher()).toBe(installed);
  });
});
