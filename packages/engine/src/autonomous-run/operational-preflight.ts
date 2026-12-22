/** Fail-fast operational checks that do not run candidate code or contact a provider. */
import { statfsSync } from "node:fs";

const MIN_FREE_BYTES = 512 * 1024 * 1024;
const SECRET_QUERY = /^(?:access[_-]?token|token|api[_-]?key|password|secret|auth|authorization|signature|sig|x-amz-signature)$/i;

/** Git credentials must be in operator-managed SSH/credential facilities, not a URL. */
export function validateRepositorySpec(spec: string): void {
  if (typeof spec !== "string" || !spec.trim()) throw new Error("repository is required; specify --repo or an authorized resume");
  if (spec.includes("\0") || /[\r\n]/.test(spec)) throw new Error("repository spec contains invalid control characters");
  const trimmed = spec.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    let url: URL;
    try { url = new URL(trimmed); }
    catch { throw new Error("invalid repository URL; use an absolute path, owner/repo, or valid Git URL"); }
    if (url.password || (url.username && !(url.protocol === "ssh:" && url.username === "git"))) {
      throw new Error("repository URL embeds credentials; use an operator-managed SSH identity or Git credential helper, never a token-bearing URL");
    }
    if (url.hash) throw new Error("repository URL fragments are unsupported; do not put secrets or references in the URL fragment");
    if ([...url.searchParams.keys()].some((key) => SECRET_QUERY.test(key))) {
      throw new Error("repository URL contains credential-like query parameters; use an operator-managed credential, not a token-bearing URL");
    }
  }
}

export interface SpaceStats { bsize: number | bigint; bavail: number | bigint }

/** Report resource exhaustion before creating a model session or incurring cost. */
export function assertOperationalSpace(dir: string, minimumBytes = MIN_FREE_BYTES, injected?: SpaceStats): number {
  const stat = injected ?? statfsSync(dir);
  const blockSize = Number(stat.bsize);
  const availableBlocks = Number(stat.bavail);
  if (!(Number.isFinite(blockSize) && blockSize > 0 && Number.isFinite(availableBlocks) && availableBlocks >= 0)) {
    throw new Error("cannot verify available workspace disk capacity; refusing paid execution");
  }
  const free = blockSize * availableBlocks;
  if (!Number.isFinite(free) || free < minimumBytes) {
    throw new Error(`insufficient workspace disk capacity: ${(free / (1024 ** 2)).toFixed(0)} MiB free; at least ${(minimumBytes / (1024 ** 2)).toFixed(0)} MiB required before model execution. Free disk space or move FUSION_RUNS_DIR to a larger trusted volume`);
  }
  return free;
}
