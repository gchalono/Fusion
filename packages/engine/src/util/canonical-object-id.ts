/*
FNXC:SecurityDisposition 2026-12-22-23:50:
SEC-GIT-REF class (DealSpec#23 review of Fusion#104): persisted commit ids such as `baseCommitSha` are stored task state, not git output, and several engine sinks passed them to a shell or to git as a positional argument.
A stored value is trusted as an object id only when it is a full lowercase SHA-1 (40 hex) or SHA-256 (64 hex) id, the forms Fusion itself captures with `git rev-parse`.
Anything else (shell metacharacters, a leading `-` that git would read as an option, a short or abbreviated id, a ref name) is refused here, so every sink fails closed through one rule instead of each keeping its own pattern.
*/
export const CANONICAL_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** True when `value` is a full canonical git object id (SHA-1 or SHA-256, lowercase hex). */
export function isCanonicalObjectId(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_OBJECT_ID_PATTERN.test(value);
}
