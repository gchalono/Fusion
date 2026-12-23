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
const BROWSER_SCENARIO_BUDGET_MS = 60_000;

describe("fn run offline end-to-end: browser-enabled review", () => {
  /*
  FNXC:AutonomousRunBrowser 2026-12-22-05:37:
  The scenario is a full synchronous `fn run` with three sandboxed browser review rounds. Its measured warm duration is 27.5-29.1 s (16.1-17.0 s of browser rounds; Claude-3 diagnosis, dealspec-pilot fusion/rc3/validation/claude-3/perf/DIAGNOSIS.md), so the engine's unit-scale 30 s default left 3-9% headroom.
  One standalone run on the frozen RC3 candidate took 37.0 s; its cause was not established and it was not reproduced.
  The test therefore has its own 60 s budget (operator-approved), enforced on the child process through runScenario's watchdog, like the other real-browser and differential slow tests that carry 120-300 s budgets. No assertion, scenario or product limit changed.
  */
  it.skipIf(!findChromium())("requires browser evidence for frontend criteria and treats the controller smoke check as authoritative", () => {
    const r = runScenario("browser-review", BROWSER_SCENARIO_BUDGET_MS);
    expect(r.state.outcome, JSON.stringify({ failureReason: r.state.failureReason, reviews: r.state.reviews, browserReviews: r.state.browserReviews, events: r.events }).slice(0, 20_000)).toBe("success");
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
  }, BROWSER_SCENARIO_BUDGET_MS);

  it.skipIf(!findChromium())("positive control: genuine browser and operator evidence authorizes a local test branch", () => {
    const r = runScenario("browser-trust-positive", BROWSER_SCENARIO_BUDGET_MS);
    // FNXC:AutonomousRunBrowser 2026-12-23-19:28: failed once (unapproved, CI 51416380195) after passing in 51413269696 with no change on its path; a failure now reports the run's reason, reviews, browser records and events. Asserted conditions are unchanged.
    expect(r.state.outcome, JSON.stringify({ phase: r.state.phase, failureReason: r.state.failureReason, reviews: r.state.reviews, browserReviews: r.state.browserReviews, events: r.events }).slice(0, 20_000)).toBe("success");
    expect(r.state.reviews.map((rev: { verdict: string }) => rev.verdict)).toEqual(["approve"]);
    expect(r.state.browserReviews).toHaveLength(1);
    expect(r.state.browserReviews[0].downgraded).toEqual([]);
    expect(r.state.browserReviews[0].smoke.incomplete).toEqual([]);
    expect(r.state.approval?.tree).toBeTruthy();
    expect(r.state.behaviorEvidence?.observations?.length).toBeGreaterThan(0);
    expect(r.state.commit).toBeTruthy();
    expect(r.state.pushed).toBe(true);
    expect(r.remoteBranches).toContain("main");
    expect(r.remoteBranches).toContain(r.state.workspace.branch);
    expect(r.branchCommitsOnRemote).toBeGreaterThan(0);
  }, BROWSER_SCENARIO_BUDGET_MS);

  for (const [scenario, label] of [
    ["browser-trust-missing", "missing operator observation"],
    ["browser-trust-failed", "failed operator observation"],
    ["browser-trust-inconclusive", "contradictory browser approval and inconclusive observation"],
  ] as const) {
    it.skipIf(!findChromium())(`does not deliver after ${label}`, () => {
      const r = runScenario(scenario, BROWSER_SCENARIO_BUDGET_MS);
      // An approving reviewer is never sufficient to authorize a commit,
      // and even a local candidate commit is not a delivered branch.
      /*
      FNXC:AutonomousRunVerification 2026-12-22-10:10:
      R-07: this assertion failed twice intermittently (no approving review recorded) and neither run kept its state, so a failure now reports the run's outcome, reviews, browser records and events; the asserted conditions are unchanged.
      */
      const diagnosis = JSON.stringify({ outcome: r.state.outcome, phase: r.state.phase, failureReason: r.state.failureReason, reviews: r.state.reviews, browserReviews: r.state.browserReviews, events: r.events }).slice(0, 20_000);
      expect(r.state.reviews.some((review: { verdict: string }) => review.verdict === "approve"), diagnosis).toBe(true);
      expect(r.state.browserReviews, diagnosis).toHaveLength(1);
      expect(r.state.browserReviews[0].downgraded).toEqual([]);
      expect(r.state.browserReviews[0].smoke.incomplete).toEqual([]);
      if (scenario === "browser-trust-missing") {
        expect(r.operatorEvidenceRemoved).toBe(true);
        /*
        FNXC:AutonomousRunVerification 2026-12-22-09:25:
        With every operator check removed, observeBehavior refuses at the scope contract ("missing or ambiguous behavioral criteria") before the criterion mapping is compared, so this is the exact abstention reason (observed 5/5 on a qualified host at 023a71e).
        The "unmapped or changed behavioral criterion" refusal for checks that still exist but no longer map is covered in behavior-property.test.ts.
        */
        expect(r.state.failureReason).toBe("abstaining from approval: missing or ambiguous behavioral criteria");
      } else if (scenario === "browser-trust-failed") {
        expect(r.operatorEvidenceRemoved).toBe(false);
        expect(r.state.failureReason).toMatch(/candidate failed operator behavior/);
      } else {
        expect(r.operatorEvidenceRemoved).toBe(false);
        expect(r.state.failureReason).toMatch(/inconclusive behavioral observation/);
      }
      expect(r.state.outcome).toBe("unapproved");
      expect(r.state.approval).toBeUndefined();
      expect(r.state.commit).toBeUndefined();
      expect(r.state.pushed).not.toBe(true);
      expect(r.state.behaviorEvidence).toBeUndefined();
      expect(r.remoteBranches).toEqual(["main"]);
      expect(r.branchCommitsOnRemote).toBeNull();
    }, BROWSER_SCENARIO_BUDGET_MS);
  }

  for (const scenario of ["browser-health-app-died", "browser-health-forward-died"] as const) {
    it.skipIf(!findChromium())(`refuses cached browser approval after ${scenario}`, () => {
      const r = runScenario(scenario, BROWSER_SCENARIO_BUDGET_MS);
      expect(r.faultInjection).toEqual({ expected: scenario === "browser-health-app-died" ? "app" : "forward", actual: scenario === "browser-health-app-died" ? "app" : "forward", observationsConfirmed: true });
      expect(r.state.reviews.some((rev: { verdict: string }) => rev.verdict === "approve")).toBe(false);
      expect(r.state.browserReviews).toHaveLength(1);
      expect(r.state.browserReviews[0].succeeded).toBeGreaterThanOrEqual(9);
      expect(r.state.browserReviews[0].smoke.incomplete).toEqual([]);
      expect(r.state.browserReviews[0].error).toMatch(/final health/);
      expect(r.state.browserReviews[0].downgraded).toEqual(r.state.frontend.criteria);
      expect(r.state.outcome).toBe("unapproved");
      expect(r.state.approval).toBeUndefined();
      expect(r.state.commit).toBeUndefined();
      expect(r.state.pushed).not.toBe(true);
      expect(r.state.behaviorEvidence).toBeUndefined();
      expect(r.remoteBranches).toEqual(["main"]);
    }, BROWSER_SCENARIO_BUDGET_MS);
  }

});
