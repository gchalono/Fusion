/**
 * FNXC:AutonomousRunScenarios 2026-12-22-01:05:
 * Shared pieces for the offline scenario drivers (e2e-driver.ts, recovery-driver.ts, offline-eval/driver.ts) after the controller transport replaced Pi sessions.
 * The only billable path is `controllerTransport`, which posts to the fixed OpenAI endpoint with the run's single priced model and gives agents one sandboxed `worker` shell tool.
 * The drivers therefore use the production path end to end (priced `openai/scripted` model, spending guard, ledger, sandboxed worker commands, operator scope) and replace only the network hop: `routeControllerToFake` answers requests to the fixed endpoint from the scripted local server, the same seam the independent wire check uses (a replaced `globalThis.fetch`).
 * Every other host still goes to the real fetch, so an unexpected request fails instead of being scripted.
 */
import type { FakeRequest, FakeTurn } from "../../fake-openai-server.js";
import type { ModelRef } from "../../agents.js";
import type { SourceScope } from "../../source-scope.js";
import { STANDARD_CRITERIA } from "../../prompts.js";

export type ScenarioRole = "planner" | "coder" | "reviewer" | "summarizer";

/** The run's single priced identity. The pipeline authorizes exactly `openai/<modelId>` for every role. */
export const OFFLINE_MODEL: ModelRef = { provider: "openai", modelId: "scripted" };
export const OFFLINE_MODELS = { planner: OFFLINE_MODEL, coder: OFFLINE_MODEL, reviewer: OFFLINE_MODEL };
export const OFFLINE_PRICING = { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 };

const ENDPOINT = "https://api.openai.com/v1/chat/completions";

/** Sends requests for the fixed controller endpoint to the scripted server. Needs a placeholder key: the transport refuses to start without one, and no request leaves the process. */
export function routeControllerToFake(baseUrl: string): void {
  process.env.OPENAI_API_KEY = "offline-scripted";
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== ENDPOINT) return real(input, init);
    return real(`${baseUrl}/chat/completions`, { ...init, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

export function roleOf(request: FakeRequest): ScenarioRole {
  const system = JSON.stringify(request.messages.find((m) => m.role === "system" || m.role === "developer") ?? "");
  if (system.includes("planning agent")) return "planner";
  if (system.includes("review agent")) return "reviewer";
  // The controller's history summary request (agents.ts), sent without tools.
  if (system.includes("Summarize prior work")) return "summarizer";
  return "coder";
}

/** One call of the agents' only tool: a shell command run inside the sandboxed checkout. */
export const worker = (command: string): FakeTurn => ({ toolCalls: [{ name: "worker", arguments: { command } }] });
/** Writes a file through the worker, as an agent must (no host file tools exist). */
export const writeFile = (path: string, content: string): FakeTurn => worker(`cat > '${path}' <<'FUSION_EOF'\n${content.endsWith("\n") ? content : `${content}\n`}FUSION_EOF`);
export const say = (text: string): FakeTurn => ({ text });

export const CALC = "def add(a, b):\n    return a + b\n";
export const CALC_BUGGY = `${CALC}\n\ndef subtract(a, b):\n    return a + b\n`;
export const CALC_FIXED = `${CALC}\n\ndef subtract(a, b):\n    return a - b\n`;
export const CALC_TEST_SEED = "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n";
export const CALC_TEST = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n        self.assertEqual(subtract(-1, 1), -2)\n\n\nif __name__ == '__main__':\n    unittest.main()\n";
export const CALC_TASK = "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.";
export const CALC_README = "# Calculator\n\n```python\nfrom calc import add, subtract\nsubtract(5, 3)  # 2\n```\n";
/**
 * Trusted operator entry point for the behavioral check, committed in the base.
 * The sandbox runs it with `python3 -I`, which leaves the script directory off sys.path, so it adds the checkout itself; a missing subtract prints a fixed line so the base control exits 0 and is observable.
 */
export const SUBTRACT_CLI = "import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nimport calc\nf = getattr(calc, 'subtract', None)\nprint(f(int(sys.argv[1]), int(sys.argv[2])) if f else 'no subtract')\n";
export const SUBTRACT_CRITERION = "subtract(a, b) returns a - b";
/** The plan's criteria under calcScope: the scope's behavioral criterion, then the standard criteria; a verdict must cover exactly these ids. */
export const CALC_CRITERIA = 1 + STANDARD_CRITERIA.length;
export const CALC_SEED: Record<string, string> = { "calc.py": CALC, "test_calc.py": CALC_TEST_SEED, "subtract_cli.py": SUBTRACT_CLI };

/**
 * The operator scope for the calculator assignment: the exact base files, `calc.py`/`test_calc.py` modified and `README.md` added, and one behavioral check of subtract.
 * Both listed cases fail on the base ("no subtract") and the trusted property (a - b on generated integers) rejects an implementation that only memorizes them.
 */
export function calcScope(baseCommit: string, baseFiles: string[], task = CALC_TASK): SourceScope {
  return {
    task, baseCommit, baseFiles: [...baseFiles].sort(),
    changes: { "calc.py": "M", "test_calc.py": "M", "README.md": "A" },
    checks: [{
      criterion: SUBTRACT_CRITERION, entry: "subtract_cli.py",
      cases: [{ argv: ["5", "3"], before: "no subtract\n", expected: "2\n" }, { argv: ["-1", "1"], before: "no subtract\n", expected: "-2\n" }],
      property: { reference: "import sys\nprint(int(sys.argv[1]) - int(sys.argv[2]))\n", args: [{ int: [-1000, 1000] }, { int: [-1000, 1000] }], count: 8 },
    }],
  };
}
