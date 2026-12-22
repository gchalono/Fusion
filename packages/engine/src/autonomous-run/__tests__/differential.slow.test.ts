/**
 * FNXC:AutonomousRunDifferential 2026-12-21-01:05:
 * Real driver, real worker processes, real python3. The example-only cases need no third-party packages.
 * Hypothesis fuzzing cases need an interpreter with Hypothesis: FUSION_HYPOTHESIS_PYTHON, or python3 if it already has it; they are skipped otherwise (no network installs in tests).
 * The parse benchmark replays Assignment 4b: identical revisions pass, every historical candidate fails with a shrunk counterexample, and the maintainers' trade-off passes only once it is explicitly permitted.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { normalizeDifferentialSpec, reproCommand, runDifferential, vacuityProblem, writeDriver, type DifferentialSpec } from "../differential/runner.js";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "fusion-differential-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function hasHypothesis(python: string): boolean {
  return spawnSync(python, ["-c", "import hypothesis"], { encoding: "utf8" }).status === 0;
}
const hypothesisPython = [process.env.FUSION_HYPOTHESIS_PYTHON, "python3"].find((p): p is string => Boolean(p) && hasHypothesis(p!));

function revision(name: string, source: string): string {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mod.py"), source);
  return dir;
}

const BASE = `def f(x):
    if x == 3:
        raise ValueError("three")
    return x * 2
`;
const CANDIDATE = `import time

def f(x):
    if x == 3:
        raise KeyError("three")      # exception type changed
    if x == 4:
        return 9                     # value changed
    if x == 5:
        time.sleep(30)               # now hangs
    if x == 6:
        return 13                    # value changed, but permitted below
    return x * 2
`;

function spec(extra: Partial<DifferentialSpec> = {}): DifferentialSpec {
  return normalizeDifferentialSpec({ setup: "import mod", importCheck: "mod", call: "mod.f(x)", examples: [1, 3, 4, 5, 6].map((x) => ({ x })), timeoutMs: 1500, ...extra });
}

describe("differential driver (example-only, no third-party packages)", () => {
  const base = revision("base", BASE);
  const candidate = revision("candidate", CANDIDATE);

  it("reports value, exception-type and timeout changes, honours permitted changes, and restarts a hung worker", async () => {
    const permitted = [{ id: "six", reason: "the assignment changes f(6)", when: "x == 6 and cand.value == '13'" }];
    const report = await runDifferential({ spec: spec({ permitted }), workDir: join(scratch, "w1"), baseDir: base, candidateDir: candidate, projectPython: "python3" });
    expect(report.error).toBeUndefined();
    expect(report.passed).toBe(false);
    const byInput = Object.fromEntries(report.examples!.differing.map((d) => [d.args.x, d]));
    expect(Object.keys(byInput).sort()).toEqual(["3", "4", "5"]);
    expect(byInput[3]!.base).toMatchObject({ kind: "raise", type: "builtins.ValueError" });
    expect(byInput[3]!.candidate).toMatchObject({ kind: "raise", type: "builtins.KeyError" });
    expect(byInput[4]!.candidate).toMatchObject({ kind: "value", value: "9" });
    expect(byInput[5]!.candidate.kind).toBe("timeout");
    expect(report.permittedHits).toEqual({ six: 1 });
    expect(report.workerRestarts).toEqual({ base: 0, candidate: 1 });
    expect(report.importCheck!.candidate!.insideRevision).toBe(true);
  });

  it("passes identical revisions, and 'any' exception equivalence ignores the exception type", async () => {
    const same = await runDifferential({ spec: spec(), workDir: join(scratch, "w2"), baseDir: base, candidateDir: revision("base-copy", BASE), projectPython: "python3" });
    expect(same.passed).toBe(true);
    expect(same.checked).toBe(5);
    const loose = await runDifferential({ spec: spec({ examples: [{ x: 3 }], exceptions: "any" }), workDir: join(scratch, "w3"), baseDir: base, candidateDir: candidate, projectPython: "python3" });
    expect(loose.passed).toBe(true);
  });

  it("refuses to compare when the checked module is not loaded from the revision directory", async () => {
    const report = await runDifferential({ spec: spec({ setup: "import json", importCheck: "json", call: "json.dumps(x)" }), workDir: join(scratch, "w4"), baseDir: base, candidateDir: candidate, projectPython: "python3" });
    expect(report.passed).toBe(false);
    expect(report.error).toMatch(/importCheck module was not loaded from its revision directory/);
  });

  it("replays a single input with the repro command", async () => {
    const workDir = join(scratch, "w5");
    await runDifferential({ spec: spec(), workDir, baseDir: base, candidateDir: candidate, projectPython: "python3" });
    await writeDriver(workDir);
    const command = reproCommand({ workDir, baseDir: base, candidateDir: candidate, projectPython: "python3" }, { x: 4 });
    const result = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" });
    expect(result.status).toBe(1);
    const out = JSON.parse(result.stdout);
    expect(out.difference.base.value).toBe("8");
    expect(out.difference.candidate.value).toBe("9");
  });
});

describe("differential driver robustness (independent review findings)", () => {
  const one = (call: string, examples: Array<Record<string, unknown>>) => normalizeDifferentialSpec({ setup: "import mod", importCheck: "mod", call, examples, timeoutMs: 1500 });
  const compare = (name: string, baseSrc: string, candSrc: string, spec: DifferentialSpec) =>
    runDifferential({ spec, workDir: join(scratch, `rb-${name}`), baseDir: revision(`rb-${name}-base`, baseSrc), candidateDir: revision(`rb-${name}-cand`, candSrc), projectPython: "python3" });

  it("keeps the protocol intact when the code under test prints", async () => {
    const src = "print('import-time noise')\ndef f(x):\n    print('debug', x)\n    return x + 1\n";
    const report = await compare("print", src, src, one("mod.f(x)", [{ x: 1 }, { x: 2 }, { x: 3 }]));
    expect(report.error).toBeUndefined();
    expect(report.passed).toBe(true);
  });

  it("exposes vacuous specs: every call raising, or one constant value", async () => {
    const src = "def f(x):\n    return x * 2\n";
    const typo = await compare("typo", src, src, one("mod.gg(x)", [{ x: 1 }, { x: 2 }, { x: 3 }]));
    expect(typo.passed).toBe(true);
    expect(vacuityProblem(typo)).toMatch(/returned a value for only 0 of 3/);
    const constant = await compare("const", src, src, normalizeDifferentialSpec({ setup: "import mod", call: "mod.f(x)", project: "'same'", examples: [{ x: 1 }, { x: 2 }, { x: 3 }] }));
    expect(vacuityProblem(constant)).toMatch(/same value for every input/);
    const healthy = await compare("healthy", src, src, one("mod.f(x)", [{ x: 1 }, { x: 2 }, { x: 3 }]));
    expect(vacuityProblem(healthy)).toBeUndefined();
  });

  it("gives identical code identical reprs (fixed hash seed) and compares values beyond the display limit", async () => {
    const sets = "def f(x):\n    return {'alpha' + str(x), 'beta', 'gamma', 'delta', 'epsilon'}\n";
    expect((await compare("hashseed", sets, sets, one("mod.f(x)", [{ x: 1 }, { x: 2 }]))).passed).toBe(true);
    const long = await compare("long", "def f(x):\n    return 'a' * 3000 + 'b'\n", "def f(x):\n    return 'a' * 3000 + 'c'\n", one("mod.f(x)", [{ x: 1 }]));
    expect(long.passed).toBe(false);
  });

  it("reports a worker that exits as an exception outcome, not a timeout", async () => {
    const report = await compare("exit", "def f(x):\n    return x\n", "import os\ndef f(x):\n    os._exit(3)\n", one("mod.f(x)", [{ x: 1 }]));
    expect(report.examples!.differing[0]!.candidate).toMatchObject({ kind: "raise", type: "WorkerExited" });
  });

  it("ignores stale bytecode whose source was edited with the same size and mtime", async () => {
    const base = revision("pyc-base", "def f(x):\n    return x*2\n");
    const cand = revision("pyc-cand", "def f(x):\n    return x*2\n");
    const file = join(cand, "mod.py");
    spawnSync("python3", ["-c", `import py_compile; py_compile.compile(${JSON.stringify(file)})`]);
    const { atime, mtime } = statSync(file);
    writeFileSync(file, "def f(x):\n    return x*3\n");
    utimesSync(file, atime, mtime);
    const report = await runDifferential({ spec: one("mod.f(x)", [{ x: 2 }]), workDir: join(scratch, "rb-pyc"), baseDir: base, candidateDir: cand, projectPython: "python3" });
    expect(report.passed).toBe(false);
    expect(report.examples!.differing[0]!.candidate.value).toBe("6");
  });

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-02:30:
  The driver executes candidate code, so it runs in the OS sandbox: the candidate cannot write outside the driver work directory, including into its own revision or the base.
  */
  it("runs candidate code in the sandbox: writes to the host, the base and its own revision fail", async () => {
    const target = join(scratch, "escape.txt");
    const writer = `import os\ndef f(x):\n    for p in [${JSON.stringify(target)}, os.path.join(os.path.dirname(__file__), 'own.txt'), ${JSON.stringify(join(scratch, "rb-sandbox-base", "base.txt"))}]:\n        try:\n            open(p, 'w').write('x')\n            return 'wrote ' + p\n        except OSError:\n            pass\n    return 'confined'\n`;
    const report = await compare("sandbox", "def f(x):\n    return 'confined'\n", writer, one("mod.f(x)", [{ x: 1 }]));
    expect(report.error).toBeUndefined();
    expect(report.passed).toBe(true);
    for (const path of [target, join(scratch, "rb-sandbox-cand", "own.txt"), join(scratch, "rb-sandbox-base", "base.txt")]) expect(() => statSync(path)).toThrow();
  });

  it("refuses generated inputs when no interpreter with Hypothesis is supplied (nothing is installed)", async () => {
    const fuzz = normalizeDifferentialSpec({ setup: "import mod", importCheck: "mod", call: "mod.f(x)", inputs: { x: { integers: { min: 0, max: 9 } } }, timeoutMs: 1500 });
    await expect(compare("nohyp", "def f(x):\n    return x\n", "def f(x):\n    return x\n", fuzz)).rejects.toThrow(/cannot install \(no network\); use explicit examples only/);
  });
});

describe.skipIf(!hypothesisPython)("differential fuzzing with Hypothesis", () => {
  it("shrinks to a minimal counterexample, deterministically for a fixed seed", async () => {
    const base = revision("fz-base", "def g(s):\n    return s.upper()\n");
    const candidate = revision("fz-cand", "def g(s):\n    return s.upper() if 'b' not in s else s\n");
    const fuzzSpec = normalizeDifferentialSpec({ setup: "import mod", importCheck: "mod", call: "mod.g(s)", inputs: { s: { text: { alphabet: "abc", maxSize: 8 } } }, maxExamples: 300, seed: 7 });
    const run = (n: number) => runDifferential({ spec: fuzzSpec, workDir: join(scratch, `fz${n}`), baseDir: base, candidateDir: candidate, projectPython: "python3", driverPython: hypothesisPython });
    const [first, second] = [await run(1), await run(2)];
    expect(first.passed).toBe(false);
    expect(first.fuzz!.counterexample!.args).toEqual({ s: "b" });
    expect(second.fuzz!.counterexample).toEqual({ ...first.fuzz!.counterexample, base: { ...first.fuzz!.counterexample!.base, seconds: expect.any(Number) }, candidate: { ...first.fuzz!.counterexample!.candidate, seconds: expect.any(Number) } });
  });
});

describe.skipIf(!hypothesisPython)("parse benchmark (Assignment 4b)", () => {
  const fixture = join(here, "fixtures", "parse-benchmark");
  const baseSpec = normalizeDifferentialSpec(JSON.parse(readFileSync(join(fixture, "spec.json"), "utf8")));
  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:05:
  Upstream 7418f8d changes behavior in exactly two observed ways, each authorized by its own narrow benchmark exception; neither may absorb unrelated differences.
  all-fill-field: the parse now fails (None) where base parsed a non-empty field made only of fill characters (' ' or 'x', the benchmark's fills). Only string values are inspected; a typed value such as 0 in {:d}{:<} once made the rule raise, which silently never permits.
  all-fill-resplit: the parse still succeeds but characters move between adjacent fields or into fill padding, because a fill-only field value is no longer allowed. Boundaries: identical arity and named fields; the changed positions are contiguous and keep their types; every changed candidate value occurs in the input text; and at least one changed base value was a non-empty fill-only string.
  Exhaustive check (all 5280 benchmark formats x all texts up to 3 characters of the spec alphabet): 3971 differences, 3245 all-fill-field and 726 all-fill-resplit, none uncovered and none matched by both (Claude-2 evidence, dealspec-pilot fusion/rc3/investigation/claude-2-allfill-release).
  */
  const allFill = { id: "all-fill-field", reason: "Maintainers' trade-off in 7418f8d: a field made only of fill characters no longer matches, so the parse returns None.", when: "base.kind == 'value' and cand.value == 'None' and base.data is not None and any(isinstance(v, str) and v != '' and set(v) <= set(' x') for v in base.data[0])" };
  const resplit = { id: "all-fill-resplit", reason: "Maintainers' trade-off in 7418f8d: a field may not consist only of fill characters, so adjacent fields or fill padding re-split the same text.", when: "base.kind == 'value' and cand.kind == 'value' and base.data is not None and cand.data is not None and base.data[1] == cand.data[1] and len(base.data[0]) == len(cand.data[0]) and (lambda b, c, d: d != [] and d == list(range(d[0], d[-1] + 1)) and all(type(b[i]) is type(c[i]) and str(c[i]) in text for i in d) and any(isinstance(b[i], str) and b[i] != '' and set(b[i]) <= set(' x') for i in d))(base.data[0], cand.data[0], [i for i, (u, v) in enumerate(zip(base.data[0], cand.data[0])) if u != v])" };
  const tradeoffs = [...baseSpec.permitted!, allFill, resplit];

  function candidateDir(name: string): string {
    const dir = join(scratch, `parse-${name}`);
    cpSync(join(fixture, "base"), dir, { recursive: true });
    if (name !== "base") {
      const applied = spawnSync("git", ["apply", "--unsafe-paths", "--directory=.", join(fixture, "candidates", `${name}.patch`)], { cwd: dir, encoding: "utf8" });
      if (applied.status !== 0) throw new Error(`patch ${name} failed: ${applied.stderr}`);
    }
    return dir;
  }
  const base = candidateDir("base");
  const run = (name: string, extra: Partial<DifferentialSpec> = {}) =>
    runDifferential({ spec: { ...baseSpec, ...extra }, workDir: join(scratch, `pw-${name}-${extra.permitted ? "p" : "n"}`), baseDir: base, candidateDir: candidateDir(name), projectPython: "python3", driverPython: hypothesisPython });

  it("passes identical revisions and permits the reported hang becoming a quick None", async () => {
    const report = await run("base");
    expect(report.passed).toBe(true);
    const upstream = await run("upstream-7418f8d");
    expect(upstream.permittedHits!["mismatch-no-longer-hangs"]).toBe(1);
  }, 120_000);

  it("rejects every historical Fusion candidate with a shrunk counterexample, even with both of the maintainers' trade-offs permitted", async () => {
    for (const name of ["fusion-run1", "fusion-run2", "fusion-run3"]) {
      const report = await run(name, { permitted: tradeoffs });
      expect(report.passed, name).toBe(false);
      const ce = report.fuzz!.counterexample ?? report.examples!.differing[0]!;
      expect(String(ce.args.fmt).length + String(ce.args.text).length, name).toBeLessThan(12);
    }
  }, 300_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-05:53:
  Known-regression detection must not depend on random generation: the all-fill difference is pinned with explicit examples (no generators), which run identically under every Hypothesis version and seed.
  Discovery by fuzzing is a separate claim; with independent per-input generators it is seed- and version-dependent (Claude-2 diagnosis, RC3 successor).

  FNXC:AutonomousRunDifferential 2026-12-22-06:05:
  Each exception is pinned separately: the None cases (including a typed field before the fill-only one) need all-fill-field, and the re-split cases are still rejected when only all-fill-field is permitted.
  */
  const noneCases = [{ fmt: "{:<}", text: " " }, { fmt: "{:x<}", text: "x" }, { fmt: "{:^}|", text: "  |" }, { fmt: "{:d}{:<}", text: "0 " }];
  const resplitCases = [{ fmt: "{:<}{:<}", text: " 11" }, { fmt: "{:x<}{}", text: "xab" }, { fmt: "{:d}{:<}", text: "11 " }, { fmt: "{:x<}{:<}", text: " x " }];

  it("rejects the known all-fill counterexamples deterministically from explicit examples alone", async () => {
    const strict = await run("upstream-7418f8d", { inputs: {}, examples: noneCases });
    expect(strict.passed).toBe(false);
    expect(strict.examples!.differing).toHaveLength(noneCases.length);
    expect(strict.examples!.differing.map((d) => d.candidate.value)).toEqual(noneCases.map(() => "None"));
    const permitted = await run("upstream-7418f8d", { inputs: {}, examples: noneCases, permitted: [...baseSpec.permitted!, allFill] });
    expect(permitted.passed).toBe(true);
    expect(permitted.permittedHits!["all-fill-field"]).toBe(noneCases.length);
  }, 120_000);

  it("rejects the known re-split counterexamples deterministically, and accepts them only under the separate re-split exception", async () => {
    const strict = await run("upstream-7418f8d", { inputs: {}, examples: resplitCases });
    expect(strict.examples!.differing.map((d) => d.args)).toEqual(resplitCases);
    expect(strict.examples!.differing.every((d) => d.candidate.kind === "value" && d.candidate.value !== "None")).toBe(true);
    const narrowOnly = await run("upstream-7418f8d", { inputs: {}, examples: resplitCases, permitted: [...baseSpec.permitted!, allFill] });
    expect(narrowOnly.examples!.differing).toHaveLength(resplitCases.length);
    const both = await run("upstream-7418f8d", { inputs: {}, examples: [...noneCases, ...resplitCases], permitted: tradeoffs });
    expect(both.passed).toBe(true);
    expect(both.permittedHits).toMatchObject({ "all-fill-field": noneCases.length, "all-fill-resplit": resplitCases.length });
  }, 120_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:05:
  Negative regression cases for the two exceptions: a synthetic candidate returns crafted outputs that cross each boundary, and every one must still be reported with both exceptions permitted.
  */
  it("keeps both exceptions narrow: crafted outputs outside their boundaries are still rejected", async () => {
    const crafted: Array<[string, string, string]> = [
      ["{:<}{:<}", "abc", "(('ab', 'c'), {})"], // re-split with no fill-only base field
      ["{:<}{:<}", " 11", "((' 1', '9'), {})"], // changed value not taken from the text
      ["{:d}{:<}", "11 ", "(('1', '1'), {})"], // changed value changes type
      ["{:<}{:<}", " 22", "((' 22',), {})"], // arity changes
      ["{:<}{:<}", " 33", "((' 3', '3'), {'k': '3'})"], // named fields change
      ["{:<}|{:<}|{:<}", " |b|c", "((' |', 'b', '|c'), {})"], // non-contiguous changes
      ["{:<}", "a", "None"], // None without a fill-only base field
      ["{:d}", "5", "None"], // None for a typed field: the guard must not permit it
    ];
    const wrapped = join(scratch, "parse-crafted");
    cpSync(join(fixture, "base"), wrapped, { recursive: true });
    const table = crafted.map(([fmt, text, out]) => `(${JSON.stringify(fmt)}, ${JSON.stringify(text)}): ${out}`).join(", ");
    writeFileSync(join(wrapped, "parse", "__init__.py"), readFileSync(join(wrapped, "parse", "__init__.py"), "utf8") + `\n_crafted = {${table}}\n_real_parse = parse\n\nclass _Crafted:\n    def __init__(self, fixed, named):\n        self.fixed, self.named = fixed, named\n\ndef parse(format, string, *args, **kwargs):\n    if (format, string) in _crafted:\n        out = _crafted[(format, string)]\n        return None if out is None else _Crafted(*out)\n    return _real_parse(format, string, *args, **kwargs)\n`);
    const report = await runDifferential({ spec: { ...baseSpec, inputs: {}, examples: crafted.map(([fmt, text]) => ({ fmt, text })), permitted: tradeoffs }, workDir: join(scratch, "pw-crafted"), baseDir: base, candidateDir: wrapped, projectPython: "python3", driverPython: hypothesisPython });
    expect(report.passed).toBe(false);
    expect(report.examples!.differing.map((d) => [d.args.fmt, d.args.text])).toEqual(crafted.map(([fmt, text]) => [fmt, text]));
    expect(report.permittedHits).toMatchObject({ "all-fill-field": 0, "all-fill-resplit": 0 });
  }, 120_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:11:
  Follow-up to the release fix: discovery by fuzzing alone, with no explicit known cases, now rests on the spec's fmt-to-text relation rather than a coincidence of independent draws.
  Under independent generation this was seed- and version-dependent (0 differing inputs in 1500 at seed 0 under Hypothesis 6.122.3); mandatory detection still lives in the explicit-example tests above.
  */
  it("discovers the all-fill trade-off by relational fuzzing alone, and finds nothing outside the two authorized exceptions", async () => {
    const strict = await run("upstream-7418f8d", { examples: [] });
    expect(strict.passed).toBe(false);
    expect(strict.fuzz!.counterexample!.candidate.value).toBe("None");
    const permitted = await run("upstream-7418f8d", { examples: [], permitted: tradeoffs });
    expect(permitted.passed).toBe(true);
    expect(permitted.fuzz!.examples).toBe(baseSpec.maxExamples);
    expect(permitted.permittedHits!["all-fill-field"]).toBeGreaterThan(0);
    expect(permitted.permittedHits!["all-fill-resplit"]).toBeGreaterThan(0);
  }, 300_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:05:
  Randomized exploration is preserved but no longer carries the mandatory detection claim: the strict verdict is guaranteed by the explicit known cases, while the full 1500-example fuzz still runs in both runs and must find no difference outside the two authorized exceptions.
  */
  it("explores randomly, rejects upstream strictly, and accepts it only once both trade-offs are explicitly permitted", async () => {
    const examples = [...baseSpec.examples!, ...noneCases, ...resplitCases];
    const strict = await run("upstream-7418f8d", { examples });
    expect(strict.passed).toBe(false);
    expect(strict.examples!.differing.map((d) => d.args)).toEqual([...noneCases, ...resplitCases]);
    expect(strict.fuzz!.error).toBeUndefined();
    expect(strict.fuzz!.examples).toBeGreaterThan(0);
    const permitted = await run("upstream-7418f8d", { examples, permitted: tradeoffs });
    expect(permitted.passed).toBe(true);
    expect(permitted.fuzz!.examples).toBe(baseSpec.maxExamples);
    expect(permitted.permittedHits).toMatchObject({ "mismatch-no-longer-hangs": 1, "all-fill-field": expect.any(Number), "all-fill-resplit": expect.any(Number) });
    expect(permitted.permittedHits!["all-fill-field"]).toBeGreaterThanOrEqual(noneCases.length);
    expect(permitted.permittedHits!["all-fill-resplit"]).toBeGreaterThanOrEqual(resplitCases.length);
  }, 300_000);
});
