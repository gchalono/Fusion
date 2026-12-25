/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-03:50:
 * Operator directive "Decouple Delivery from Review Approval". Real pipeline runs with scripted sessions, a real git remote and a fake `gh` pin the three delivery outcomes:
 * verified delivery, unverified draft delivery (review incomplete, disputed or negative, or verification still failing after the bounded corrective loop) and execution failure (containment, credentials, remote or pull-request integrity), which publishes nothing.
 * Every case also checks the four statuses, that nothing is merged, and that nothing unapproved is presented as approved.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { renderReport } from "../report.js";
import { runStatus, unverifiedDeliveryEligibility } from "../run-status.js";
import { credentialExposures } from "../publication-credentials.js";
import { outgoingContent } from "../workspace.js";
import type { SourceScope } from "../source-scope.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";
import { upholdSpecCheck } from "./fixtures/spec-check.js";

const CRITERIA = 2 + STANDARD_CRITERIA.length;
const CRITERION = "value.txt contains exactly 42";
const STRICT = "grep -qx 42 value.txt";
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const criteria = (unmet: number[] = [], count = CRITERIA) => Array.from({ length: count }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const approve = json({ verdict: "approve", summary: "Correct.", criteria: criteria(), issues: [], findings: [] });
/** An approval that never assesses the last criterion: the live incomplete-assessment shape. */
const omitsLast = json({ verdict: "approve", summary: "Correct.", criteria: criteria().slice(0, CRITERIA - 1), issues: [], findings: [] });
const WRONG = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt must contain 43",
  expected: "43", actual: "42", reproduction: "grep -qx 43 value.txt", acceptance: "value.txt contains exactly 43" };
const REAL = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "value.txt", line: 1, summary: "value.txt has text after 42",
  expected: "42", actual: "42 extra", reproduction: STRICT, acceptance: CRITERION };
const revise = (...findings: unknown[]) => json({ verdict: "revise", summary: "Wrong value.", criteria: criteria([1]), issues: [], findings });
const DONE = "Done.\nSTATUS: DONE";
const dispute = `The value is correct.\n${json({ dispute: { findings: ["F1"], objection: "The task requires exactly 42; the finding demands 43, which contradicts it.", specQuote: CRITERION, evidence: ["cat value.txt printed 42"] } })}\nSTATUS: BLOCKED: disputed finding`;
const unresolved = json({ rulings: [{ finding: "R1-F1", decision: "unresolved", rationale: "the task does not settle it" }] });
/** Built at run time so no token-shaped literal sits in the repository. */
const GITHUB_TOKEN_SHAPE = ["gh", "p_", "Z9".repeat(18)].join("");

/** A fake `gh` that records every invocation and request body; only `POST repos/<o>/<r>/pulls` is understood, so a merge or any other call fails and is recorded. */
const FAKE_GH = [
  "const fs = require(\"fs\"), cp = require(\"child_process\");",
  "const [root, remote, ...args] = process.argv.slice(2);",
  "fs.appendFileSync(`${root}/argv`, JSON.stringify(args) + \"\\n\");",
  "const path = args.find((a) => a.startsWith(\"repos/\")) ?? \"\";",
  "if (!args.includes(\"POST\") || !args.includes(\"--input\") || !/^repos\\/[^/]+\\/[^/]+\\/pulls$/.test(path)) { process.stderr.write(`fake gh: unexpected call ${args.join(\" \")}\\n`); process.exit(1); }",
  "const request = JSON.parse(fs.readFileSync(0, \"utf8\"));",
  "fs.appendFileSync(`${root}/requests`, JSON.stringify(request) + \"\\n\");",
  "let sha = \"\";",
  "try { sha = cp.execFileSync(\"git\", [\"--git-dir\", remote, \"rev-parse\", \"--verify\", \"-q\", `refs/heads/${request.head}`], { encoding: \"utf8\" }).trim(); } catch {}",
  "const drift = JSON.parse(fs.readFileSync(`${root}/drift.json`, \"utf8\"));",
  "console.log(JSON.stringify({ url: \"https://github.com/acme/app/pull/7\", headSha: sha, headRepo: \"acme/app\", baseRepo: \"acme/app\", state: \"open\", merged: false, headRef: request.head, baseRef: request.base, draft: request.draft === true, ...drift }));",
].join("\n");

interface GitHub { remote: string; scope: SourceScope; argv: () => string[][]; requests: () => Array<{ draft: boolean; body: string; head: string; base: string }> }
const restores: Array<() => void> = [];
afterEach(() => { while (restores.length) restores.pop()!(); });

function fakeGitHub(drift: Record<string, unknown> = {}, task?: string): GitHub {
  const fx = valueFixture({ criteria: [CRITERION], ...(task ? { task } : {}) });
  const root = mkdtempSync(join(tmpdir(), "fusion-contract-gh-"));
  const remote = join(root, "github.com", "acme", "app.git");
  mkdirSync(dirname(remote), { recursive: true });
  execFileSync("git", ["clone", "-q", "--bare", fx.remote, remote]);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(root, "drift.json"), JSON.stringify(drift));
  writeFileSync(join(root, "fake-gh.cjs"), FAKE_GH);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node "${root}/fake-gh.cjs" "${root}" "${remote}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  restores.push(() => { process.env.PATH = saved; });
  const lines = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { remote, scope: fx.scope, argv: () => lines("argv"), requests: () => lines("requests") };
}

interface Script {
  values?: string[]; coder?: string[]; reviews?: string[]; rulings?: string[]; verify?: string; maxRepairs?: number;
  /** Extra files the coder writes on every turn (each must be authorized in `changes` unless the case tests containment). */
  files?: Record<string, string | Buffer>; changes?: SourceScope["changes"]; deliverUnverified?: boolean; draftPr?: boolean; planTitle?: string; planSummary?: string;
  /** A task with a requirement list (traced inventory), its planner obligations, and the review mode (probe re-runs reproductions). */
  task?: string; obligations?: string[]; mode?: "static" | "probe";
}

async function run(script: Script, gh = fakeGitHub()) {
  const coderPrompts: string[] = [];
  const reviewerPrompts: string[] = [];
  const events: Array<{ type: string; message: string }> = [];
  const verify = script.verify ?? STRICT;
  const values = script.values ?? ["42"];
  const result = await runAutonomousTask({
    repo: gh.remote, task: script.task ?? VALUE_TASK, sourceScope: { ...gh.scope, changes: { ...gh.scope.changes, ...script.changes } }, runsRoot: mkdtempSync(join(tmpdir(), "fusion-contract-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, verifyCommand: verify, reviewMode: script.mode ?? "static",
    push: true, pr: true, draftPr: script.draftPr ?? false, ...(script.deliverUnverified === false ? {} : { deliverUnverified: true }),
    ...(script.maxRepairs !== undefined ? { maxRepairIterations: script.maxRepairs } : {}),
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        const specCheck = script.rulings ? undefined : upholdSpecCheck(text);
        if (specCheck) return { text: specCheck, stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "planner") return { text: json({ title: script.planTitle ?? "Set value to 42", summary: script.planSummary ?? "Write 42 into value.txt.", steps: ["write"], files: ["value.txt"], acceptanceCriteria: script.obligations ?? [CRITERION], verifyCommand: verify, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          const turn = coderPrompts.push(text) - 1;
          writeFileSync(join(options.cwd, "value.txt"), `${values[Math.min(turn, values.length - 1)]}\n`);
          for (const [name, content] of Object.entries(script.files ?? {})) writeFileSync(join(options.cwd, name), content);
          return { text: script.coder?.[Math.min(turn, script.coder.length - 1)] ?? DONE, stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        if (text.startsWith("Dispute adjudication.")) return { text: script.rulings?.shift() ?? unresolved, stopReason: "stop", toolCalls: 0, continuations: 0 };
        const turn = reviewerPrompts.push(text) - 1;
        return { text: script.reviews?.[turn] ?? approve, stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push({ type: e.type, message: e.message }),
  });
  const state = result.state as RunState;
  const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
  const report = readFileSync(result.reportPath, "utf8");
  const branches = git(gh.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean).sort();
  return { state, saved, report, events, coderPrompts, reviewerPrompts, gh, branches, mainHead: git(gh.remote, "rev-parse", "refs/heads/main") };
}

type Ran = Awaited<ReturnType<typeof run>>;

/** Nothing is merged: the base branch never moves, GitHub only ever sees one pull-request creation, and nothing reports a merge. */
function expectNoMerge(r: Ran, baseHead: string) {
  expect(r.mainHead).toBe(baseHead);
  // The only GitHub call is the pull-request creation itself (POST repos/<owner>/<repo>/pulls); no merge endpoint or `gh pr merge` is ever invoked.
  for (const call of r.gh.argv()) {
    expect(call.slice(0, 3)).toEqual(["api", "--method", "POST"]);
    expect(call[3]).toMatch(/^repos\/acme\/app\/pulls$/);
    expect(call).not.toContain("merge");
  }
  expect(r.gh.argv().length).toBeLessThanOrEqual(1);
}

/** An unverified draft: never approved, a draft PR whose body leads with the unverified notice and states the reviewer's real status. */
function expectUnverifiedDraft(r: Ran, review: string) {
  expect(r.state.approval).toBeUndefined();
  expect(r.state.deliveredAs).toBe("unverified");
  expect(r.state.prUrl).toBe("https://github.com/acme/app/pull/7");
  expect(r.saved.status).toMatchObject({ outcome: "unverified_delivery", delivery: "unverified_draft_pr", review });
  expect(r.saved.status!.review).not.toBe("approved");
  const [request] = r.gh.requests();
  expect(request!.draft).toBe(true);
  expect(request!.body.startsWith("> **UNVERIFIED DELIVERY: not accepted.**")).toBe(true);
  expect(request!.body).toContain(`review ${review}`);
  expect(request!.body).not.toMatch(/review approved|\*\*approve\*\*/);
  expect(request!.body).toContain("### Outstanding (not resolved by this run)");
  expect(r.report).toContain("- **Delivery outcome:** unverified_delivery");
}

const baseOf = (gh: GitHub) => git(gh.remote, "rev-parse", "refs/heads/main");

describe("delivery contract: verified delivery", () => {
  it("delivers approved, verified work as the requested pull request and reports it verified", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({}, gh);
    expect(r.state.outcome).toBe("success");
    expect(r.state.deliveredAs).toBe("verified");
    expect(r.saved.status).toEqual({ execution: "completed", verification: "passed", review: "approved", delivery: "verified", outcome: "verified_delivery", outstanding: [] });
    expect(r.gh.requests()).toHaveLength(1);
    expect(r.gh.requests()[0]!.draft).toBe(false);
    expect(r.gh.requests()[0]!.body).not.toContain("UNVERIFIED");
    expectNoMerge(r, base);
  });

  it("delivers verified work after corrective coding: a review defect reaches the coder, the fix is re-reviewed and approved", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({ values: ["42 extra", "42"], verify: "grep -q 42 value.txt", reviews: [revise(REAL), approve] }, gh);
    expect(r.coderPrompts).toHaveLength(2);
    expect(r.coderPrompts[1]).toContain("value.txt has text after 42");
    expect(r.state.outcome).toBe("success");
    expect(r.saved.status).toMatchObject({ outcome: "verified_delivery", review: "approved", verification: "passed" });
    expect(git(gh.remote, "show", `${r.state.commit}:value.txt`)).toBe("42");
    expectNoMerge(r, base);
  });
});

describe("delivery contract: unverified draft delivery", () => {
  it("delivers a draft after the reviewer's assessment stays incomplete, disclosing the unassessed criterion", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({ reviews: [omitsLast, omitsLast, omitsLast] }, gh);
    expect(r.state.outcome).toBe("review_escalated");
    expectUnverifiedDraft(r, "incomplete");
    expect(r.saved.status!.execution).toBe("completed");
    expect(r.saved.status!.verification).toBe("passed");
    expect(r.saved.status!.outstanding.some((item) => item.startsWith(`criterion ${CRITERIA} not assessed by the reviewer`))).toBe(true);
    expect(r.gh.requests()[0]!.body).toContain(`criterion ${CRITERIA} not assessed by the reviewer`);
    expectNoMerge(r, base);
  });

  it("delivers a draft after an unresolved disagreement between coder and reviewer, disclosing the open dispute", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({ coder: [DONE, dispute], reviews: [revise(WRONG)], rulings: [unresolved] }, gh);
    expect(r.state.outcome).toBe("review_escalated");
    expectUnverifiedDraft(r, "disputed");
    expect(r.saved.status!.outstanding.some((item) => item.includes("R1-F1 unresolved"))).toBe(true);
    expectNoMerge(r, base);
  });

  /*
  FNXC:AutonomousRunDeliveryContract 2026-12-25-06:18:
  R9-N1: a confirmed finding withheld because it rests on a contradiction the reviewer insisted on is not an execution failure; the candidate is still delivered as an unverified draft that discloses the open finding and the contradiction, and nothing is approved.
  */
  it("delivers a draft after the reviewer insists on a contradictory requirement judgement, disclosing the withheld finding", async () => {
    const task = "Make value.txt contain 42.\n\n- value.txt holds the number 42.\n- value.txt ends with exactly one newline.";
    const gh = fakeGitHub({}, task);
    const base = baseOf(gh);
    const obligations = ["[S-001, S-002] value.txt holds the number 42", "[S-002, S-003] value.txt holds 42 followed by exactly one newline"];
    const finding = { ...REAL, criteria: [2, 3] };
    const contradictory = json({ verdict: "revise", summary: "Wrong value.", issues: [], findings: [finding],
      criteria: criteria([3], 1 + obligations.length + STANDARD_CRITERIA.length).map((c) => ({ ...c, ...(c.id === 2 ? { requirements: { "S-001": true, "S-002": true } } : c.id === 3 ? { requirements: { "S-002": false, "S-003": true } } : {}) })) });
    const r = await run({ task, obligations, mode: "probe", values: ["42 extra"], verify: "grep -q 42 value.txt", reviews: [contradictory, contradictory] }, gh);
    expect(r.state.outcome, r.state.failureReason).toBe("review_escalated");
    expect(r.saved.reviews[0]!.requirementConsistency).toMatchObject({ restated: true, withheldFindings: ["R1k-F1"] });
    expect(r.coderPrompts).toHaveLength(1);
    expectUnverifiedDraft(r, "disputed");
    expect(r.gh.requests()[0]!.body).toContain("open finding R1k-F1 (major, reproduced by the controller");
    expect(r.gh.requests()[0]!.body).toContain("S-002 met under criteria 2 and unmet under criteria 3");
    expectNoMerge(r, base);
  });

  // FNXC:AutonomousRunSpecCheck 2026-12-25-20:58: LV10-1, a reproducible finding the specification check cannot settle is withheld from the coder; the run abstains, and the candidate is still delivered as an unverified draft that discloses the open finding.
  it("delivers a draft after the controller's specification check of a reproducible, unquoted finding is unresolved, disclosing the withheld finding", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({ mode: "probe", reviews: [revise(WRONG)], rulings: [unresolved] }, gh);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.saved.disputes?.[0]).toMatchObject({ origin: "controller", rulings: [expect.objectContaining({ decision: "unresolved" })] });
    expect(r.coderPrompts).toHaveLength(1);
    expectUnverifiedDraft(r, "disputed");
    expect(r.gh.requests()[0]!.body).toContain("open finding R1-F1 (major, reproduced by the controller");
    expect(r.gh.requests()[0]!.body).toContain("dispute D1: R1-F1 unresolved");
    expectNoMerge(r, base);
  });

  it("delivers a draft that discloses a functional defect still failing verification after the repair budget", async () => {
    const gh = fakeGitHub();
    const base = baseOf(gh);
    const r = await run({ values: ["40"], maxRepairs: 1 }, gh);
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureKind).toBe("candidate");
    expectUnverifiedDraft(r, "not_reached");
    expect(r.saved.status).toMatchObject({ execution: "completed", verification: "failed" });
    expect(r.saved.status!.outstanding[0]).toMatch(/^verification failed: `grep -qx 42 value.txt` exited 1/);
    expect(r.gh.requests()[0]!.body).toContain("verification failed: `grep -qx 42 value.txt` exited 1");
    expect(git(gh.remote, "show", `${r.state.commit}:value.txt`)).toBe("40");
    expectNoMerge(r, base);
  });

  it("control: with verified-only delivery (deliverUnverified off) the same incomplete review publishes nothing", async () => {
    const gh = fakeGitHub();
    const r = await run({ reviews: [omitsLast, omitsLast, omitsLast], deliverUnverified: false }, gh);
    expect(r.state.outcome).toBe("review_escalated");
    expect(r.branches).toEqual(["main"]);
    expect(r.gh.argv()).toEqual([]);
    expect(r.saved.status).toMatchObject({ outcome: "not_delivered", delivery: "withheld", review: "incomplete" });
  });
});

describe("delivery contract: execution failures publish nothing", () => {
  it("containment: a change outside the authorized scope stalls the run and nothing is pushed or proposed", async () => {
    const gh = fakeGitHub();
    const r = await run({ files: { ".gitattributes": "value.txt diff=hide\n" } }, gh);
    expect(r.state.outcome).toBe("stalled");
    expect(r.branches).toEqual(["main"]);
    expect(r.gh.argv()).toEqual([]);
    expect(r.saved.status).toMatchObject({ execution: "failed", outcome: "execution_failure" });
    expect(unverifiedDeliveryEligibility(r.saved).eligible).toBe(false);
  });

  it("infrastructure: a remote that rejects the push leaves no pull request and the candidate in the run directory", async () => {
    const gh = fakeGitHub();
    writeFileSync(join(gh.remote, "hooks", "pre-receive"), "#!/bin/sh\necho permission denied >&2\nexit 1\n");
    chmodSync(join(gh.remote, "hooks", "pre-receive"), 0o755);
    const r = await run({ reviews: [omitsLast, omitsLast, omitsLast] }, gh);
    expect(r.gh.argv()).toEqual([]);
    expect(r.branches).toEqual(["main"]);
    expect(r.state.prUrl).toBeUndefined();
    // A rejected push is an infrastructure failure the run may retry on --resume; it is an execution failure either way, never a delivery.
    expect(r.saved.status).toMatchObject({ execution: "interrupted", delivery: "refused", outcome: "execution_failure" });
    expect(existsSync(join(r.state.runDir, "candidate.patch"))).toBe(true);
  });

  it("integrity: a pull request GitHub reports for the wrong head fails closed, with no second publication attempt", async () => {
    const gh = fakeGitHub({ headSha: "0".repeat(40) });
    const r = await run({}, gh);
    expect(r.state.outcome).toBe("failed");
    expect(r.state.prUrl).toBeUndefined();
    expect(r.gh.requests()).toHaveLength(1);
    expect(r.events.some((e) => e.type === "delivered-unverified")).toBe(false);
    // The branch was pushed before GitHub's answer was checked, but the delivery is refused, never reported as verified.
    expect(r.saved.status).toMatchObject({ execution: "failed", delivery: "refused", outcome: "execution_failure" });
  });

  it.each([
    ["an approved candidate", { reviews: [approve] }],
    ["an unverified candidate", { reviews: [omitsLast, omitsLast, omitsLast] }],
  ])("credentials: %s that adds a token-shaped credential is never published, and the report never repeats it", async (_name, script) => {
    const gh = fakeGitHub();
    const r = await run({ ...script, files: { "config.txt": `token=${GITHUB_TOKEN_SHAPE}\n` }, changes: { "config.txt": "A" } }, gh);
    expect(r.branches).toEqual(["main"]);
    expect(r.gh.argv()).toEqual([]);
    expect(r.state.prUrl).toBeUndefined();
    expect(r.state.pushed).toBeFalsy();
    const refusal = r.state.failureReason ?? r.state.deliveryRefused ?? "";
    expect(`${refusal} ${r.state.deliveryRefused ?? ""}`).toContain("refusing to publish: the candidate adds credential material (GitHub token in config.txt (commit ");
    expect(r.saved.status).toMatchObject({ execution: "failed", outcome: "execution_failure" });
    expect(r.report).not.toContain(GITHUB_TOKEN_SHAPE);
    expect(readFileSync(join(r.state.runDir, "state.json"), "utf8")).not.toContain(GITHUB_TOKEN_SHAPE);
    expect(r.report).not.toContain("UNVERIFIED DELIVERY");
  });

  it("credentials: the value of a credential in the controller's environment is never published", async () => {
    const name = "FUSION_CONTRACT_TEST_TOKEN";
    const value = `v-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    process.env[name] = value;
    restores.push(() => { delete process.env[name]; });
    const gh = fakeGitHub();
    const r = await run({ files: { "config.txt": `key: ${value}\n` }, changes: { "config.txt": "A" } }, gh);
    expect(r.branches).toEqual(["main"]);
    expect(r.gh.argv()).toEqual([]);
    expect(r.state.failureReason).toContain(`value of the controller's ${name} in config.txt`);
    expect(r.report).not.toContain(value);
  });
});

/*
FNXC:AutonomousRunDeliveryContract 2026-12-25-04:18:
D1-CRED operator ruling (DealSpec#23 8055324075): the publication gate covers everything that becomes reachable remotely (every outgoing blob as bytes, every commit message and identity) and the pull-request title and body, before anything is pushed, on both routes; diagnostics name the location and variable, never the value.
*/
describe("delivery contract: the whole outgoing candidate is checked for controller credentials before anything is published", () => {
  const NAME = "FUSION_CONTRACT_SECRET_TOKEN";
  const routes: Array<[string, Script]> = [["verified route", { reviews: [approve] }], ["unverified route", { reviews: [omitsLast, omitsLast, omitsLast] }]];
  const withValue = () => {
    const value = `cv-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    process.env[NAME] = value;
    restores.push(() => { delete process.env[NAME]; });
    return value;
  };
  const expectNothingPublished = (r: Ran, value: string, where: string) => {
    expect(r.branches).toEqual(["main"]);
    expect(r.gh.argv()).toEqual([]);
    expect(r.state.prUrl).toBeUndefined();
    expect(r.state.failureReason).toContain(`value of the controller's ${NAME} in ${where}`);
    // The refusal names the location and variable only (the planner's own text stays in the local plan record, never in a diagnostic or on the remote).
    for (const text of [r.state.failureReason ?? "", r.state.deliveryRefused ?? "", JSON.stringify(r.saved.status), JSON.stringify(r.gh.requests())]) expect(text).not.toContain(value);
    expect(r.saved.status).toMatchObject({ outcome: "execution_failure" });
  };

  it("scans every outgoing commit's blobs as bytes (binary, added then removed) and the base content on an empty remote", async () => {
    const value = withValue();
    const repo = mkdtempSync(join(tmpdir(), "fusion-contract-outgoing-"));
    git(repo, "init", "-q", "-b", "main");
    const commitAll = (message: string) => { git(repo, "add", "-A"); git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", message); return git(repo, "rev-parse", "HEAD"); };
    writeFileSync(join(repo, "base.txt"), "base\n");
    const base = commitAll("base");
    writeFileSync(join(repo, "blob.bin"), Buffer.concat([Buffer.from([0, 255, 0, 1]), Buffer.from(value), Buffer.from([0, 0, 7])]));
    commitAll("add binary");
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(join(repo, "note.txt"), `${value}\n`);
    commitAll("replace");
    rmSync(join(repo, "note.txt"));
    const head = commitAll("remove the note again");
    const found = credentialExposures(await outgoingContent(repo, base, head, false));
    expect(found.map((f) => f.path).sort()).toEqual([expect.stringMatching(/^blob\.bin \(commit [0-9a-f]{12}\)$/), expect.stringMatching(/^note\.txt \(commit [0-9a-f]{12}\)$/)].sort());
    expect(JSON.stringify(found)).not.toContain(value);
    // The final tree is clean, yet history would publish both; a remote that already has the base does not re-scan base content.
    expect(credentialExposures([{ where: "final tree", bytes: readFileSync(join(repo, "blob.bin")) }])).toEqual([]);
    const repo2 = mkdtempSync(join(tmpdir(), "fusion-contract-outgoing-"));
    git(repo2, "init", "-q", "-b", "main");
    writeFileSync(join(repo2, "seed.txt"), `${value}\n`);
    git(repo2, "add", "-A"); git(repo2, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "seed");
    const seed = git(repo2, "rev-parse", "HEAD");
    expect(credentialExposures(await outgoingContent(repo2, seed, seed, true)).map((f) => f.path)).toEqual([expect.stringMatching(/^seed\.txt/)]);
    expect(credentialExposures(await outgoingContent(repo2, seed, seed, false))).toEqual([]);
  });

  it.each(routes)("%s: a value only in the commit message", async (_route, script) => {
    const value = withValue();
    const r = await run({ ...script, planTitle: `Set value ${value}` });
    expectNothingPublished(r, value, "commit ");
  });

  it.each(routes)("%s: a value only in the pull-request body, refused before the branch is pushed", async (_route, script) => {
    const value = withValue();
    const r = await run({ ...script, planSummary: `Summary mentioning ${value}` });
    expectNothingPublished(r, value, "pull request body");
  });

  it("control: the same runs without the value publish normally", async () => {
    withValue();
    const r = await run({ reviews: [approve], files: { "notes.txt": "ordinary\n" }, changes: { "notes.txt": "A" }, planSummary: "An ordinary summary" });
    expect(r.state.outcome).toBe("success");
    expect(r.state.prUrl).toBe("https://github.com/acme/app/pull/7");
  });
});

describe("delivery contract: status classification is never upgraded", () => {
  it("classifies a state written before the contract from its own fields: an unverified delivery is never verified", () => {
    const legacy = { outcome: "failed", failureReason: "verification still failing after 1 repair attempts: grep", failureRecoverable: false, verifications: [{ passed: false, command: "grep", exitCode: 1 }], reviews: [],
      deliveredAs: "unverified", pushed: true, prUrl: "https://github.com/acme/app/pull/7", delivery: { push: true, pr: true, draftPr: false }, phase: "done", completedPhases: [] } as unknown as RunState;
    expect(runStatus(legacy)).toMatchObject({ outcome: "unverified_delivery", review: "not_reached", verification: "failed" });
    expect(renderReport({ ...legacy, task: "t", runId: "r", repo: "x", filesChanged: [], models: { planner: "p", coder: "c", reviewer: "r" }, usage: { planner: emptyUsage(), coder: emptyUsage(), reviewer: emptyUsage() } } as unknown as RunState)).toContain("- **Delivery outcome:** unverified_delivery");
  });
});
