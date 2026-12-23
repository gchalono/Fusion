/**
 * FNXC:AutonomousRunInterfaceCoverage 2026-12-23-10:20:
 * M1-A (candidate 6d27f926, test-app PR #6): the delivered suite had 2 tests; GET /api/expenses/summary (shadowed by /api/expenses/:id, so it answered 404) and PATCH /api/expenses/:id (which stored id and password) were never exercised, and the reviewer approved anyway.
 * Operator directive: specification-grounded behavioral verification and interface coverage as a general mechanism, not a benchmark patch.
 * Every HTTP endpoint the assignment names ("METHOD /path") must be exercised by at least one candidate test: a string literal in a test file whose path matches the endpoint (parameter segments match any value, template expressions any segment) with that method named nearby (GET may be implicit).
 * This is a text heuristic over test sources: it can miss an exercise it cannot see (a path assembled from constants) and cannot prove a test asserts anything. It therefore only drives one bounded coder correction and tells the reviewer what stayed uncovered; it never fails a run on its own.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface SpecEndpoint {
  method: HttpMethod;
  path: string;
}

export interface SourceFile {
  path: string;
  text: string;
}

/** Endpoints the assignment names as `METHOD /path`, in first-seen order, deduplicated. Query strings and trailing punctuation are dropped. */
export function specEndpoints(task: string): SpecEndpoint[] {
  const seen = new Map<string, SpecEndpoint>();
  for (const match of task.matchAll(/(?<![\w/])(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[A-Za-z0-9_\-./:{}<>]*)/g)) {
    const method = match[1] as HttpMethod;
    const path = match[2]!.replace(/[.,;:)]+$/, "").replace(/\/+$/, "") || "/";
    const key = `${method} ${path}`;
    if (!seen.has(key)) seen.set(key, { method, path });
  }
  return [...seen.values()];
}

const PARAM = /^(?::\w+|\{\w+\}|<[\w:]+>)$/;
const HOLE = "\u0000";

function segmentsMatch(endpoint: string[], literal: string[]): boolean {
  return endpoint.length === literal.length && endpoint.every((segment, i) => {
    const actual = literal[i]!;
    if (PARAM.test(segment)) return actual.length > 0;
    // An interpolated value is unknown, so it only satisfies a parameter: a request to /items/${id} never proves /items/summary was exercised (the shadowing confusion itself).
    return actual === segment;
  });
}

/** Path-like string literals of a source file (quoted or template), with template expressions replaced by a hole segment and query strings dropped, plus each literal's offset. */
function pathLiterals(text: string): { segments: string[]; at: number; end: number }[] {
  const literals: { segments: string[]; at: number; end: number }[] = [];
  for (const match of text.matchAll(/(['"`])(\/[^'"`\n]*?)\1/g)) {
    const raw = match[2]!.replace(/\$?\{[^}]*\}/g, HOLE).split(/[?#]/)[0]!.replace(/\/+$/, "");
    literals.push({ segments: raw.split("/").filter(Boolean), at: match.index!, end: match.index! + match[0].length });
  }
  return literals;
}

/** Methods named in the literal's own call: its line, plus the previous line when the call starts there (it ends with "(" or ","), so a neighbouring request's method never counts. */
function methodsNear(text: string, at: number, end: number): Set<HttpMethod> {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = text.indexOf("\n", end) === -1 ? text.length : text.indexOf("\n", end);
  let window = text.slice(lineStart, lineEnd);
  const previous = text.slice(text.lastIndexOf("\n", Math.max(0, lineStart - 2)) + 1, Math.max(0, lineStart - 1));
  if (/[(,]\s*$/.test(previous)) window = `${previous}\n${window}`;
  const found = new Set<HttpMethod>();
  for (const method of HTTP_METHODS) {
    const lower = method.toLowerCase();
    if (new RegExp(`['"\`]${method}['"\`]|\\.${lower}\\s*\\(|method\\s*[:=]\\s*['"\`]${lower}['"\`]`, "i").test(window)) found.add(method);
  }
  return found;
}

/** Whether a test source exercises the endpoint: a matching path literal with the endpoint's method nearby, or with no method at all for GET. */
export function exercises(file: SourceFile, endpoint: SpecEndpoint): boolean {
  const expected = endpoint.path.split("/").filter(Boolean);
  return pathLiterals(file.text).some((literal) => {
    if (!segmentsMatch(expected, literal.segments)) return false;
    const methods = methodsNear(file.text, literal.at, literal.end);
    return methods.has(endpoint.method) || (endpoint.method === "GET" && methods.size === 0);
  });
}

export function uncoveredEndpoints(endpoints: readonly SpecEndpoint[], tests: readonly SourceFile[]): SpecEndpoint[] {
  return endpoints.filter((endpoint) => !tests.some((file) => exercises(file, endpoint)));
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", "coverage", ".next", ".pi", ".fusion"]);
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;

/** Test sources of a workspace (bounded: at most 400 files of at most 512 KiB). */
export async function testSources(dir: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 8 || files.length >= 400) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 400) return;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full, depth + 1);
      } else if (entry.isFile()) {
        const rel = relative(dir, full).split("\\").join("/");
        if (!TEST_FILE.test(rel)) continue;
        try {
          if ((await stat(full)).size > 512 * 1024) continue;
          files.push({ path: rel, text: await readFile(full, "utf8") });
        } catch {
          // unreadable: not evidence
        }
      }
    }
  };
  await walk(dir, 0);
  return files;
}

export const formatEndpoint = (endpoint: SpecEndpoint): string => `${endpoint.method} ${endpoint.path}`;

/** Correction sent once to the coder when specified endpoints have no exercising test. */
export function interfaceCoveragePrompt(uncovered: readonly SpecEndpoint[], verifyCommand?: string): string {
  return [
    `Verification${verifyCommand ? ` (\`${verifyCommand}\`)` : ""} passed, but no test exercises these endpoints the assignment specifies:`,
    uncovered.map((endpoint) => `- ${formatEndpoint(endpoint)}`).join("\n"),
    "Add tests that send real requests to each of them through the running server and assert the specified responses, including the negative cases the assignment defines (invalid input, missing or foreign authorization, unknown ids, and fields a client must not be able to set). Write each request path literally in the test (parameters may be interpolated) so the controller can see it. Run the suite, fix any defect the new tests expose at its root cause, and finish with the STATUS line.",
  ].join("\n\n");
}
