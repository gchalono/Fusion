/**
 * FNXC:AutonomousRunDelivery 2026-12-22-05:13:
 * Codex acceptance F3: a resumed run that already pushed re-reads the remote branch and fails closed when it moved, re-pushing nothing.
 * Moved unchanged out of delivery.test.ts because this exact test timed out at 30 s a second time (flake register, then the quarantine ledger), and quarantine is file-level.
 * While quarantined it is excluded from the engine-default lane but remains a mandatory standalone RC3 acceptance gate (operator directive): run it alone and record the result.
 */
import { describe, expect, it } from "vitest";
import { git, resumeAfterPush } from "./delivery-fixture.js";

describe("delivery checks what actually happened", () => {
  it("re-reads the remote branch when resuming a run that already pushed, and fails closed when it moved", async () => {
    const { remote, branch, first, second } = await resumeAfterPush((remote, branch, first) => {
      expect(first.state.outcome).toBe("success");
      expect(first.head).toBe(first.state.commit);
      git(remote, "update-ref", `refs/heads/${branch}`, first.mainHead);
    });
    expect(second.state.outcome).toBe("failed");
    expect(second.state.failureRecoverable).toBe(false);
    expect(second.state.failureReason).toBe(`refusing to continue delivery: origin/${branch} now points at ${first.mainHead}, not the delivered commit ${first.state.commit}; inspect the remote branch and start a new run`);
    expect(second.state.prUrl).toBeUndefined();
    // Nothing re-pushed over the moved branch.
    expect(git(remote, "rev-parse", `refs/heads/${branch}`)).toBe(first.mainHead);
  });
});
