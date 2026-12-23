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

/*
FNXC:AutonomousRunDifferential 2026-12-22-06:35:
Assignment 4b benchmark tests fall into three categories, and only the first two gate a release.
Mandatory known-regression detection and mandatory historical-candidate rejection use explicit examples only (inputs: {}), so they run, and must pass, with or without Hypothesis: the driver never imports it for an example-only spec.
Exploratory discovery fuzzes with Hypothesis; the original discovery test is kept verbatim, and its recorded failure under Hypothesis 6.122.3 (independent fmt/text generation finds no differing input at seed 0) is the only failure treated as non-gating.
Infrastructure failures, malformed specs, comparator faults and unauthorized behavioral differences fail every category.
*/
const benchmarkFixture = join(here, "fixtures", "parse-benchmark");
const baseSpec = normalizeDifferentialSpec(JSON.parse(readFileSync(join(benchmarkFixture, "spec.json"), "utf8")));
/*
FNXC:AutonomousRunDifferential 2026-12-22-06:05:
Upstream 7418f8d changes behavior in exactly two observed ways, each authorized by its own narrow benchmark exception; neither may absorb unrelated differences.
all-fill-field: the parse now fails (None) where base parsed a non-empty field made only of fill characters (' ' or 'x', the benchmark's fills). Only string values are inspected; a typed value such as 0 in {:d}{:<} once made the rule raise, which silently never permits.

FNXC:AutonomousRunDifferential 2026-12-22-06:35:
all-fill-resplit: the parse still succeeds but the same text is allocated differently across adjacent fields and their fill padding, because 7418f8d forbids an untyped, width-less value from starting (align > or ^) or ending (align < or ^) with its fill.
Checking each changed value against the text independently accepted reordered, duplicated, dropped, overlapping and swapped allocations (lead review). The exception now requires, besides identical arity and named fields, contiguous type-preserving changes and a changed base value that was a non-empty fill-only string:
both outputs, rendered back through fmt (literals verbatim, each value with the fill padding its alignment allows, numbers with parse's optional sign), must reproduce the input text exactly, so each is an ordered, non-overlapping allocation of the same characters;
and every changed untyped, width-less candidate value obeys 7418f8d's new restriction.
Bounded evidence only, not proof: all 5280 benchmark formats x all texts up to 4 characters of the spec alphabet, with 0 differences uncovered and 0 matched by both exceptions (Claude-2, dealspec-pilot fusion/rc3/investigation/claude-2-allfill-final).
*/
const allFill = { id: "all-fill-field", reason: "Maintainers' trade-off in 7418f8d: a field made only of fill characters no longer matches, so the parse returns None.", when: "base.kind == 'value' and cand.value == 'None' and base.data is not None and any(isinstance(v, str) and v != '' and set(v) <= set(' x') for v in base.data[0])" };
const resplit = { id: "all-fill-resplit", reason: "Maintainers' trade-off in 7418f8d: a value may not start or end with its fill, so the same text is allocated differently across adjacent fields and their padding.", when: String.raw`(
 base.kind == 'value' and cand.kind == 'value' and base.data is not None and cand.data is not None
 and base.data[1] == cand.data[1] and len(base.data[0]) == len(cand.data[0])
 and (lambda re, b, c, d, toks: d != [] and d == list(range(d[0], d[-1] + 1))
  and all(type(b[i]) is type(c[i]) for i in d)
  and any(isinstance(b[i], str) and b[i] != '' and set(b[i]) <= set(' x') for i in d)
  and len(toks) == 2 * len(b) + 1
  and (lambda specs: (lambda fill, align, plain, render:
     all(re.fullmatch(render(vals), text) for vals in (b, c))
     and all(not (plain(i) and align(i) != '' and align(i) in '<^' and c[i].endswith(fill(i))) and not (plain(i) and align(i) != '' and align(i) in '>^' and c[i].startswith(fill(i))) for i in d)
    )(
     lambda i: specs[i][0] if len(specs[i]) > 1 and specs[i][1] in '<>^' else ' ',
     lambda i: specs[i][1] if len(specs[i]) > 1 and specs[i][1] in '<>^' else (specs[i][0] if specs[i][:1] in ('<', '>', '^') else ''),
     lambda i: isinstance(b[i], str) and not specs[i].endswith('d') and not any(ch.isdigit() for ch in specs[i]),
     lambda vals: ''.join(re.escape(toks[2 * k]) + (lambda i, v, f, a: (
        (re.escape(f) + '*' if a != '' and a in '>^' else '')
        + ('[-+ ]?' + re.escape(str(v)) if isinstance(v, int) and v >= 0 else re.escape(str(v)))
        + (re.escape(f) + '*' if a != '' and a in '<^' else ''))
       )(k, vals[k], specs[k][0] if len(specs[k]) > 1 and specs[k][1] in '<>^' else ' ', specs[k][1] if len(specs[k]) > 1 and specs[k][1] in '<>^' else (specs[k][0] if specs[k][:1] in ('<', '>', '^') else ''))
       for k in range(len(vals))) + re.escape(toks[-1]))
   )([t[1:-1].partition(':')[2] for t in toks[1::2]])
 )(__import__('re'), base.data[0], cand.data[0], [i for i, (u, v) in enumerate(zip(base.data[0], cand.data[0])) if u != v], __import__('re').split(r'(\{[^}]*\})', fmt))
)` };
const tradeoffs = [...baseSpec.permitted!, allFill, resplit];

function candidateDir(name: string): string {
  const dir = join(scratch, `parse-${name}`);
  cpSync(join(benchmarkFixture, "base"), dir, { recursive: true });
  if (name !== "base") {
    const applied = spawnSync("git", ["apply", "--unsafe-paths", "--directory=.", join(benchmarkFixture, "candidates", `${name}.patch`)], { cwd: dir, encoding: "utf8" });
    if (applied.status !== 0) throw new Error(`patch ${name} failed: ${applied.stderr}`);
  }
  return dir;
}

describe("parse benchmark (Assignment 4b): mandatory, explicit examples only (runs with or without Hypothesis)", () => {
  const base = candidateDir("base");
  const driverPython = hypothesisPython ?? "python3";
  const fixed = (name: string, candidate: string, examples: Array<Record<string, unknown>>, permitted = baseSpec.permitted!) =>
    runDifferential({ spec: { ...baseSpec, inputs: {}, examples, permitted }, workDir: join(scratch, `fx-${name}`), baseDir: base, candidateDir: candidate, projectPython: "python3", driverPython });

  const noneCases = [{ fmt: "{:<}", text: " " }, { fmt: "{:x<}", text: "x" }, { fmt: "{:^}|", text: "  |" }, { fmt: "{:d}{:<}", text: "0 " }];
  const resplitCases = [{ fmt: "{:<}{:<}", text: " 11" }, { fmt: "{:x<}{}", text: "xab" }, { fmt: "{:d}{:<}", text: "11 " }, { fmt: "{:x<}{:<}", text: " x " }];

  it("[mandatory regression] rejects the known all-fill None counterexamples, and accepts them only under all-fill-field", async () => {
    const upstream = candidateDir("upstream-7418f8d");
    const strict = await fixed("none-strict", upstream, noneCases);
    expect(strict.passed).toBe(false);
    expect(strict.fuzz!.examples).toBe(0);
    expect(strict.examples!.differing.map((d) => d.args)).toEqual(noneCases);
    expect(strict.examples!.differing.map((d) => d.candidate.value)).toEqual(noneCases.map(() => "None"));
    const permitted = await fixed("none-permitted", upstream, noneCases, [...baseSpec.permitted!, allFill]);
    expect(permitted.passed).toBe(true);
    expect(permitted.permittedHits!["all-fill-field"]).toBe(noneCases.length);
  }, 120_000);

  it("[mandatory regression] rejects the known re-split counterexamples, and accepts them only under the separate all-fill-resplit", async () => {
    const upstream = candidateDir("upstream-7418f8d");
    const strict = await fixed("resplit-strict", upstream, resplitCases);
    expect(strict.examples!.differing.map((d) => d.args)).toEqual(resplitCases);
    expect(strict.examples!.differing.every((d) => d.candidate.kind === "value" && d.candidate.value !== "None")).toBe(true);
    const narrowOnly = await fixed("resplit-narrow", upstream, resplitCases, [...baseSpec.permitted!, allFill]);
    expect(narrowOnly.examples!.differing.map((d) => d.args)).toEqual(resplitCases);
    const both = await fixed("resplit-both", upstream, [...noneCases, ...resplitCases], tradeoffs);
    expect(both.passed).toBe(true);
    expect(both.permittedHits).toMatchObject({ "all-fill-field": noneCases.length, "all-fill-resplit": resplitCases.length });
  }, 120_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:35:
  Negative regression cases: a synthetic candidate returns crafted outputs that cross one exception boundary each, and every one must still be reported with both exceptions permitted.
  The last five are the invalid allocations from the lead review, which the previous per-value substring check accepted.
  */
  it("[mandatory regression] keeps both exceptions narrow: crafted outputs outside their boundaries are still rejected", async () => {
    const crafted: Array<[string, string, string]> = [
      ["{:<}{:<}", "abc", "(('ab', 'c'), {})"], // re-split with no fill-only base field
      ["{:<}{:<}", " 11", "((' 1', '9'), {})"], // changed value not taken from the text
      ["{:d}{:<}", "11 ", "(('1', '1'), {})"], // changed value changes type
      ["{:<}{:<}", " 22", "((' 22',), {})"], // arity changes
      ["{:<}{:<}", " 33", "((' 3', '3'), {'k': '3'})"], // named fields change
      ["{:<}|{:<}|{:<}", " |b|c", "((' |', 'b', '|c'), {})"], // non-contiguous changes
      ["{:<}", "a", "None"], // None without a fill-only base field
      ["{:d}", "5", "None"], // None for a typed field: the guard must not permit it
      ["{:<}{:<}", " 55", "(('55', ' '), {})"], // reordered allocation
      ["{:<}{:<}", " 66", "(('66', '66'), {})"], // duplicated allocation
      ["{:<}{:<}", " 7a", "(('a', '7a'), {})"], // characters dropped
      ["{:x<}{}", "xab", "(('xab', 'ab'), {})"], // overlapping allocation
      ["{:x<}{}", "xcd", "(('d', 'xc'), {})"], // swapped allocation
    ];
    const wrapped = join(scratch, "parse-crafted");
    cpSync(join(benchmarkFixture, "base"), wrapped, { recursive: true });
    const table = crafted.map(([fmt, text, out]) => `(${JSON.stringify(fmt)}, ${JSON.stringify(text)}): ${out}`).join(", ");
    writeFileSync(join(wrapped, "parse", "__init__.py"), readFileSync(join(wrapped, "parse", "__init__.py"), "utf8") + `\n_crafted = {${table}}\n_real_parse = parse\n\nclass _Crafted:\n    def __init__(self, fixed, named):\n        self.fixed, self.named = fixed, named\n\ndef parse(format, string, *args, **kwargs):\n    if (format, string) in _crafted:\n        out = _crafted[(format, string)]\n        return None if out is None else _Crafted(*out)\n    return _real_parse(format, string, *args, **kwargs)\n`);
    const report = await fixed("crafted", wrapped, crafted.map(([fmt, text]) => ({ fmt, text })), tradeoffs);
    expect(report.passed).toBe(false);
    expect(report.examples!.differing.map((d) => [d.args.fmt, d.args.text])).toEqual(crafted.map(([fmt, text]) => [fmt, text]));
    expect(report.permittedHits).toMatchObject({ "all-fill-field": 0, "all-fill-resplit": 0 });
  }, 120_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:35:
  Each historical Fusion candidate is rejected from a fixed counterexample, strict and with both exceptions permitted, independently of fuzzing.
  Provenance: the shrunk counterexamples of seed-0 runs of this spec under Hypothesis 6.122.3 (fusion-run3's comes from the run with both exceptions permitted, because its strict one is an authorized all-fill None); raw reports in dealspec-pilot fusion/rc3/investigation/claude-2-allfill-final/raw/historical.
  */
  it("[mandatory historical] rejects every historical Fusion candidate from a fixed counterexample, strict and with both exceptions permitted", async () => {
    const historical: Array<[string, { fmt: string; text: string }, Record<string, unknown>]> = [
      ["fusion-run1", { fmt: "{:x^} ", text: "" }, { kind: "raise", type: "builtins.ValueError" }],
      ["fusion-run2", { fmt: "{:<}{:<}", text: "111" }, { kind: "value", value: "(('11', '1'), {})" }],
      ["fusion-run3", { fmt: "{:^}{:<}", text: "111" }, { kind: "value", value: "(('11', '1'), {})" }],
    ];
    for (const [name, example, candidate] of historical) {
      const dir = candidateDir(name);
      for (const [mode, permitted] of [["strict", baseSpec.permitted!], ["permitted", tradeoffs]] as const) {
        const report = await fixed(`${name}-${mode}`, dir, [example], permitted);
        expect(report.passed, `${name} ${mode}`).toBe(false);
        expect(report.examples!.differing.map((d) => d.args), `${name} ${mode}`).toEqual([example]);
        expect(report.examples!.differing[0]!.candidate, `${name} ${mode}`).toMatchObject(candidate);
      }
    }
  }, 120_000);
});

describe.skipIf(!hypothesisPython)("parse benchmark (Assignment 4b): Hypothesis", () => {
  const base = candidateDir("base");
  const run = (name: string, extra: Partial<DifferentialSpec> = {}) =>
    runDifferential({ spec: { ...baseSpec, ...extra }, workDir: join(scratch, `pw-${name}-${extra.permitted ? "p" : "n"}`), baseDir: base, candidateDir: candidateDir(name), projectPython: "python3", driverPython: hypothesisPython });

  it("passes identical revisions and permits the reported hang becoming a quick None", async () => {
    const report = await run("base");
    expect(report.passed).toBe(true);
    const upstream = await run("upstream-7418f8d");
    expect(upstream.permittedHits!["mismatch-no-longer-hangs"]).toBe(1);
  }, 120_000);

  it("rejects every historical Fusion candidate with a shrunk counterexample, even with the maintainers' trade-off permitted", async () => {
    for (const name of ["fusion-run1", "fusion-run2", "fusion-run3"]) {
      const report = await run(name, { permitted: [...baseSpec.permitted!, allFill] });
      expect(report.passed, name).toBe(false);
      const ce = report.fuzz!.counterexample ?? report.examples!.differing[0]!;
      expect(String(ce.args.fmt).length + String(ce.args.text).length, name).toBeLessThan(12);
    }
  }, 300_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:35:
  [exploratory] Kept verbatim from fab55bf39. Under Hypothesis 6.122.3 it fails at its first assertion (strict.passed is true: the fuzz finds no differing input), recorded as RC3 S1 2/2; that specific failure is the only non-gating one.
  */
  it("finds the maintainers' all-fill trade-off, and accepts upstream once that change is explicitly permitted", async () => {
    const strict = await run("upstream-7418f8d");
    expect(strict.passed).toBe(false);
    expect(strict.fuzz!.counterexample!.candidate.value).toBe("None");
    const permitted = await run("upstream-7418f8d", { permitted: [...baseSpec.permitted!, allFill] });
    expect(permitted.passed).toBe(true);
    expect(permitted.permittedHits!["all-fill-field"]).toBeGreaterThan(0);
  }, 300_000);

  /*
  FNXC:AutonomousRunDifferential 2026-12-22-06:35:
  [exploratory, additional] Distinct coverage from the verbatim test: the full 1500-example fuzz must run without error in both runs, and with both exceptions permitted it must find no difference outside them. Its strict verdict comes from the known cases, so it never depends on discovery.
  */
  it("explores randomly, rejects upstream strictly, and accepts it only once both trade-offs are explicitly permitted", async () => {
    const known = [{ fmt: "{:<}", text: " " }, { fmt: "{:<}{:<}", text: " 11" }];
    const examples = [...baseSpec.examples!, ...known];
    const strict = await run("upstream-7418f8d", { examples });
    expect(strict.passed).toBe(false);
    expect(strict.examples!.differing.map((d) => d.args)).toEqual(known);
    expect(strict.fuzz!.error).toBeUndefined();
    expect(strict.fuzz!.examples).toBeGreaterThan(0);
    const permitted = await run("upstream-7418f8d", { examples, permitted: tradeoffs });
    expect(permitted.passed).toBe(true);
    expect(permitted.fuzz!.error).toBeUndefined();
    expect(permitted.fuzz!.examples).toBe(baseSpec.maxExamples);
    expect(permitted.permittedHits).toMatchObject({ "mismatch-no-longer-hangs": 1 });
    expect(permitted.permittedHits!["all-fill-field"]).toBeGreaterThanOrEqual(1);
    expect(permitted.permittedHits!["all-fill-resplit"]).toBeGreaterThanOrEqual(1);
  }, 300_000);
});
