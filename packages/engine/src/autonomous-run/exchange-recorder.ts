/**
 * FNXC:AutonomousRunProvider 2026-12-22-20:10:
 * M1 requires authentic model recordings from the live run, and the controller transport kept none (Claude-1 assignment, DealSpec #23).
 * `fn run --record-exchanges <file>` captures every provider exchange the controller sends, in the order it sends them, as a `fusion-recorded-chat-v1` file that the recorded-provider replay consumes directly.
 *
 * Requirements encoded here:
 * - Bodies only: the exact UTF-8 request body (its sha256 is the replay key) and the exact response body, plus the parsed response the replay returns. Headers and the Authorization value are never passed to the recorder.
 * - Written by the controller process only, outside every candidate sandbox: refused inside the operator repository, the run workspace and the sandbox scratch directories (fusion-review-*, fusion-rule-*). File mode 0600, replaced atomically after each exchange so a crash leaves the last complete recording.
 * - Fail closed on credentials: a write whose serialized content contains any provided secret value is refused, and the run stops rather than persisting it.
 * - Non-2xx responses are kept as failures with status, body length and body sha256 only: provider error bodies can echo key fragments.
 * - One run, one recording: a fresh run refuses an existing file; `--resume` continues the same file (runId, model and schema must match) and refuses a recording that started after the run's first model call.
 * - One model per recording, because the replay format names a single model.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

export const RECORDING_SCHEMA = "fusion-recorded-chat-v1";

export interface RecordedExchange {
  requestSha256: string;
  requestBody: string;
  status: number;
  responseSha256: string;
  responseBody: string;
  response: unknown;
  at: string;
}

export interface RecordedFailure {
  requestSha256: string;
  status: number | null;
  responseBytes: number;
  responseSha256: string | null;
  at: string;
}

export interface ExchangeRecording {
  schema: typeof RECORDING_SCHEMA;
  model: string;
  runId: string;
  recorder: "fn run --record-exchanges";
  exchanges: RecordedExchange[];
  failures: RecordedFailure[];
}

export interface ExchangeRecorder {
  readonly path: string;
  readonly model: string;
  /** A response the controller received and parsed (any status the transport accepted). */
  exchange(requestBody: string, status: number, responseBody: string, response: unknown): void;
  /** A request that got no parseable success response: status only, never the body. */
  failure(requestBody: string, status: number | null, responseBody?: string): void;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** Environment variable names whose values are credentials (provider keys, delivery tokens, passwords). */
const CREDENTIAL_NAME = /(?:^|_)(?:API_?KEY|ACCESS_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|PAT|CREDENTIALS?)(?:$|_)/i;

/**
 * Credential values present in `env`, for the recorder's fail-closed check.
 *
 * FNXC:AutonomousRunEvidence 2026-12-24-09:18:
 * Runtime evidence audit: the recorder refused only the provider key, but the live smoke process also holds the test-app delivery token (GH_TOKEN), and exchanges.json is uploaded as an artifact, which GitHub does not mask the way it masks logs.
 * Every credential-named variable's value is refused, so a token that reaches a provider request body (a tool output, a git error, a remote URL) can never be persisted into the recording.
 */
export function credentialValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return credentialEntries(env).map(([, value]) => value);
}

/** Credential-named variables and their values (names only ever reach reports; values never do). */
export function credentialEntries(env: NodeJS.ProcessEnv = process.env): Array<[string, string]> {
  return Object.entries(env).filter((entry): entry is [string, string] => CREDENTIAL_NAME.test(entry[0]) && typeof entry[1] === "string" && entry[1].length >= 8);
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Resolve and vet the recording path; returns the canonical absolute file path. */
export function recordingPath(path: string, forbiddenRoots: ReadonlyArray<string | undefined>): string {
  if (!isAbsolute(path) || /[\0\r\n]/.test(path)) throw new Error("--record-exchanges needs an absolute file path");
  const parent = dirname(path);
  if (!existsSync(parent)) throw new Error(`--record-exchanges directory ${parent} does not exist`);
  const file = join(realpathSync(parent), basename(path));
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error("--record-exchanges refuses a symbolic link");
  for (const root of forbiddenRoots) {
    if (root && inside(file, realOrSelf(root))) throw new Error(`--record-exchanges must be outside the candidate workspace and repository (${root})`);
  }
  const temp = realOrSelf(tmpdir());
  if (inside(file, temp)) {
    const first = relative(temp, file).split(sep)[0] ?? "";
    if (/^fusion-(review|rule)-/.test(first)) throw new Error("--record-exchanges must not be inside a sandbox scratch directory");
  }
  return file;
}

/**
 * Open (fresh) or continue (resume) the recording of one run.
 * `secrets` are credential values that must never appear in the file (the provider key); values shorter than 8 characters are ignored.
 */
export function openExchangeRecorder(options: { path: string; stored?: string; model: string; runId: string; resume: boolean; modelCallsSoFar: number; forbiddenRoots: ReadonlyArray<string | undefined>; secrets: ReadonlyArray<string | undefined> }): ExchangeRecorder {
  const file = recordingPath(options.path, options.forbiddenRoots);
  if (options.stored && options.stored !== file) throw new Error(`this run records to ${options.stored}; a resume cannot switch to ${file}`);
  const secrets = options.secrets.filter((s): s is string => typeof s === "string" && s.length >= 8);
  let doc: ExchangeRecording;
  if (existsSync(file)) {
    if (!options.resume) throw new Error(`--record-exchanges file ${file} already exists; choose a new file (one run, one recording) or resume the run that wrote it`);
    const loaded = JSON.parse(readFileSync(file, "utf8")) as ExchangeRecording;
    if (loaded?.schema !== RECORDING_SCHEMA || loaded.runId !== options.runId || loaded.model !== options.model || !Array.isArray(loaded.exchanges) || !Array.isArray(loaded.failures)) {
      throw new Error(`--record-exchanges file ${file} belongs to another run or model; a resumed run continues only its own recording`);
    }
    doc = loaded;
  } else {
    if (options.resume && options.modelCallsSoFar > 0) throw new Error(`--record-exchanges cannot start on resume: this run already made ${options.modelCallsSoFar} model call(s) that were not recorded`);
    doc = { schema: RECORDING_SCHEMA, model: options.model, runId: options.runId, recorder: "fn run --record-exchanges", exchanges: [], failures: [] };
  }

  const write = () => {
    const text = `${JSON.stringify(doc)}\n`;
    // A secret is refused in raw and JSON-escaped form (a quote, backslash or control character changes its serialized bytes).
    if (secrets.some((secret) => text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)))) throw new Error("refusing to write the exchange recording: it would contain a credential value");
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* temp may not exist */ }
      throw error;
    }
  };
  write();

  /*
  FNXC:AutonomousRunEvidence 2026-12-24-09:19:
  A refused or failed write removes the entry it tried to add: the in-memory recording always equals the last file written.
  Before, the refused entry stayed in memory, so every later write of the run re-contained the credential and was refused as well.
  */
  const commit = (list: unknown[]) => {
    try {
      write();
    } catch (error) {
      list.pop();
      throw error;
    }
  };

  return {
    path: file,
    model: options.model,
    exchange(requestBody, status, responseBody, response) {
      doc.exchanges.push({ requestSha256: sha256(requestBody), requestBody, status, responseSha256: sha256(responseBody), responseBody, response, at: new Date().toISOString() });
      commit(doc.exchanges);
    },
    failure(requestBody, status, responseBody) {
      doc.failures.push({ requestSha256: sha256(requestBody), status, responseBytes: responseBody === undefined ? 0 : Buffer.byteLength(responseBody), responseSha256: responseBody === undefined ? null : sha256(responseBody), at: new Date().toISOString() });
      commit(doc.failures);
    },
  };
}
