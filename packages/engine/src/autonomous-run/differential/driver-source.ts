/*
FNXC:AutonomousRunDifferential 2026-12-21-00:57:
Python source of the behavioral differential driver, embedded as a string so the published CLI bundle needs no extra asset staging.
It is written to <runDir>/differential/driver.py at use time. Keep this the single copy of the driver.
*/
export const DIFFERENTIAL_DRIVER_SOURCE = String.raw`"""Fusion behavioral differential driver.

Runs the same generated inputs against a BASE and a CANDIDATE revision of a
Python project and reports behavioral differences that are not explicitly
permitted.

- Input generation and counterexample shrinking: Hypothesis (MPL-2.0), used as an
  installed dependency, deterministic via an explicit seed and no example database.
- Exception equivalence modes follow CrossHair's "diffbehavior"
  (ExceptionEquivalenceType: ALL / SAME_TYPE / TYPE_AND_MESSAGE; MIT).
- Each revision runs in its own worker process so two versions of the same
  module never share an interpreter, and a call that exceeds the timeout is
  recorded as a "timeout" outcome by killing and restarting that worker.

Usage:
  driver.py run   --spec S --base DIR --candidate DIR --out REPORT.json [--python PY]
  driver.py repro --spec S --base DIR --candidate DIR --args JSON       [--python PY]
  driver.py worker --spec S --root DIR      (internal)
"""
import argparse
import hashlib
import json
import os
import selectors
import subprocess
import sys
import tempfile
import time
import traceback
import types

PROTOCOL_VERSION = 1


# --------------------------------------------------------------------------- worker


def _worker(spec_path, root):
    # The protocol gets a private copy of the real stdout; anything the code under test prints goes to stderr.
    out = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    spec = json.load(open(spec_path))
    for entry in reversed(spec.get("path", ["."])):
        sys.path.insert(0, os.path.normpath(os.path.join(root, entry)))
    namespace = {}
    hello = {"protocol": PROTOCOL_VERSION, "root": os.path.realpath(root)}
    try:
        exec(compile(spec.get("setup", ""), "<setup>", "exec"), namespace)
        module_name = spec.get("importCheck")
        if module_name:
            module = sys.modules.get(module_name) or __import__(module_name)
            hello["importCheck"] = os.path.realpath(getattr(module, "__file__", "") or "")
    except BaseException:
        hello["setupError"] = traceback.format_exc(limit=5)
    out.write(json.dumps(hello) + "\n")
    out.flush()
    call = compile(spec["call"], "<call>", "eval")
    project = compile(spec["project"], "<project>", "eval") if spec.get("project") else None
    for line in sys.stdin:
        request = json.loads(line)
        out.write(json.dumps({"id": request["id"], "outcome": _invoke(namespace, call, project, request["args"])}) + "\n")
        out.flush()


def _invoke(namespace, call, project, args):
    scope = dict(namespace)
    scope.update(args)
    try:
        result = eval(call, scope)
        if project is not None:
            scope["result"] = result
            result = eval(project, scope)
    except (Exception, SystemExit) as error:  # noqa: BLE001 - every exception is an observable behavior
        message = str(error)
        return {"kind": "raise", "type": f"{type(error).__module__}.{type(error).__qualname__}", "message": message[:500], "messageHash": _digest(message)}
    try:
        data = json.loads(json.dumps(result))
    except (TypeError, ValueError, RecursionError):
        data = None
    full = repr(result)
    # Compare the full repr through its digest; only the displayed value is truncated.
    return {"kind": "value", "value": full[:2000], "valueHash": _digest(full), "data": data}


def _digest(text):
    return hashlib.sha256(text.encode("utf-8", "backslashreplace")).hexdigest()


# --------------------------------------------------------------------------- driver side


# Sentinel returned by Worker._read when the worker closed its output.
EOF = object()


class Worker:
    """One revision's worker process; restarted after a timeout."""

    def __init__(self, label, python, spec_path, root, timeout_s):
        self.label, self.python, self.spec_path, self.root, self.timeout_s = label, python, spec_path, root, timeout_s
        self.proc = None
        self.hello = None
        self.next_id = 0
        self.restarts = 0

    def start(self):
        env = dict(os.environ)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        # Fresh bytecode cache: a stale .pyc with the same size and mtime as an edited source would run old code.
        env["PYTHONPYCACHEPREFIX"] = tempfile.mkdtemp(prefix="fusion-diff-pycache-")
        # Identical code must give identical reprs (set/dict ordering of str keys).
        env["PYTHONHASHSEED"] = "0"
        env.pop("PYTHONPATH", None)
        self.proc = subprocess.Popen(
            [self.python, os.path.abspath(__file__), "worker", "--spec", self.spec_path, "--root", self.root],
            cwd=self.root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1, env=env,
        )
        self.hello = self._read(max(self.timeout_s, 30.0))
        if self.hello is None or self.hello is EOF:
            raise RuntimeError(f"{self.label} worker did not start")
        if self.hello.get("setupError"):
            raise RuntimeError(f"{self.label} setup failed:\n{self.hello['setupError']}")

    def _read(self, timeout_s):
        # None on timeout; EOF when the worker closed its output (exited), which can be observed before the process is reaped.
        selector = selectors.DefaultSelector()
        selector.register(self.proc.stdout, selectors.EVENT_READ)
        ready = selector.select(timeout_s)
        selector.close()
        if not ready:
            return None
        line = self.proc.stdout.readline()
        return json.loads(line) if line else EOF

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()
        self.proc = None

    def call(self, args):
        if self.proc is None or self.proc.poll() is not None:
            self.start()
        self.next_id += 1
        self.proc.stdin.write(json.dumps({"id": self.next_id, "args": args}) + "\n")
        self.proc.stdin.flush()
        started = time.monotonic()
        response = self._read(self.timeout_s)
        elapsed = time.monotonic() - started
        if response is None or response is EOF:
            exited = response is EOF or self.proc.poll() is not None
            self.stop()
            self.restarts += 1
            if exited and elapsed < self.timeout_s:
                return {"kind": "raise", "type": "WorkerExited", "message": "the worker process exited during the call", "seconds": round(elapsed, 3)}
            return {"kind": "timeout", "seconds": round(elapsed, 3)}
        if response.get("id") != self.next_id:
            raise RuntimeError(f"{self.label} worker protocol error: expected response {self.next_id}, got {response.get('id')}")
        outcome = response["outcome"]
        outcome["seconds"] = round(elapsed, 4)
        return outcome


def _namespace(outcome):
    return types.SimpleNamespace(kind=outcome.get("kind"), value=outcome.get("value"), data=outcome.get("data"),
                                 type=outcome.get("type"), message=outcome.get("message"))


def equivalent(base, cand, exceptions):
    if base["kind"] != cand["kind"]:
        return False
    if base["kind"] == "value":
        return base.get("valueHash", base["value"]) == cand.get("valueHash", cand["value"])
    if base["kind"] == "raise":
        if exceptions == "any":
            return True
        if exceptions == "type":
            return base["type"] == cand["type"]
        return base["type"] == cand["type"] and base.get("messageHash", base["message"]) == cand.get("messageHash", cand["message"])
    return True  # both timed out


class Comparator:
    def __init__(self, spec, base, cand):
        self.spec, self.base, self.cand = spec, base, cand
        self.exceptions = spec.get("exceptions", "type")
        self.permitted = [(rule, compile(rule["when"], f"<permitted:{rule['id']}>", "eval")) for rule in spec.get("permitted", [])]
        self.permitted_hits = {rule["id"]: 0 for rule in spec.get("permitted", [])}
        self.checked = 0
        # Distribution of base outcomes: lets the controller reject vacuous specs (every call raising, or one constant value).
        self.base_stats = {"value": 0, "raise": 0, "timeout": 0}
        self.base_values = set()

    def compare(self, args):
        self.checked += 1
        base = self.base.call(args)
        cand = self.cand.call(args)
        self.base_stats[base["kind"]] = self.base_stats.get(base["kind"], 0) + 1
        if base["kind"] == "value" and len(self.base_values) < 1000:
            self.base_values.add(base.get("valueHash", base["value"]))
        if equivalent(base, cand, self.exceptions):
            return None
        scope = {"args": args, "base": _namespace(base), "cand": _namespace(cand)}
        scope.update(args)
        for rule, expression in self.permitted:
            try:
                if eval(expression, scope):
                    self.permitted_hits[rule["id"]] += 1
                    return None
            except Exception:  # noqa: BLE001 - a broken rule never permits
                continue
        return {"args": args, "base": base, "candidate": cand}


def build_strategy(node):
    """Declarative input generators mapped onto Hypothesis strategies; {"python": "..."} is an escape hatch."""
    from hypothesis import strategies as st

    if not isinstance(node, dict) or len(node) != 1:
        raise ValueError(f"a generator must be an object with exactly one key, got {node!r}")
    (kind, value), = node.items()
    if kind == "text":
        value = value or {}
        alphabet = value.get("alphabet")
        return st.text(alphabet=alphabet if alphabet is not None else st.characters(codec="utf-8"),
                       min_size=value.get("minSize", 0), max_size=value.get("maxSize", 20))
    if kind == "integers":
        # Bounded to the range JSON numbers carry exactly, so reported counterexamples replay faithfully.
        return st.integers(min_value=value.get("min", -(2 ** 53)), max_value=value.get("max", 2 ** 53))
    if kind == "floats":
        return st.floats(min_value=value.get("min"), max_value=value.get("max"), allow_nan=value.get("allowNan", False), allow_infinity=value.get("allowInfinity", False))
    if kind == "booleans":
        return st.booleans()
    if kind == "none":
        return st.none()
    if kind == "just":
        return st.just(value)
    if kind == "sampledFrom":
        return st.sampled_from(value)
    if kind == "oneOf":
        return st.one_of(*[build_strategy(child) for child in value])
    if kind == "lists":
        return st.lists(build_strategy(value["elements"]), min_size=value.get("minSize", 0), max_size=value.get("maxSize", 10))
    if kind == "tuples":
        return st.tuples(*[build_strategy(child) for child in value])
    if kind == "concat":
        return st.tuples(*[build_strategy(child) for child in value]).map("".join)
    if kind == "repeat":
        return st.integers(min_value=value.get("min", 0), max_value=value.get("max", 10)).map(lambda n, s=value["text"]: s * n)
    if kind == "fromRegex":
        return st.from_regex(value, fullmatch=True)
    if kind == "python":
        return eval(value, {"st": st})
    raise ValueError(f"unknown generator {kind!r}")


def _workers(args, spec):
    timeout_s = spec.get("timeoutMs", 2000) / 1000.0
    python = args.python or sys.executable
    base = Worker("base", python, os.path.abspath(args.spec), os.path.abspath(args.base), timeout_s)
    cand = Worker("candidate", python, os.path.abspath(args.spec), os.path.abspath(args.candidate), timeout_s)
    base.start()
    cand.start()
    return base, cand


def _import_check(worker):
    found = worker.hello.get("importCheck")
    if found is None:
        return None
    root = os.path.realpath(worker.root)
    return {"file": found, "insideRevision": found.startswith(root + os.sep)}


def run(args):
    spec = json.load(open(args.spec))
    report = {"protocol": PROTOCOL_VERSION, "passed": False, "seed": spec.get("seed", 0), "spec": os.path.abspath(args.spec)}
    started = time.monotonic()
    try:
        base, cand = _workers(args, spec)
    except Exception as error:  # noqa: BLE001
        report["error"] = str(error)
        return _finish(args, report, started)
    try:
        report["importCheck"] = {"base": _import_check(base), "candidate": _import_check(cand)}
        misplaced = [k for k, v in report["importCheck"].items() if v and not v["insideRevision"]]
        if misplaced:
            report["error"] = f"importCheck module was not loaded from its revision directory for: {', '.join(misplaced)} (fix 'path'/'setup' in the spec)"
            return _finish(args, report, started)
        comparator = Comparator(spec, base, cand)
        explicit = [comparator.compare(example) for example in spec.get("examples", [])]
        report["examples"] = {"total": len(explicit), "differing": [d for d in explicit if d]}
        report["fuzz"] = _fuzz(spec, comparator)
        report["checked"] = comparator.checked
        report["permittedHits"] = comparator.permitted_hits
        report["baseOutcomes"] = dict(comparator.base_stats, distinctValues=len(comparator.base_values))
        report["workerRestarts"] = {"base": base.restarts, "candidate": cand.restarts}
        report["passed"] = not report["examples"]["differing"] and report["fuzz"].get("counterexample") is None and not report["fuzz"].get("error")
    finally:
        base.stop()
        cand.stop()
    return _finish(args, report, started)


def _fuzz(spec, comparator):
    inputs = spec.get("inputs") or {}
    max_examples = int(spec.get("maxExamples", 200))
    if not inputs or max_examples <= 0:
        return {"examples": 0, "counterexample": None}
    from hypothesis import HealthCheck, Phase, given, seed, settings
    from hypothesis import strategies as st

    strategies = {name: build_strategy(node) for name, node in inputs.items()}
    found = {}
    # Independent exploration stays the first branch; each relation re-derives some inputs from the others (see runner.ts FNXC note).
    independent = st.fixed_dictionaries(strategies)
    relations = [_relation(independent, rel["derive"]) for rel in spec.get("relations") or []]
    combined = st.one_of(independent, *relations) if relations else independent

    @seed(int(spec.get("seed", 0)))
    @settings(max_examples=max_examples, database=None, deadline=None, derandomize=False, report_multiple_bugs=False,
              suppress_health_check=list(HealthCheck), phases=[Phase.generate, Phase.shrink], print_blob=False)
    @given(combined)
    def prop(generated):
        difference = comparator.compare(generated)
        if difference:
            found["last"] = difference  # Hypothesis replays the minimal failing example last
            raise AssertionError("behavioral difference")

    before = comparator.checked
    try:
        prop()
    except AssertionError:
        pass
    except Exception as error:  # noqa: BLE001
        return {"examples": comparator.checked - before, "counterexample": found.get("last"), "error": f"{type(error).__name__}: {error}"}
    return {"examples": comparator.checked - before, "maxExamples": max_examples, "counterexample": found.get("last")}


def _relation(independent, derive):
    """Draw every input independently, then replace each derived input with a draw from its strategy expression evaluated over the other inputs."""
    import re
    from hypothesis import strategies as st

    def derived(drawn):
        scope = {"st": st, "re": re, **{k: v for k, v in drawn.items() if k not in derive}}
        return st.fixed_dictionaries({**{k: st.just(v) for k, v in drawn.items() if k not in derive},
                                      **{k: eval(expr, dict(scope)) for k, expr in derive.items()}})
    return independent.flatmap(derived)


def _finish(args, report, started):
    report["seconds"] = round(time.monotonic() - started, 2)
    with open(args.out, "w") as handle:
        json.dump(report, handle, indent=2)
    return 0 if report["passed"] else 1


def repro(args):
    spec = json.load(open(args.spec))
    base, cand = _workers(args, spec)
    try:
        comparator = Comparator(spec, base, cand)
        call_args = json.loads(args.args)
        difference = comparator.compare(call_args)
        print(json.dumps({"args": call_args, "difference": difference, "permittedHits": comparator.permitted_hits}, indent=2))
        return 1 if difference else 0
    finally:
        base.stop()
        cand.stop()


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["run", "repro", "worker"])
    parser.add_argument("--spec", required=True)
    parser.add_argument("--base")
    parser.add_argument("--candidate")
    parser.add_argument("--root")
    parser.add_argument("--out")
    parser.add_argument("--args")
    parser.add_argument("--python")
    args = parser.parse_args(argv)
    if args.command == "worker":
        _worker(args.spec, args.root)
        return 0
    return run(args) if args.command == "run" else repro(args)


if __name__ == "__main__":
    sys.exit(main())
`;
