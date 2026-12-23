/**
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54:
 * The M1 operator source scope, as recorded in the effective-source-scope.json evidence of live run 51257291642: the permitted paths (every one an addition to the empty base) and the criteria of the three operator behavioral checks, which the controller places before the planner's obligations.
 * Only these two public parts are needed to size the M1 plan; the checks' cases and references are not copied.
 */
export const M1_PERMITTED_PATHS: readonly string[] = [
  "README.md",
  "package.json",
  "public/index.html",
  "server.js",
  "src/app.js",
  "src/auth.js",
  "src/expenses.js",
  "src/http.js",
  "src/router.js",
  "src/store.js",
  "src/summary.js",
  "src/validation.js",
  "test/api.test.js",
  "test/store.test.js"
];
export const M1_OPERATOR_CHECKS: readonly string[] = [
  "GET /health returns 200 with body {\"status\": \"ok\"}, including under concurrent requests, on the PORT the operator sets",
  "A request to an unknown route returns 404 with the exact JSON error shape {\"error\": {\"code\": string, \"message\": string}}",
  "Registration validates email and password length, never returns the password, rejects duplicates; login issues a token that authenticates /api/expenses while missing or forged tokens are rejected"
];
/**
 * FNXC:AutonomousRunPlanning 2026-12-23-06:44:
 * The per-call output cap of the authorized M1 command (`MAX_OUTPUT_TOKENS` in m1-live-run.yml, 12000 when this was written, passed as `--max-output-tokens`).
 * The reviewer verdict budget is derived from this cap, so an M1 replay must run at it: build-only run 51262666542 showed that the offline driver's generic 4,000-token cap (budget 2,000) correctly refuses M1's 50 requirements (estimate 4,555), which is a different configuration from the one being replayed.
 */
/**
 * FNXC:AutonomousRunPlanning 2026-12-23-07:45:
 * The authorized M1 command now runs at 32000 output tokens per call (operator's performance-first configuration, used by live run 51277139284), so the replays follow it.
 */
export const M1_MAX_OUTPUT_TOKENS = 32_000;
