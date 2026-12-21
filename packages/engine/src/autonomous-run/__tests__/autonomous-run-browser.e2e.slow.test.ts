/**
 * FNXC:AutonomousRun 2026-12-21-03:53:
 * The browser-evidence end-to-end scenario lives in its own file so its quarantine (second load-dependent timeout sighting, see scripts/lib/test-quarantine.json) does not evict the other offline `fn run` scenarios.
 * It starts a real app server and headless Chromium, so it is skipped where no Chromium is installed.
 *
 * FNXC:AutonomousRun 2026-12-21-05:02:
 * Rescued from quarantine by root-cause fixes (per-process host-extension discovery for fn run sessions; PI_OFFLINE honored by the model-registry refresh), not by changing this test; see the suite-only-flakes register.
 */
import { describe, expect, it } from "vitest";
import { findChromium } from "../browser.js";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();

describe("fn run offline end-to-end: browser-enabled review", () => {
  it.skipIf(!findChromium())("requires browser evidence for frontend criteria and treats the controller smoke check as authoritative", () => {
    const r = runScenario("browser-review");
    expect(r.state.outcome).toBe("success");
    expect(r.state.reviews.map((rev: any) => rev.verdict)).toEqual(["revise", "revise", "approve"]);
    const [first, second, third] = r.state.browserReviews;
    expect(first.smoke.pageErrors.join(" ")).toContain("PAGE_BOOM");
    expect(first.smoke.mobileOverflow).toBe(true);
    expect(first.downgraded).toEqual([r.state.frontend.standardCriterion]);
    expect(r.state.reviews[0].issues.join(" ")).toMatch(/smoke check found uncaught page errors/);
    expect(second.smoke.pageErrors).toEqual([]);
    expect(second.downgraded).toEqual(r.state.frontend.criteria);
    expect(r.state.reviews[1].issues.join(" ")).toMatch(/never opened the app in the browser/);
    expect(first.evidenceRequested).toBeUndefined();
    expect(second.evidenceRequested).toEqual(r.state.frontend.criteria);
    expect(third.evidenceRequested).toEqual(r.state.frontend.criteria);
    expect(third.downgraded).toEqual([]);
    expect(third.succeeded).toBeGreaterThanOrEqual(9);
    expect(third.screenshots.some((s: string) => /reviewer-\d+-phone\.png$/.test(s))).toBe(true);
    expect(r.browserEvidence.smokeScreenshot).toBe(true);
    expect(r.reviewerSawBrowserTools).toBe(true);
    expect(r.report).toContain("## Browser review");
  });

});
