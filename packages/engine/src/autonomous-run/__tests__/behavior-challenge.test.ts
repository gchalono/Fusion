/**
 * FNXC:AutonomousRunVerification 2026-12-22-01:13:
 * Independent acceptance v2 finding 1: the post-freeze challenge store binds one secret to each (policy, tree), replays it unchanged, accumulates counterexamples for later trees and caps the number of draws per policy.
 */
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChallengeLimitError, MAX_CHALLENGED_TREES, issueChallenge, settleChallenge } from "../behavior-challenge.js";

const POLICY = "d".repeat(64);
const tree = (n: number) => n.toString(16).padStart(40, "0");
const root = () => mkdtempSync(join(tmpdir(), "fusion-challenge-"));

describe("post-freeze behavioral challenge store", () => {
  it("draws a fresh random secret per tree and returns the same record for the same tree", async () => {
    const runs = root();
    const a = await issueChallenge(runs, POLICY, tree(1), "run-1");
    expect(a.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(await issueChallenge(runs, POLICY, tree(1), "run-2")).toEqual(a);
    expect((await issueChallenge(runs, POLICY, tree(2), "run-1")).secret).not.toBe(a.secret);
  });

  it("keeps the store owner-only, outside the run directory", async () => {
    const runs = root();
    await issueChallenge(runs, POLICY, tree(1), "run-1");
    expect(statSync(join(runs, ".behavior-challenges")).mode & 0o777).toBe(0o700);
    expect(statSync(join(runs, ".behavior-challenges", `${POLICY}.json`)).mode & 0o777).toBe(0o600);
  });

  it("replays every earlier counterexample on a later tree, but never changes the replay set a challenged tree was given", async () => {
    const runs = root();
    const first = await issueChallenge(runs, POLICY, tree(1), "run-1");
    expect(first.replay).toEqual({});
    await settleChallenge(runs, POLICY, tree(1), "fail", { criterion: "c", argv: ["-7"] });
    await settleChallenge(runs, POLICY, tree(1), "fail", { criterion: "c", argv: ["-7"] });
    const second = await issueChallenge(runs, POLICY, tree(2), "run-1");
    expect(second.replay).toEqual({ c: [["-7"]] });
    await settleChallenge(runs, POLICY, tree(2), "fail", { criterion: "c", argv: ["-9"] });
    expect((await issueChallenge(runs, POLICY, tree(3), "run-2")).replay).toEqual({ c: [["-7"], ["-9"]] });
    // Re-issuing tree 1 (commit, delivery or resume) reproduces exactly the challenge it was judged under.
    expect(await issueChallenge(runs, POLICY, tree(1), "run-3")).toMatchObject({ secret: first.secret, replay: {}, verdict: "fail" });
  });

  it("keeps a failed verdict failed: a later pass cannot rehabilitate the same tree", async () => {
    const runs = root();
    await issueChallenge(runs, POLICY, tree(1), "run-1");
    await settleChallenge(runs, POLICY, tree(1), "fail");
    await settleChallenge(runs, POLICY, tree(1), "pass");
    expect((await issueChallenge(runs, POLICY, tree(1), "run-1")).verdict).toBe("fail");
  });

  it(`refuses a new draw after ${MAX_CHALLENGED_TREES} trees per policy, while known trees still replay and other policies are unaffected`, async () => {
    const runs = root();
    for (let i = 0; i < MAX_CHALLENGED_TREES; i++) await issueChallenge(runs, POLICY, tree(i), `run-${i}`);
    await expect(issueChallenge(runs, POLICY, tree(99), "run-x")).rejects.toBeInstanceOf(ChallengeLimitError);
    await expect(issueChallenge(runs, POLICY, tree(0), "run-x")).resolves.toMatchObject({ runId: "run-0" });
    await expect(issueChallenge(runs, "e".repeat(64), tree(99), "run-x")).resolves.toMatchObject({ verdict: "pending" });
  });

  it("serializes concurrent issuers so one tree gets exactly one secret", async () => {
    const runs = root();
    const records = await Promise.all(Array.from({ length: 6 }, (_, i) => issueChallenge(runs, POLICY, tree(5), `run-${i}`)));
    expect(new Set(records.map((r) => r.secret)).size).toBe(1);
    expect(Object.keys(JSON.parse(readFileSync(join(runs, ".behavior-challenges", `${POLICY}.json`), "utf8")).trees)).toEqual([tree(5)]);
  });

  it("refuses malformed bindings and settling a tree that was never challenged", async () => {
    const runs = root();
    await expect(issueChallenge(runs, "policy", tree(1), "r")).rejects.toThrow(/binding/);
    await expect(issueChallenge(runs, POLICY, "HEAD", "r")).rejects.toThrow(/binding/);
    await issueChallenge(runs, POLICY, tree(1), "r");
    await expect(settleChallenge(runs, POLICY, tree(2), "pass")).rejects.toThrow(/never issued/);
  });
});
