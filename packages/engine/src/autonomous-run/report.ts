/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Final report for an autonomous run, written to `<runDir>/report.md` and reused as the pull-request body.
 * It states measured facts only: verification commands and exit codes the controller observed, reviewer verdicts, files changed, provider-reported usage. It never claims success the controller did not verify.
 */
import { resumeDisposition, type RunState } from "./pipeline.js";
import type { ReviewFinding } from "./findings.js";
import { effectiveEscalations } from "./reasoning.js";
import { executionMetrics } from "./execution-metrics.js";
import { runStatus } from "./run-status.js";

function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : `$${value.toFixed(4)}`;
}

/**
 * FNXC:AutonomousRunSpecOnly 2026-12-23-19:25:
 * The report distinguishes passing available tests and internal review from independently established correctness, so a spec-only delivery is never read as oracle-proven.
 * Spec-only: no operator checks were planned (no OP requirement rows) or the approval evidence records oracle "none".
 */
function verificationBasis(state: RunState): string[] {
  const operatorRows = state.requirements?.filter(r => r.source === "operator").length ?? 0;
  if (state.behaviorEvidence?.oracle === "none" || (state.requirements && operatorRows === 0)) {
    return ["- **Verification basis:** spec-only — repository and generated tests run by the controller plus internal review; no operator oracle was supplied, so correctness is not independently established"];
  }
  if (operatorRows) return [`- **Verification basis:** operator oracle — ${operatorRows} operator behavioral check(s) observed by the controller, plus repository tests and internal review`];
  return [];
}

export function renderReport(state: RunState, options: { forPullRequest?: boolean } = {}): string {
  const lines: string[] = [];
  const title = state.plan?.title ?? state.task.split("\n")[0];
  if (!options.forPullRequest) lines.push(`# Fusion run report: ${title}`, "");
  const outcome = state.outcome ?? "in progress";
  // FNXC:AutonomousRunDelivery 2026-12-23-18:07: an unverified delivery says so before anything else, so a reader of the draft PR cannot mistake it for accepted work.
  if (state.deliveredAs === "unverified") {
    lines.push(`> **UNVERIFIED DELIVERY: not accepted.** Fusion did not complete verified, approved delivery (outcome: ${outcome}). This draft contains the candidate as it stood. Read the verification and review sections below for failed and unverified requirements. No independent acceptance has taken place. Do not merge without human review.`, "");
  }
  /*
  FNXC:AutonomousRunDeliveryContract 2026-12-25-03:48:
  Four independent statuses and the delivery outcome lead the report and the pull-request body; an unverified delivery lists everything outstanding before any other detail.
  The review status is the reviewer's, never inferred from delivery: a delivered draft with open findings reads "review: changes_requested" (or incomplete, disputed), never approved.
  */
  const status = runStatus(state);
  lines.push(
    `- **Delivery outcome:** ${status.outcome}`,
    `- **Status:** execution ${status.execution}; verification ${status.verification}; review ${status.review}; delivery ${status.delivery}`,
  );
  if (status.outcome !== "verified_delivery" && status.outstanding.length && state.outcome !== undefined) {
    lines.push("", "### Outstanding (not resolved by this run)", "", ...status.outstanding.map((item) => `- ${item.replace(/\s+/g, " ")}`), "");
  }
  lines.push(
    `- **Execution outcome:** ${executionOutcome(state)}`,
    `- **Outcome:** ${outcome}${state.failureReason ? ` — ${state.failureReason}` : ""}`,
    ...(state.provenance ? [`- **Provenance:** engine ${state.provenance.engineVersion ?? "unknown"} @ ${state.provenance.engineRevision}; task sha256 ${state.provenance.taskSha256.slice(0, 16)}…${state.provenance.parentRunId ? `; parent run ${state.provenance.parentRunId}` : ""}${options.forPullRequest ? "" : `; manifest ${state.provenance.manifest}`}`] : []),
    ...(state.failureClass ? [`- **Provider failure class:** ${state.failureClass}${state.failureClass === "policy_refusal" ? " (terminal: not retried, rephrased or rerouted; needs operator review)" : ""}${evidenceNote(state.failureEvidence)}`] : []),
    ...verificationBasis(state),
    `- **Run:** \`${state.runId}\``,
    `- **Repository:** ${state.repo}`,
  );
  // FNXC:AutonomousRunIntegration 2026-12-23-19:15: staged runs state which plan tasks the controller verified, so a partial or unverified delivery names exactly what was and was not verified.
  if (state.plan?.tasks?.length) {
    const verified = state.plan.tasks.filter(t => state.taskProgress?.[t.id]?.status === "verified").map(t => t.id);
    const open = state.plan.tasks.filter(t => !verified.includes(t.id)).map(t => t.id);
    lines.push(`- **Staged tasks:** ${verified.length}/${state.plan.tasks.length} verified${verified.length ? ` (${verified.join(", ")})` : ""}${open.length ? `; not verified: ${open.join(", ")}` : ""}${state.replans?.length ? `; ${state.replans.length} replan(s)` : ""}`);
  }
  if (state.workspace) lines.push(`- **Branch:** \`${state.workspace.branch}\` (base \`${state.workspace.baseBranch}\`)${state.commit ? `, commit \`${state.commit.slice(0, 12)}\`` : ""}`);
  if (state.prUrl) lines.push(`- **Pull request:** ${state.prUrl}`);
  else if (state.pushed) lines.push("- **Pushed:** yes");
  if (state.durationMs) lines.push(`- **Duration:** ${Math.round(state.durationMs / 1000)}s`);
  lines.push("", "## Assignment", "", state.task, "");

  if (state.plan) {
    lines.push("## Plan", "", state.plan.summary || "(no summary)", "");
    state.plan.steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
    lines.push("");
  }

  lines.push("## Files changed", "");
  if (state.filesChanged.length === 0) lines.push("(none)");
  else state.filesChanged.forEach((file) => lines.push(`- \`${file}\``));
  lines.push("");

  lines.push("## Verification (run by the controller, not the coding agent)", "");
  if (state.verifications.length === 0) lines.push("No automated verification command was available.");
  for (const v of state.verifications) {
    lines.push(`- attempt ${v.iteration + 1}: \`${v.command}\` → ${v.passed ? "PASSED" : v.timedOut ? "TIMED OUT" : `FAILED (exit ${v.exitCode})`} in ${Math.round(v.durationMs / 1000)}s; evidence ${v.evidenceKind ?? "legacy/unknown"}, tests ${v.testCountProven === true ? "executed" : "not established"}${v.evidenceNote ? ` (${v.evidenceNote})` : ""}${v.inadequateVerifier ? "; verifier rejected as inadequate and replaced, not a repair" : ""}`);
  }
  // FNXC:AutonomousRunVerification 2026-12-23-23:28: an inadequate verifier is reported as the verifier's fault, by name, never as a coder failure.
  if (state.rejectedVerifiers?.length) lines.push(`- rejected verifiers (exited 0 without recognizable test or static-analysis evidence): ${state.rejectedVerifiers.map((c) => `\`${c}\``).join(", ")}${state.verifyCommand && !state.rejectedVerifiers.includes(state.verifyCommand) ? `; replaced by \`${state.verifyCommand}\` (${state.verifySource ?? "unknown source"})` : ""}`);
  // FNXC:AutonomousRunDelivery 2026-12-21-19:12: the gating re-run on a clean checkout of the delivery commit, and the ignored inputs it excluded (Codex acceptance F2).
  const clean = state.cleanVerification;
  if (clean) {
    const v = clean.record;
    lines.push(`- clean checkout of commit \`${clean.commit.slice(0, 12)}\` (base + approved patch, no ignored or untracked files${clean.install ? `; install re-run: \`${clean.install.command}\` → exit ${clean.install.timedOut ? "timeout" : clean.install.exitCode}` : ""}): \`${v.command}\` → ${v.passed ? "PASSED" : v.timedOut ? "TIMED OUT" : `FAILED (exit ${v.exitCode})`} in ${Math.round(v.durationMs / 1000)}s; evidence ${v.evidenceKind ?? "legacy/unknown"}, tests ${v.testCountProven === true ? "executed" : "not established"}`);
    const more = clean.excluded.truncated ? " (list truncated)" : "";
    if (clean.excluded.other.length) lines.push(`- excluded inputs: ignored files present in the workspace, not delivered and absent from the clean checkout${more}: ${clean.excluded.other.map((p) => `\`${p}\``).join(", ")}`);
    if (clean.excluded.generated.length) lines.push(`- excluded generated artifacts (not delivered; ${clean.install ? "rebuilt by the install command in the clean checkout" : "not rebuilt: no install command"})${more}: ${clean.excluded.generated.map((p) => `\`${p}\``).join(", ")}`);
    lines.push("- not covered by the clean checkout: inputs outside the tree (the run's Python environment, package caches, toolchains)");
  }
  lines.push("");

  /*
  FNXC:AutonomousRunVerification 2026-12-22-02:07:
  The operator behavioral check is what authorizes delivery, so the report states it: per criterion, how many operator cases and generated inputs the candidate tree matched, and the policy, tree and challenge digests that bind the evidence.
  Inputs and outputs stay as digests (the challenge-derived inputs are private); a failed check never reaches approval and is reported as the run's failure reason.
  */
  if (state.behaviorEvidence?.oracle === "none") {
    const evidence = state.behaviorEvidence;
    lines.push("## Operator behavioral check", "");
    lines.push(`- none supplied (spec-only run): the approved tree \`${evidence.tree.slice(0, 12)}\` passed controller verification and the evidence-validated review, which is not independently established correctness`, "");
  } else if (state.behaviorEvidence) {
    const evidence = state.behaviorEvidence;
    lines.push("## Operator behavioral check (run by the controller on the approved tree)", "");
    lines.push(`- tree \`${evidence.tree.slice(0, 12)}\`, base \`${evidence.baseCommit.slice(0, 12)}\`, operator policy \`${evidence.policyDigest.slice(0, 12)}\`, post-freeze challenge \`${evidence.challenge.secretDigest.slice(0, 12)}\` (${evidence.challenge.replayed} earlier failing input(s) replayed)`);
    const criteria = [...new Set(evidence.observations.map((o) => o.criterion))];
    for (const criterion of criteria) {
      const observed = evidence.observations.filter((o) => o.criterion === criterion);
      const generated = observed.filter((o) => o.procedure.startsWith("property:")).length;
      lines.push(`- ${criterion}: ${observed.length - generated} operator case(s) and ${generated} generated input(s) matched the operator's expected output`);
    }
    lines.push("");
  }

  if (state.differential) {
    lines.push("## Behavioral differential (base vs candidate, run by the controller)", "");
    if (state.differential.disabledReason) lines.push(`Disabled: ${state.differential.disabledReason}`);
    else {
      lines.push(`Spec source: ${state.differential.source}. Self-check (base vs base): ${state.differential.selfCheck?.checked ?? 0} inputs, ${state.differential.selfCheck?.passed ? "clean" : "FAILED"}.`);
      for (const [i, d] of (state.differentials ?? []).entries()) lines.push(`- run ${i + 1}: ${d.passed ? "PASSED" : "FAILED"}, ${d.checked} inputs in ${d.seconds}s${d.error ? ` (${d.error.slice(0, 160)})` : ""}`);
      const last = state.differentials?.at(-1);
      if (last) lines.push("", "```", last.text, "```");
    }
    lines.push("");
  }

  // FNXC:AutonomousRunStagnation 2026-12-21-09:35: a stalled run states which loop stopped, the kind of stall and the hashes, rounds or commands behind it.
  if (state.stagnation) {
    lines.push("## Stagnation", "", `- **${state.stagnation.kind}** in the ${state.stagnation.phase} loop: ${state.stagnation.message}`, ...state.stagnation.evidence.map((e) => `  - ${e}`), "");
  }

  if (state.requirements?.length) {
    lines.push("## Requirement traceability (operator proof versus reviewer assessment)", "");
    lines.push("| Stable ID | Origin | Review index | Requirement | Latest review | Independent proof |", "|---|---|---:|---|---|---|");
    const safe = (v: string) => v.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 280);
    for (const r of state.requirements) {
      const reviewer = r.review ? `${r.review.met ? "met" : "unmet"} (round ${r.review.round}): ${safe(r.review.evidence || "no citation")}` : "not assessed";
      const proof = r.controllerProof && state.approval?.tree === r.controllerProof.tree && state.behaviorEvidence?.tree === r.controllerProof.tree
        ? `operator behavior on \`${r.controllerProof.tree.slice(0, 12)}\`` : "not independently proven by the operator contract";
      lines.push(`| ${r.id} | ${r.source} | ${r.reviewIndex} | ${safe(r.criterion)} | ${reviewer} | ${proof} |`);
    }
    lines.push("", "Reviewer comments and citations describe model assessments; they are not independent controller-observed proof. Successful whole-suite verification is project-level context, not a per-requirement proof unless separately linked.", "");
  }
  lines.push("## Independent review", "");
  // FNXC:AutonomousRunSandbox 2026-12-21-19:14: the report states how reviewer reproductions were isolated, including an operator's opt-in to run them unsandboxed.
  const sb = state.commandSandbox;
  if (sb) lines.push(sb.kind !== "none" ? `Reviewer reproductions ran in an OS sandbox (${sb.kind}${sb.limits ? `; cgroup ${sb.limits.cgroup} limits: ${sb.limits.memoryBytes / 1024 / 1024} MiB, ${sb.limits.pids} processes, ${sb.limits.cpuQuotaUs / sb.limits.cpuPeriodUs} CPUs per command${sb.limits.run ? `, ${sb.limits.run.memoryBytes / 1024 / 1024} MiB, ${sb.limits.run.pids} processes, ${sb.limits.run.cpuQuotaUs / sb.limits.run.cpuPeriodUs} CPUs per run, at most ${sb.limits.maxConcurrentRuns} runs per host` : ""}` : ""}).` : sb.allowUnsandboxed ? `**Reviewer reproductions ran UNSANDBOXED** (--allow-unsandboxed-commands; no OS sandbox: ${sb.reason ?? "unknown"}).` : `No OS sandbox was available (${sb.reason ?? "unknown"}); reviewer reproductions were not run and stay unverified.`, "");
  if (state.reviews.length === 0) lines.push("No review was performed.");
  for (const r of state.reviews) {
    lines.push(`- round ${r.round}: **${r.verdict}** — ${r.summary || "(no summary)"}`);
    if (r.conflictGenuine !== undefined) lines.push(`  - coder's conflict claim ${r.conflictGenuine ? "CONFIRMED" : "refuted"}: ${r.conflictAssessment ?? "(no assessment)"}`);
    // FNXC:AutonomousRunReviewFindings 2026-12-21-09:16: structured rounds list every finding with the controller's validation, so false positives and unvalidated judgments are visible; legacy rounds keep their free-text issues.
    if (r.findings) {
      if (r.escalation) lines.push(`  - **escalated to the operator:** ${r.escalation}`);
      if (r.recheck) lines.push("  - the reviewer was asked to re-check refuted or incomplete findings once");
      r.findings.forEach((f) => lines.push(`  - \`${f.id}\` ${f.severity} ${f.kind}${f.escalate ? " (escalate)" : ""}${f.criteria.length ? `, criteria ${f.criteria.join(", ")}` : ""}${f.file ? `, ${f.file}${f.line ? `:${f.line}` : ""}` : ""}: ${f.summary} — ${validationText(f)}`));
      if (r.falsePositives?.length) lines.push(`  - false positives (reproduction exited 0 on the candidate): ${r.falsePositives.map((f) => `\`${f.id}\` \`${f.validation?.command ?? ""}\``).join(", ")}`);
      if (r.verdict === "revise" && !r.escalation) r.issues.filter((issue) => !issue.startsWith("[")).forEach((issue) => lines.push(`  - ${issue.split("\n")[0]}`));
    } else {
      if (r.issues.length) lines.push("  - free-text issues (no structured findings; not independently validated):");
      r.issues.forEach((issue) => lines.push(`  - ${issue}`));
    }
  }
  const criteria = state.plan?.acceptanceCriteria ?? [];
  const last = state.reviews[state.reviews.length - 1];
  if (criteria.length > 0 && last) {
    lines.push("", `### Acceptance criteria (final review, round ${last.round})`, "", "| # | Criterion | Met | Evidence |", "|---|---|---|---|");
    const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
    criteria.forEach((criterion, i) => {
      const result = last.criteria?.find((c) => c.id === i + 1);
      lines.push(`| ${i + 1} | ${cell(criterion)} | ${result ? (result.met ? "yes" : "**no**") : "not assessed"} | ${cell(result?.evidence ?? "")} |`);
    });
  }
  lines.push("");

  // FNXC:AutonomousRunTradeoff 2026-12-21-01:26: requirement conflicts and operator decisions are part of the run record, distinct from failures.
  if (state.tradeoffs?.length) {
    lines.push("## Requirement conflicts and operator decisions", "");
    for (const t of state.tradeoffs) {
      const decision = state.decisions?.find((d) => d.interruptId === t.id);
      lines.push(`- \`${t.id}\` raised by the ${t.raisedBy}${t.confirmation ? " (independently confirmed)" : ""}: criteria ${t.conflictingCriteria.join(" vs ")} — ${t.description}`);
      lines.push(`  - alternatives: ${t.alternatives.map((a) => `${a.id}${a.id === t.implemented ? "*" : ""}`).join(", ")}; recommended ${t.recommendation.alternative}; candidate ${t.candidateCommit ? `commit ${t.candidateCommit.slice(0, 12)} (refs/fusion/candidates/${t.id})` : "not committed"}`);
      lines.push(`  - decision: ${decision ? `**${decision.choice}** at ${decision.decidedAt}${decision.note ? ` — ${decision.note}` : ""}${decision.permitted?.length ? ` (+${decision.permitted.length} permitted differential rule(s))` : ""}` : state.interrupt?.id === t.id ? "**pending** — see tradeoff.md" : "none"}`);
    }
    lines.push("");
  }

  // FNXC:AutonomousRunDispute 2026-12-24-10:40: coder disputes of reviewer findings and their binding adjudications are part of the run record; an unresolved or pending one explains why nothing was delivered.
  if (state.disputes?.length) {
    const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
    lines.push("## Disputed findings and binding adjudications", "");
    for (const d of state.disputes) {
      lines.push(`- \`${d.id}\` (round ${d.round}): coder disputes ${d.findings.map((f) => `${f.id} (${oneLine(f.summary)})`).join(", ")}, citing "${oneLine(d.specQuote)}"`);
      if (d.status === "pending") lines.push("  - adjudication: **pending** (a resume adjudicates it once)");
      for (const r of d.rulings ?? []) lines.push(`  - ${r.findingId}: **${r.decision}**${r.basis ? ` (basis: "${oneLine(r.basis)}")` : ""}${r.rationale ? ` — ${oneLine(r.rationale)}` : ""}`);
    }
    lines.push("");
  }

  // FNXC:AutonomousRunReasoning 2026-12-21-02:00: the report shows the reasoning policy, each escalation with its trigger and cost at that moment, and usage per level, so escalation's incremental cost can be weighed against the outcome.
  const reasoning = state.reasoning;
  if (reasoning && (reasoning.mode === "adaptive" || Object.keys(reasoning.usageByLevel).length > 1)) {
    const total = Object.values(state.usage).reduce((sum, u) => sum + u.costUsd, 0);
    const effective = effectiveEscalations(reasoning);
    const noops = reasoning.escalations.length - effective.length;
    const first = effective[0];
    lines.push("## Reasoning effort", "", `- **Mode:** ${reasoning.mode}${reasoning.mode === "adaptive" ? ` (ladder ${reasoning.ladder.join(" → ")}, final ${reasoning.ladder[reasoning.rung]})` : ""}`);
    // Spend after the first escalation includes work the first rung would also have done; it bounds, not measures, the incremental cost.
    if (reasoning.mode === "adaptive") lines.push(`- **Escalations (coder only; planner and reviewer stay at the first rung):** ${effective.length}${noops ? ` (plus ${noops} with no effect on the coder)` : ""}${reasoning.suppressed?.length ? `; ${reasoning.suppressed.length} trigger(s) suppressed while an escalation awaited review` : ""}${first ? `; spent after the first escalation $${(total - first.costUsdBefore).toFixed(4)} of $${total.toFixed(4)} total (an upper bound on its incremental cost)` : ""}`);
    for (const e of reasoning.escalations) {
      const effect = e.noop ? ` (no effect: coder stays at ${e.effectiveCoderLevel ?? "its level"})` : e.effectiveCoderLevel && e.effectiveCoderLevel !== e.to ? ` (coder clamped to ${e.effectiveCoderLevel})` : "";
      const result = [e.claimConfirmed === undefined ? "" : `claim ${e.claimConfirmed ? "confirmed" : "refuted"}`, e.outcome ? `next review of escalated work (round ${e.firstReviewAfter}): ${e.outcome}` : "no review of escalated work"].filter(Boolean).join("; ");
      lines.push(`  - ${e.at.slice(11, 19)} ${e.from} → ${e.to}${effect}: ${e.trigger} — ${e.detail} (run cost so far $${e.costUsdBefore.toFixed(4)}; ${result})`);
    }
    lines.push("", "| Role @ thinking level | Model calls | Input tokens | Output tokens | Cost |", "|---|---|---|---|---|");
    for (const [key, u] of Object.entries(reasoning.usageByRoleLevel ?? reasoning.usageByLevel)) lines.push(`| ${key} | ${u.modelCalls} | ${u.inputTokens} | ${u.outputTokens} | $${u.costUsd.toFixed(4)} |`);
    lines.push("");
  }

  // FNXC:AutonomousRunRepoMap 2026-12-21-02:48: report what the ranked repository map cost (tokens, build time) and which files it ranked first, so its effect can be compared with --no-repo-map runs.
  if (state.repoMap) {
    lines.push("## Repository map", "");
    if ("disabledReason" in state.repoMap) lines.push(`No repository map: ${state.repoMap.disabledReason}.`, "");
    else lines.push(`- ${state.repoMap.tokens} tokens (estimated) from ${state.repoMap.tagCount} symbol tags over ${state.repoMap.files}${state.repoMap.truncated ? "+ (only the first 5000 paths were mapped)" : ""} files, built in ${state.repoMap.seconds.toFixed(2)}s; given to planner and coder${options.forPullRequest ? "" : " (`repo-map.txt`)"}.`, `- Top-ranked files: ${state.repoMap.topFiles.join(", ")}`, "");
  }

  // FNXC:AutonomousRunBrowserReview 2026-12-21-02:26: frontend runs report the controller smoke results, the reviewer's browser commands and every criterion the controller turned unmet for missing or contradicting browser evidence.
  if (state.frontend) {
    lines.push("## Browser review", "");
    if (state.frontend.disabledReason) lines.push(`Browser review was off: ${state.frontend.disabledReason}.`, "");
    else lines.push(`- **App:** \`${state.frontend.spec?.start}\` → ${state.frontend.spec?.url}`, `- **Criteria needing browser evidence:** ${state.frontend.criteria.join(", ")}`, "");
    for (const b of state.browserReviews ?? []) {
      const smoke = b.smoke;
      lines.push(`- Round ${b.round}: ${b.error ? `app not exercisable (${b.error.slice(0, 200)})` : `smoke: ${smoke?.pageErrors.length ?? 0} page error(s), ${smoke?.consoleErrors.length ?? 0} console error(s), overflow at 375px ${smoke?.mobileOverflow === undefined ? "unknown" : smoke.mobileOverflow ? "yes" : "no"}${smoke?.incomplete?.length ? `, incomplete checks: ${smoke.incomplete.join(", ")}` : ""}`}; reviewer browser commands ${b.succeeded}/${b.commands} succeeded; ${b.evidenceRequested?.length ? `evidence requested again for criteria ${b.evidenceRequested.join(", ")}; ` : ""}${b.downgraded.length ? `criteria ${b.downgraded.join(", ")} turned unmet by the controller` : "no criteria overridden"}; ${b.screenshots.length} screenshot(s) in \`${b.evidenceDir}\``);
    }
    lines.push("");
  }

  lines.push("## Model usage (provider-reported tokens)", "", "| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |", "|---|---|---|---|---|---|---|---|---|");
  const total = { modelCalls: 0, toolCalls: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 };
  for (const role of ["planner", "coder", "reviewer"] as const) {
    const u = state.usage[role];
    for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += u[key] ?? 0;
    lines.push(`| ${role} | ${state.models[role] ?? "default"} | ${u.modelCalls} | ${u.toolCalls ?? 0} | ${u.inputTokens} | ${u.cachedInputTokens ?? 0} | ${u.cacheWriteTokens ?? 0} | ${u.outputTokens} | ${usd(u.costUsd)} |`);
  }
  lines.push(`| **total** | | ${total.modelCalls} | ${total.toolCalls} | ${total.inputTokens} | ${total.cachedInputTokens} | ${total.cacheWriteTokens} | ${total.outputTokens} | ${usd(total.costUsd)} |`, "");
  // This is a compact view of the same numeric-only export written to execution-metrics.json.
  const metrics = executionMetrics(state);
  if (metrics.perStageAndRole.length) {
    lines.push("### Execution efficiency by stage", "", "| Stage / role | Model calls | Turn wall time | Accounted cost |", "|---|---:|---:|---:|");
    for (const entry of metrics.perStageAndRole) {
      lines.push(`| ${entry.stage} / ${entry.role} | ${entry.modelCalls} | ${(entry.wallMs / 1000).toFixed(2)}s | ${entry.costUsd.toFixed(4)} |`);
    }
    lines.push("", "Turn wall time includes tools and continuations; pure model latency is not available. Guard-accounted cost is not an independently verified invoice.", "");
  }
  const compacted = (["planner", "coder", "reviewer"] as const).filter((role) => state.compactions?.[role] || state.compactionFailures?.[role]);
  if (compacted.length) lines.push(`Context compactions: ${compacted.map((role) => `${role} ${state.compactions?.[role] ?? 0}${state.compactionFailures?.[role] ? ` (${state.compactionFailures[role]} failed)` : ""}`).join(", ")}`, "");
  const repairs = state.verifications.filter((v) => !v.passed && !v.inadequateVerifier).length;
  lines.push(`Repair iterations (failed verifications fed back to the coder): ${repairs}`, "");
  // FNXC:AutonomousRunRecovery 2026-12-21-04:07: every resume is reported, so an operator can tell an uninterrupted result from a recovered one.
  if (state.resumes?.length) {
    lines.push(`Resumed ${state.resumes.length} time${state.resumes.length === 1 ? "" : "s"} (usage above counts completed turns only; interrupted requests are charged in the spending guard):`);
    for (const entry of state.resumes) {
      const step = entry.step ? `, continued at the ${entry.step} step` : "";
      const why = entry.reason ? ` — ${entry.reason.slice(0, 200)}` : "";
      lines.push(`- ${entry.at}: after ${entry.previous} in ${entry.phase}${step}${why}`);
    }
    lines.push("");
  }
  if (state.budget) {
    const b = state.budget;
    lines.push(
      "## Spending guard",
      "",
      `- Limit for this run: $${b.limitUsd.toFixed(4)} (prior ledger spend $${b.priorLedgerUsd.toFixed(4)})`,
      `- Committed: $${b.committedUsd.toFixed(6)}; still reserved (unsettled): $${b.pendingUsd.toFixed(6)}`,
      `- Requests reserved: ${b.reservations}, settled: ${b.settled}, refused: ${b.refused}${b.abandoned ? `; ${b.abandoned} left open by interrupted attempts, charged at their worst case ($${(b.abandonedUsd ?? 0).toFixed(6)})` : ""}`,
      ...(b.overruns || b.overrunUsd ? [`- **Overrun:** ${b.overruns ?? 0} request(s) cost more than their reservation, $${(b.overrunUsd ?? 0).toFixed(6)} above what was reserved${b.committedUsd > b.limitUsd + 1e-12 ? `; committed spend exceeds this run's limit by $${(b.committedUsd - b.limitUsd).toFixed(6)}` : ""}. The guard refused every later request; check the configured prices before resuming.`] : []),
      `- Prices (USD / 1M tokens): input ${b.pricing.inputPer1M}, cached ${b.pricing.cachedInputPer1M ?? b.pricing.inputPer1M}, output ${b.pricing.outputPer1M}; output cap ${b.maxOutputTokensPerCall} tokens/call`,
      "- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.",
      "",
    );
  }
  if (options.forPullRequest) lines.push("_Generated autonomously by `fn run`. Review before merging._");
  return `${lines.join("\n")}\n`;
}

/** Report suffix naming the signal behind a provider failure class and what the refusal guard did. */
function evidenceNote(evidence: RunState["failureEvidence"]): string {
  if (!evidence) return "";
  const parts = [`evidence: ${evidence.basis.replace("_", " ")}${evidence.detail ? ` \`${evidence.detail}\`` : ""}`];
  if (evidence.retriesSuppressed) parts.push(`runtime retries suppressed: ${evidence.retriesSuppressed}`);
  if (evidence.requestsBlocked) parts.push(`requests blocked before transport: ${evidence.requestsBlocked}`);
  return `; ${parts.join("; ")}`;
}

function validationText(f: ReviewFinding): string {
  const v = f.validation;
  if (!v) return "not validated";
  switch (v.status) {
    case "confirmed": return `confirmed by the controller (\`${v.command}\` exit ${v.exitCode})`;
    case "not_reproduced": return `not reproduced (\`${v.command}\` exit 0)`;
    case "unverified": return `unverified (${v.note ?? "inconclusive"}; counted as grounds)`;
    default: return f.severity === "minor" ? "advisory" : f.problems.length ? `not validated: ${f.problems.join("; ")}` : "reviewer judgment (no executable reproduction)";
  }
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-23-18:07:
 * Operator direction: execution outcomes distinguish verified delivery, unverified delivery, partial delivery, recoverable interruption, blocked execution and unrecoverable failure.
 * Unverified: delivered while the last verification passed but approval was not obtained. Partial: delivered while verification failed or never ran.
 */
export type ExecutionOutcome = "verified_delivery" | "unverified_delivery" | "partial_delivery" | "verified_local" | "recoverable_interruption" | "blocked" | "unrecoverable_failure";
export function executionOutcome(state: RunState): ExecutionOutcome {
  if (state.deliveredAs === "unverified") return state.verifications.at(-1)?.passed ? "unverified_delivery" : "partial_delivery";
  if (state.outcome === "success") return state.pushed ? "verified_delivery" : "verified_local";
  if (state.outcome === "blocked" || state.outcome === "tradeoff_required") return "blocked";
  if (state.outcome === undefined || resumeDisposition(state).resumable) return "recoverable_interruption";
  return "unrecoverable_failure";
}
