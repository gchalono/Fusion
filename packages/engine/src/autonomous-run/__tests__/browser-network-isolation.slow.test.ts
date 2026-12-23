/**
 * FNXC:AutonomousRun 2026-12-21-08:29:
 * Browser review must keep its traffic local: the review Chromium may talk only to the app under test.
 * agent-browser launches Chromium without a start URL, and Chromium then opens its default start page, which connects to www.google.com:443 even with background networking disabled.
 * In a network-restricted sandbox those connections are refused by the egress proxy and add launch-time contention to the browser-review end-to-end scenario.
 * This test routes the real agent-browser and Chromium through a local recording proxy and asserts no connection leaves for any host.
 * It needs a real Chromium and the bundled agent-browser, so it is skipped where either is missing, and it lives in the slow lane.
 *
 * FNXC:AutonomousRun 2026-12-21-08:46:
 * The sandbox image's Chromium is a wrapper that already disables some Google traffic, which hid that stock Chromium still makes a network-time query and search preconnects; CHROMIUM_FULL_AS_SHIPPED=1 turns that wrapper off (and means nothing to any other Chromium), so this test measures stock behaviour.
 * It runs Chromium through the same per-round launcher as review (writeChromiumLauncher) and idles a few seconds after loading the page, because the network-time query is not always made during launch.
 * The proxy sees only traffic that honours the proxy setting: direct UDP (WebRTC STUN, mDNS) is out of its reach.
 */
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { agentBrowserEnv, findChromium, writeChromiumLauncher } from "../browser.js";
import { runProcess } from "../process.js";

const AGENT_BROWSER = fileURLToPath(new URL("../../../../cli/node_modules/agent-browser/bin/agent-browser.js", import.meta.url));
const chromium = findChromium();
/** Long enough for Chromium's delayed start-up requests (the network-time query) to be made. */
const IDLE_MS = 5_000;

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
const close = (server: Server) => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

describe("browser review network isolation", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it.skipIf(!chromium || !existsSync(AGENT_BROWSER) || process.platform === "win32")("opens a local app without any connection to an outside host", async () => {
    const socketDir = mkdtempSync(join(tmpdir(), "fn-ab-net-"));
    cleanups.push(() => rmSync(socketDir, { recursive: true, force: true }));
    writeFileSync(join(socketDir, "agent-browser.config.json"), "{}");
    // Every proxied request is recorded and refused, so nothing really leaves the machine.
    const outbound: string[] = [];
    const proxy = createServer((req, res) => {
      outbound.push(`http ${req.url}`);
      res.writeHead(502).end();
    });
    proxy.on("connect", (req, socket) => {
      outbound.push(`connect ${req.url}`);
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    const proxyPort = await listen(proxy);
    cleanups.push(() => close(proxy));
    const app = createServer((_req, res) => res.end("<!doctype html><title>app</title><p>local app</p>"));
    const appPort = await listen(app);
    cleanups.push(() => close(app));

    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    const env = {
      ...process.env,
      ...agentBrowserEnv({ socketDir, executablePath: await writeChromiumLauncher(socketDir, chromium!) }),
      CHROMIUM_FULL_AS_SHIPPED: "1",
      // agent-browser reads AGENT_BROWSER_PROXY before the standard variables, so a caller's own setting must not route around the recorder.
      AGENT_BROWSER_PROXY: proxyUrl, AGENT_BROWSER_PROXY_BYPASS: "",
      HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, ALL_PROXY: proxyUrl, https_proxy: proxyUrl, http_proxy: proxyUrl, all_proxy: proxyUrl,
      NO_PROXY: "", no_proxy: "",
    };
    const ab = (...args: string[]) => runProcess(process.execPath, [AGENT_BROWSER, "--session", "net", ...args], { cwd: socketDir, timeoutMs: 60_000, env });
    cleanups.push(() => ab("close").catch(() => {}));

    const opened = await ab("open", `http://127.0.0.1:${appPort}/`);
    expect(opened.exitCode).toBe(0);
    const page = await ab("get", "text", "body");
    expect(page.output).toContain("local app");
    await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
    await ab("close");

    expect(outbound).toEqual([]);
  }, 120_000);
});
