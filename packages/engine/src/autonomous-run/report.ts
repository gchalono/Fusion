/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Final report for an autonomous run, written to `<runDir>/report.md` and reused as the pull-request body.
 * It states measured facts only: verification commands and exit codes the controller observed, reviewer verdicts, files changed, provider-reported usage. It never claims success the controller did not verify.
 */
import type { RunState } from "./pipeline.js";

function usd(value: number): string {
  return value === 0 ? "$0 (not reported or free)" : `$${value.toFixed(4)}`;
}

export function renderReport(state: RunState, options: { forPullRequest?: boolean } = {}): string {
  const lines: string[] = [];
  const title = state.plan?.title ?? state.task.split("\n")[0];
  if (!options.forPullRequest) lines.push(`# Fusion run report: ${title}`, "");
  const outcome = state.outcome ?? "in progress";
  lines.push(
    `- **Outcome:** ${outcome}${state.failureReason ? ` — ${state.failureReason}` : ""}`,
    `- **Run:** \`${state.runId}\``,
    `- **Repository:** ${state.repo}`,
  );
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
    lines.push(`- attempt ${v.iteration + 1}: \`${v.command}\` → ${v.passed ? "PASSED" : v.timedOut ? "TIMED OUT" : `FAILED (exit ${v.exitCode})`} in ${Math.round(v.durationMs / 1000)}s`);
  }
  lines.push("");

  lines.push("## Independent review", "");
  if (state.reviews.length === 0) lines.push("No review was performed.");
  for (const r of state.reviews) {
    lines.push(`- round ${r.round}: **${r.verdict}** — ${r.summary || "(no summary)"}`);
    r.issues.forEach((issue) => lines.push(`  - ${issue}`));
  }
  lines.push("");

  lines.push("## Model usage (provider-reported)", "", "| Role | Model | Calls | Input tokens | Output tokens | Cost |", "|---|---|---|---|---|---|");
  for (const role of ["planner", "coder", "reviewer"] as const) {
    const u = state.usage[role];
    lines.push(`| ${role} | ${state.models[role] ?? "default"} | ${u.modelCalls} | ${u.inputTokens} | ${u.outputTokens} | ${usd(u.costUsd)} |`);
  }
  lines.push("");
  if (options.forPullRequest) lines.push("_Generated autonomously by `fn run`. Review before merging._");
  return `${lines.join("\n")}\n`;
}
