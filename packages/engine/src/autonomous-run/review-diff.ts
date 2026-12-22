/**
 * FNXC:AutonomousRunReview 2026-12-21-12:31:
 * Independent review (R7): the reviewer's diff was cut at 60k characters, and binary changes showed only "Binary files differ", so part of an approved change could go unseen.
 * The reviewer now always gets the complete manifest of changed files, and the diff is partitioned by whole files: a file whose diff does not fit, or that is binary, is listed as omitted.
 * An approval must attest (in "inspected") that it inspected every omitted file directly; otherwise the verdict is malformed (parseReview).
 */
import type { ManifestEntry } from "./workspace.js";

export const REVIEW_DIFF_LIMIT = 60_000;

export interface ReviewDiff {
  /** Manifest, included file diffs and the omitted-file instruction, for the review prompt. */
  text: string;
  /** Paths the reviewer must inspect directly before it may approve. */
  omitted: string[];
}

function formatEntry(e: ManifestEntry): string {
  return `${e.status} ${e.path} ${e.binary ? "(binary)" : `(+${e.added} -${e.deleted})`}`;
}

/** Split a `git diff` into per-file sections (in output order). */
export function splitDiff(diff: string): string[] {
  return diff.split(/^(?=diff --git )/m).filter((section) => section.startsWith("diff --git "));
}

/**
 * Partition `diff` (rendered without --binary) by whole files under `limit` characters.
 * Sections are matched to `manifest` by position (both come from the same tree comparison); if they cannot be matched, every file is treated as omitted.
 */
export function partitionReviewDiff(diff: string, manifest: readonly ManifestEntry[], limit = REVIEW_DIFF_LIMIT): ReviewDiff {
  const sections = splitDiff(diff);
  const aligned = sections.length === manifest.length && sections.every((s, i) => s.slice(0, s.indexOf("\n") >>> 0).includes(manifest[i]!.path) || s.startsWith("diff --git \""));
  const included: string[] = [];
  const omitted: string[] = [];
  let used = 0;
  manifest.forEach((entry, i) => {
    const section = aligned ? sections[i]! : "";
    if (!aligned || entry.binary || used + section.length > limit) {
      omitted.push(entry.path);
      return;
    }
    included.push(section);
    used += section.length;
  });
  const list = `Changed files (complete list, ${manifest.length}):\n${manifest.map(formatEntry).join("\n")}`;
  const omittedText = omitted.length
    ? `\n\nNOT shown below (binary, or the diff would exceed the prompt limit): ${omitted.length} file(s):\n${omitted.map((p) => `- ${p}`).join("\n")}\nInspect each of these directly in the working tree before judging. If you approve, add "inspected": [<every path above>] to your JSON verdict; an approval that does not list every one of them is not accepted.`
    : "";
  return { text: `${list}${omittedText}\n\n${included.join("")}`, omitted };
}
