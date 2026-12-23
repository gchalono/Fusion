import { describe, expect, it } from "vitest";
import { classifyVerification, operatorVerifierAuthorized } from "../probes.js";

describe("controller verification evidence categories", () => {
  it.each([
    ["pnpm test", "Tests: 3 passed, 3 total", "tests"],
    ["pnpm -r test", "Tests: 4 passed, 4 total", "tests"],
    ["pnpm --filter @fusion/engine test", "Tests: 2 passed, 2 total", "tests"],
    ["go test ./...", "ok  example.org/pkg 0.04s", "tests"],
    ["python3 -m pytest -q", "4 passed in 0.02s", "tests"],
    ["node --test", "# tests 2\n# pass 2", "tests"],
    ["mvn test", "Tests run: 5, Failures: 0, Errors: 0", "tests"],
    ["gradle test", "4 tests completed, 0 failed", "tests"],
    ["phpunit", "OK (6 tests, 12 assertions)", "tests"],
    ["tsc --noEmit", "", "static"],
    ["npm run lint", "", "static"],
  ])("accepts meaningful %s evidence", (command, output, kind) => {
    const result = classifyVerification(command, output, 0, false);
    expect(result.passed).toBe(true);
    expect(result.kind).toBe(kind);
    expect(result.testCountProven).toBe(kind === "tests");
  });

  it.each([
    ["pnpm test", "No tests found"],
    ["python3 -m pytest", "collected 0 items"],
    ["pnpm test", "Tests: 0 passed, 1 failed"],
    ["mvn test", "Tests run: 3, Failures: 1, Errors: 0"],
    ["node --test", "# tests 3\n# fail 1"],
    ["npm test", ""],
    ["echo everything passed", "everything passed"],
    ["python3 checker.py", ""],
  ])("refuses unsubstantiated %s", (command, output) => {
    const result = classifyVerification(command, output, 0, false);
    expect(result.passed).toBe(false);
  });

  it("persists operator verifier authorization across restart, but never guesses it for legacy/plan commands", () => {
    expect(operatorVerifierAuthorized("operator", false)).toBe(true);
    expect(operatorVerifierAuthorized("planner", true)).toBe(false);
    expect(operatorVerifierAuthorized("detected", false)).toBe(false);
    expect(operatorVerifierAuthorized(undefined, true)).toBe(true);
    expect(operatorVerifierAuthorized(undefined, false)).toBe(false);
  });

  it("preserves authorized custom non-test verification without falsely calling it tests", () => {
    const custom = classifyVerification("python3 checker.py", "VALID\n", 0, false, true);
    expect(custom).toMatchObject({ kind: "operator_custom", passed: true, testCountProven: false });
    expect(classifyVerification("tsc --noEmit", "", 1, false).passed).toBe(false);
    expect(classifyVerification("pnpm test", "3 passed", 0, true).passed).toBe(false);
  });
});
