// FNXC:AutonomousRunBudget 2026-12-22-02:01: dependency-free replay of the same D-A test definitions.
// This runner is supplemental. It is not Vitest and does not replace Vitest, tsc or ESLint.
import "./fn-audit-loader.mjs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
export const cases = [];
let setup, teardown;
export const describe = (_name, fn) => fn();
export const it = (name, fn) => cases.push([name, fn]);
export const beforeEach = fn => { setup = fn; };
export const afterEach = fn => { teardown = fn; };
export const vi = { mock() {} };
const self = import.meta.url;
const mock = new URL("../packages/engine/src/autonomous-run/__tests__/controller-test-state.ts", self);
const key = Symbol.for("fusion.controller.unit");
globalThis[key] = { describe, it, beforeEach, afterEach, vi };
const vitestMock = "data:text/javascript," + encodeURIComponent('export const { describe, it, beforeEach, afterEach, vi } = globalThis[Symbol.for("fusion.controller.unit")];');
registerHooks({ resolve(name, context, next) {
  if (name === "vitest") return { shortCircuit: true, url: vitestMock };
  if (name.endsWith("/sandbox.js") || name.endsWith("/sandbox.ts")) return next(mock.href, context);
  if (name.endsWith("/worker-limits.js")) {
    const original = new URL("../packages/engine/src/autonomous-run/worker-limits.ts?actual", self).href;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(
      `export * from "${original}"; export {mockAdmitRun as admitRun,mockBindRunGroup as bindRunGroup,mockRetireRunGroup as retireRunGroup} from "${mock.href}";`) };
  }
  // The negative planner path needs these package exports but never calls their engines.
  if (name === "typescript") return { shortCircuit: true, url: "data:text/javascript,export default {}" };
  if (name === "@fusion/core") return { shortCircuit: true, url: "data:text/javascript,export function resolveGlobalDirForHome(h){return h+'/.fusion'}" };
  if (name.endsWith("/auth/custom-providers.js")) return { shortCircuit: true, url: "data:text/javascript,export function readCustomProviders(){return []}" };
  return next(name, context);
}});
await import(pathToFileURL(resolve("packages/engine/src/autonomous-run/__tests__/controller-transport.test.ts")).href);
let failures = 0;
for (const [name, fn] of cases) {
  try {
    await setup();
    // Keep the event loop alive while testing unref'ed AbortSignal.timeout timers.
    const timer = setInterval(() => {}, 1000);
    try { await fn(); } finally { clearInterval(timer); }
    console.log("PASS", name);
  } catch (e) { failures++; console.log("FAIL", name, e.stack); }
  finally {
    try { await teardown(); } catch (e) { failures++; console.log("FAIL teardown", name, e.stack); }
  }
}
console.log(JSON.stringify({ runner: "Node source replay, not Vitest", cases: cases.length, failures }));
process.exitCode = failures ? 1 : 0;
