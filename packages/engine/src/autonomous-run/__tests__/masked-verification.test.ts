/**
 * FNXC:AutonomousRunVerification 2026-12-24-09:40:
 * Verifier adequacy, extended (execution reliability sprint, DealSpec#23): a planner verifier whose exit status is masked (`... 2>&1 | tail -n 20`, `|| true`) exits 0 while the runner reports failures.
 * The classifier already refused "N failed"/"N failing"/"# fail N"/"Failures: N"; these are the runner summaries it did not recognise, each taken from the runner's real output format, plus negative controls that must still pass.
 * Runner-agnostic by construction: the rule is "a test runner's own failure summary outranks a zero exit", applied to Python unittest and pytest, Go, Ruby and JavaScript runners alike.
 */
import { describe, expect, it } from "vitest";
import { classifyVerification } from "../probes.js";

const UNITTEST_FAIL = "test_value (test_value.ValueTest.test_value) ... FAIL\n\n======================================================================\nFAIL: test_value (test_value.ValueTest.test_value)\n----------------------------------------------------------------------\nAssertionError: '41' != '42'\n\n----------------------------------------------------------------------\nRan 1 test in 0.001s\n\nFAILED (failures=1)\n";

describe("a masked test-runner failure never counts as a pass", () => {
  it.each([
    ["python3 -m unittest discover -v 2>&1 | tail -n 20", UNITTEST_FAIL],
    ["python3 -m unittest discover 2>&1 | tail -n 5", "Ran 2 tests in 0.002s\n\nFAILED (errors=1)\n"],
    ["python3 -m unittest || true", "Ran 4 tests in 0.010s\n\nFAILED (failures=1, errors=2)\n"],
    ["python3 -m unittest 2>&1 | tail -3", "Ran 3 tests in 0.004s\n\nFAILED (skipped=1, unexpected successes=1)\n"],
    ["python3 -m pytest 2>&1 | tail -n 3", "==================== 3 passed, 1 error in 0.12s ====================\n"],
    ["python3 -m pytest -q || true", "...E\n3 passed, 2 errors in 0.10s\n"],
    ["pytest -q | tail -1", "1 error in 0.05s\n"],
    ["go test ./... | tee test.log", "--- FAIL: TestAdd (0.00s)\n    add_test.go:9: got -1, want 5\nFAIL\nFAIL\texample.org/calc\t0.002s\nok  \texample.org/other\t0.001s\n"],
    ["bundle exec rspec || true", "Finished in 0.01 seconds (files took 0.1 seconds to load)\n3 examples, 1 failure\n"],
    // Already refused before this change; kept as controls that the extension does not regress them.
    ["npx jest 2>&1 | tail -n 5", "Tests:       1 failed, 2 passed, 3 total\n"],
    ["npx vitest run | tail -4", " Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 9 passed (10)\n"],
    ["node --test | tail -8", "# tests 3\n# pass 2\n# fail 1\n"],
  ])("refuses %s", (command, output) => {
    const result = classifyVerification(command, output, 0, false);
    expect(result.passed).toBe(false);
    expect(result.kind).toBe("tests");
    expect(result.reason).toContain("failed tests");
  });

  it.each([
    ["python3 -m unittest discover -v 2>&1 | tail -n 20", "test_value (test_value.ValueTest.test_value) ... ok\n\n----------------------------------------------------------------------\nRan 1 test in 0.001s\n\nOK\n"],
    ["python3 -m unittest", "Ran 3 tests in 0.004s\n\nOK (skipped=1)\n"],
    ["python3 -m pytest -q", "5 passed, 1 warning in 0.20s\n"],
    ["python3 -m pytest -v", "test_parse.py::test_reports_1_error PASSED\ntest_parse.py::test_error_in_message PASSED\n==================== 2 passed in 0.03s ====================\n"],
    ["go test ./...", "ok  \texample.org/calc\t0.002s\nok  \texample.org/other\t(cached)\n"],
    ["bundle exec rspec", "Finished in 0.01 seconds\n3 examples, 0 failures\n"],
    ["node --test", "# tests 3\n# pass 3\n# fail 0\n"],
  ])("still accepts genuine passing output of %s", (command, output) => {
    expect(classifyVerification(command, output, 0, false)).toMatchObject({ kind: "tests", passed: true, testCountProven: true });
  });
});
