/** Fail-closed early stop for an already-observed, unchanged failing repair.
 *
 * This never skips a test, reuses a result, authorizes a candidate or calls a model.
 * It only prevents a third repair prompt after two *fresh* controller verifications
 * have produced the same completed test assertion failure on the exact same patch.
 *
 * Without strong evidence (different verification command, timeout, empty/no-tests
 * output, infrastructure-looking error, different patch, changed assertion) defer
 * to the pre-existing three-attempt stagnation policy.
 */
import type { RepairAttempt, StagnationDiagnostic } from "./stagnation.js";

export interface NoopVerification {
  iteration: number;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  passed: boolean;
  noTests?: boolean;
  outputTail: string;
}

// Require a recognizable test assertion, not an arbitrary command failure or
// dependency/bootstrap error. The condition is deliberately conservative.
const ASSERTION = /(?:\bAssertionError\b|\bAssertion failed\b|\bExpected\s*[:=]|\bexpect\(|\bassert(?:ion)?\s+failed\b)/i;
const INFRASTRUCTURE = /\b(?:command not found|module not found|No module named|cannot find module|permission denied|ENOENT|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|ERR_PNPM|out of memory|could not resolve|failed to spawn|sandbox unavailable)\b/i;

export function detectUnchangedFailingRepair(
  attempts: readonly RepairAttempt[],
  verifications: readonly NoopVerification[],
  conflictPending: boolean,
): StagnationDiagnostic | undefined {
  if (conflictPending || attempts.length < 2 || verifications.length < 2) return;
  const a = attempts.at(-2)!;
  const b = attempts.at(-1)!;
  const first = verifications.at(-2)!;
  const second = verifications.at(-1)!;
  if (a.outcome !== "tests" || b.outcome !== "tests" || !a.signature || a.signature !== b.signature
      || !a.diffSha256 || a.diffSha256 !== b.diffSha256) return;
  if (first.iteration + 1 !== second.iteration || second.iteration < 1
      || !first.command || first.command !== second.command
      || first.passed || second.passed || first.timedOut || second.timedOut
      || first.noTests || second.noTests || first.exitCode === null || second.exitCode === null
      || first.exitCode <= 0 || first.exitCode !== second.exitCode
      || !first.outputTail || !second.outputTail
      || !ASSERTION.test(first.outputTail) || !ASSERTION.test(second.outputTail)
      || INFRASTRUCTURE.test(first.outputTail) || INFRASTRUCTURE.test(second.outputTail)) return;
  return {
    kind: "unchanged_patch", phase: "repair",
    message: "fresh controller verifications observed the same assertion failure on an unchanged candidate; refusing a redundant repair-model call",
    evidence: [
      `identical candidate diff sha256 ${b.diffSha256.slice(0, 12)} across two completed verifications`,
      `identical failure signature ${b.signature.slice(0, 12)}; identical command and exit code ${second.exitCode}`,
      "no approval, test reuse or behavioral verification bypass",
    ],
  };
}
