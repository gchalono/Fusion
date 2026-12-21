/**
 * FNXC:BrowserAcceptance 2026-12-20-07:39:
 * Independently exercise a trusted loopback application scenario using the
 * existing Playwright library. Never expose raw page logs, cookies, or
 * credentials; refuse external origins. This is an experimental fixture
 * verifier, not an OS sandbox or replacement for native Browser Verification.
 */
const MAX_STEPS = 30;

export function validateScenario(scenario) {
  if (!scenario || !Array.isArray(scenario.steps) || scenario.steps.length < 1 ||
      scenario.steps.length > MAX_STEPS || typeof scenario.baseUrl !== "string") {
    throw new Error("invalid_scenario");
  }
  const base = new URL(scenario.baseUrl);
  if (base.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(base.hostname) ||
      !base.port || base.username || base.password || base.pathname !== "/" ||
      base.search || base.hash) {
    throw new Error("loopback_origin_required");
  }
  const shapes = {
    goto: ["kind", "path"],
    fill: ["kind", "label", "value"],
    click: ["kind", "name"],
    expectText: ["kind", "text"],
    expectPath: ["kind", "path"],
  };
  for (const step of scenario.steps) {
    if (!step || !Object.hasOwn(shapes, step.kind) ||
        Object.keys(step).sort().join(",") !== [...shapes[step.kind]].sort().join(",") ||
        Object.entries(step).some(([key, value]) =>
          typeof value !== "string" || value.length > 1024 || (key !== "value" && !value))) {
      throw new Error("invalid_step");
    }
    if (Object.hasOwn(step, "path")) {
      const url = new URL(step.path, base);
      if (!step.path.startsWith("/") || url.origin !== base.origin || url.username || url.password) {
        throw new Error("cross_origin_step");
      }
    }
  }
  return base;
}

export async function verifyJourney(browser, scenario, { captureScreenshot } = {}) {
  const base = validateScenario(scenario);
  const report = { accepted: false, completed: 0, planned: scenario.steps.length,
    consoleErrors: 0, pageErrors: 0, httpErrors: 0, failedRequests: 0,
    blockedRequests: 0, blockedWebSockets: 0, failure: null };
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  try {
    // Fetch only a validated origin and never follow redirects. Playwright
    // routing may not invoke the handler on subsequent redirect hops.
    // Browser-level routing is not a process/network sandbox.
    await context.route("**/*", async route => {
      let permitted = false;
      try { permitted = new URL(route.request().url()).origin === base.origin; } catch { permitted = false; /* unparseable URL: blocked */ }
      if (!permitted) { report.blockedRequests++; await route.abort(); return; }
      try {
        const response=await route.fetch({maxRedirects:0,timeout:5000});
        if (response.status()>=300 && response.status()<400) {
          report.blockedRequests++; await route.abort(); return;
        }
        await route.fulfill({response});
      } catch {
        report.failedRequests++;
        await route.abort().catch(()=>{});
      }
    });
    if (typeof context.routeWebSocket !== "function") throw new Error("websocket_routing_unavailable");
    await context.routeWebSocket("**/*", ws => { report.blockedWebSockets++; ws.close(); });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    page.setDefaultNavigationTimeout(5000);
    page.on("pageerror", () => report.pageErrors++);
    page.on("console", event => { if (event.type() === "error") report.consoleErrors++; });
    page.on("response", response => { if (response.status() >= 400) report.httpErrors++; });
    page.on("requestfailed", () => report.failedRequests++);
    let cancelled = false;
    const unexpectedPage = p => {
      if (p !== page) { cancelled = true; void p.close().catch(() => {}); }
    };
    context.on("page", unexpectedPage);
    for (const step of scenario.steps) {
      switch (step.kind) {
        case "goto":
          await page.goto(new URL(step.path, base).href, { waitUntil: "load" }); break;
        case "fill":
          await page.getByLabel(step.label, { exact: true }).fill(step.value); break;
        case "click":
          await page.getByRole("button", { name: step.name, exact: true }).click(); break;
        case "expectText":
          await page.getByText(step.text, { exact: true }).waitFor({ state: "visible" }); break;
        case "expectPath":
          if (page.url() !== new URL(step.path, base).href) throw new Error("unexpected_path");
          break;
      }
      if (cancelled || new URL(page.url()).origin !== base.origin) throw new Error("unexpected_navigation");
      report.completed++;
    }
    report.accepted = !report.consoleErrors && !report.pageErrors && !report.httpErrors &&
      !report.failedRequests && !report.blockedRequests && !report.blockedWebSockets;
    if (!report.accepted) report.failure = "browser_observation_failure";
    // The trusted caller may save screenshots to a private evidence store.
    // Do not write raw page data or screenshots into the repository.
    if (captureScreenshot) await captureScreenshot(await page.screenshot());
  } catch {
    report.accepted = false;
    report.failure = "journey_incomplete";
  } finally {
    await context.close();
  }
  return report;
}
