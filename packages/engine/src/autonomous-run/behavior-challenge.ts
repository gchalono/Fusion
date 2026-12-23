/**
 * FNXC:AutonomousRunVerification 2026-12-22-01:13:
 * Independent acceptance v2 finding 1: bind an independently drawn post-freeze challenge to the policy and the exact candidate tree, keep it privately for replay, and stop retry grinding.
 * - Independent and post-freeze: the secret is 32 random bytes drawn by the controller only after the candidate tree is staged and reviewed; nothing a model or repository command sees determines it.
 * - Exact tree binding and private replay: the store records, per operator policy digest, one record per challenged tree (secret, the replay set it was given, verdict). A tree challenged again (commit, delivery, resume, a later run) gets the same secret and replay set, so its inputs and evidence are reproducible and a failed tree can never be resampled.
 * - Repeated sampling: every input that failed any earlier tree of the same policy is replayed on each later tree, and a policy may challenge at most MAX_CHALLENGED_TREES distinct trees across all runs sharing the runs root; past that the controller abstains rather than draw again.
 * The store lives in the runs root (owner-only directory and files), outside every sandbox: verify commands and agent workers only see their own checkout, private tmpfs and read-only system directories.
 * Writers on the same host serialize on an exclusive lock directory; a lock older than LOCK_STALE_MS is treated as abandoned by a crashed writer.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const MAX_CHALLENGED_TREES = 8;
const LOCK_STALE_MS = 60_000;

export interface ChallengeRecord {
  secret: string;
  replay: Record<string, string[][]>;
  verdict: "pending" | "pass" | "fail";
  runId: string;
  at: string;
}

interface ChallengeStore {
  version: 1;
  policyDigest: string;
  trees: Record<string, ChallengeRecord>;
  counterexamples: Record<string, string[][]>;
}

export class ChallengeLimitError extends Error {}

const storeDir = (runsRoot: string) => join(runsRoot, ".behavior-challenges");

async function withLock<T>(dir: string, policyDigest: string, fn: (path: string) => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const lock = join(dir, `${policyDigest}.lock`);
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
      else if (attempt > 400) throw new Error("behavioral challenge store is locked by another run");
      else await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn(join(dir, `${policyDigest}.json`));
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

async function load(path: string, policyDigest: string): Promise<ChallengeStore> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return { version: 1, policyDigest, trees: {}, counterexamples: {} };
  const store = JSON.parse(text) as ChallengeStore;
  if (store.version !== 1 || store.policyDigest !== policyDigest || typeof store.trees !== "object" || typeof store.counterexamples !== "object") {
    throw new Error("behavioral challenge store is unreadable or belongs to another policy");
  }
  return store;
}

async function save(path: string, store: ChallengeStore): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(store)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

/**
 * The challenge for `tree` under `policyDigest`: the recorded one when the tree was challenged before, else a new secret with every recorded counterexample to replay.
 * The record is durable before it is returned, so a crash during observation cannot earn the tree a second draw.
 */
export async function issueChallenge(runsRoot: string, policyDigest: string, tree: string, runId: string): Promise<ChallengeRecord> {
  if (!/^[a-f0-9]{64}$/.test(policyDigest) || !/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(tree)) throw new Error("invalid behavioral challenge binding");
  return withLock(storeDir(runsRoot), policyDigest, async (path) => {
    const store = await load(path, policyDigest);
    const existing = store.trees[tree];
    if (existing) return existing;
    if (Object.keys(store.trees).length >= MAX_CHALLENGED_TREES) {
      throw new ChallengeLimitError(`behavioral challenge limit reached: this operator scope already challenged ${MAX_CHALLENGED_TREES} candidate trees; review the earlier runs or issue a revised scope`);
    }
    const record: ChallengeRecord = {
      secret: randomBytes(32).toString("hex"),
      replay: JSON.parse(JSON.stringify(store.counterexamples)) as Record<string, string[][]>,
      verdict: "pending", runId, at: new Date().toISOString(),
    };
    store.trees[tree] = record;
    await save(path, store);
    return record;
  });
}

/** Records the outcome for `tree`; a failing generated or replayed input joins the counterexamples every later tree replays. */
export async function settleChallenge(runsRoot: string, policyDigest: string, tree: string, verdict: "pass" | "fail", counterexample?: { criterion: string; argv: string[] }): Promise<void> {
  await withLock(storeDir(runsRoot), policyDigest, async (path) => {
    const store = await load(path, policyDigest);
    const record = store.trees[tree];
    if (!record) throw new Error("settling a behavioral challenge that was never issued");
    // A verdict, once failed, stays failed: the same tree replays the same inputs.
    record.verdict = record.verdict === "fail" ? "fail" : verdict;
    if (counterexample) {
      const list = store.counterexamples[counterexample.criterion] ??= [];
      if (!list.some((argv) => JSON.stringify(argv) === JSON.stringify(counterexample.argv))) list.push(counterexample.argv);
    }
    await save(path, store);
  });
}
