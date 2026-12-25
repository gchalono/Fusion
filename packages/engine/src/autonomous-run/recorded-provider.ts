/**
 * Development-only deterministic response transport for the real fn run controller.
 * It never sends HTTP, selects models, executes tools or decides verification verdicts.
 * Controller transport still validates every returned response and tool batch.
 *
 * Recording:
 *   { "schema":"fusion-recorded-chat-v1", "model":"fixture",
 *     "exchanges":[{"requestSha256":"<64 lowercase hex>","response":{...}}] }
 *
 * An explicit cursor file survives controller restarts. It is advanced before
 * returning the response: a crash cannot silently replay a tool-producing turn.
 * One exclusive run owns the cursor path; never share it between concurrent runs.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { mkdirSync } from "node:fs";

interface Exchange { requestSha256: string; response: unknown }
interface Recording { schema: string; model: string; exchanges: Exchange[] }
interface Cursor { schema: string; recordingSha256: string; next: number }

function sha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
function recordFrom(path: string, modelId: string): { raw: string; record: Recording } {
  const raw = readFileSync(path, "utf8");
  const record = JSON.parse(raw) as Recording;
  if (!record || record.schema !== "fusion-recorded-chat-v1" || record.model !== modelId ||
      !Array.isArray(record.exchanges) || record.exchanges.length === 0 ||
      record.exchanges.some(x => !x || !/^[0-9a-f]{64}$/.test(x.requestSha256) ||
        !x.response || typeof x.response !== "object" || Array.isArray(x.response))) {
    throw new Error("invalid or mismatched development recording");
  }
  return { raw, record };
}

/** Read precisely one matching exchange. Never fall back to a live provider. */
export function recordedCompletion(modelId: string, requestBody: string): unknown {
  const enabled = process.env.FUSION_ENABLE_REPLAY === "1";
  const file = process.env.FUSION_REPLAY_FILE;
  const cursorFile = process.env.FUSION_REPLAY_CURSOR_FILE;
  if (!enabled || !file || !cursorFile || !isAbsolute(file) || !isAbsolute(cursorFile) || file === cursorFile) {
    throw new Error("development replay requires explicit activation, absolute recording and unique cursor paths");
  }
  const { raw, record } = recordFrom(file, modelId);
  const recordingSha256 = sha256(raw);
  let next = 0;
  try {
    const cursor = JSON.parse(readFileSync(cursorFile, "utf8")) as Cursor;
    if (cursor.schema !== "fusion-recorded-cursor-v1" ||
        cursor.recordingSha256 !== recordingSha256 ||
        !Number.isSafeInteger(cursor.next) || cursor.next < 0 ||
        cursor.next > record.exchanges.length) throw new Error("recorded cursor identity or offset mismatch");
    next = cursor.next;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (next === record.exchanges.length) throw new Error("development recording exhausted");
  const exchange = record.exchanges[next]!;
  const requestedHash = sha256(requestBody);
  if (exchange.requestSha256 !== requestedHash) {
    throw new Error(`development recording request mismatch at exchange ${next}: expected ${exchange.requestSha256}, got ${requestedHash}`);
  }
  const response = exchange.response as Record<string, unknown>;
  if (response.model !== modelId || !Array.isArray(response.choices) ||
      !response.usage || typeof response.usage !== "object") {
    throw new Error("development recorded response failed required model, choices or usage shape");
  }
  const nextCursor: Cursor = { schema: "fusion-recorded-cursor-v1", recordingSha256, next: next + 1 };
  mkdirSync(dirname(cursorFile), { recursive: true });
  const temp = `${cursorFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(nextCursor) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, cursorFile);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* file may not exist */ }
    throw error;
  }
  return response;
}
