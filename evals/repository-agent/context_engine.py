"""Aider-inspired, original implementation; no external dependency or source copied.

FNXC:RepositoryContext 2026-12-20-07:39:
Rank scoped source by task terms and import relationships; prioritize public
tests and editable files. Never silently truncate a file or exceed the wire
byte budget. Index only an explicit committed snapshot, not the host filesystem.
"""
import ast
from dataclasses import dataclass
from pathlib import PurePosixPath
import re

from repository_agent import Refused, canonical, digest, valid_text


def words(value):
    return set(re.findall(r"[a-z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1 \2", value).lower()))


@dataclass(frozen=True)
class Entry:
    sha: str
    symbols: tuple
    imports: tuple
    terms: frozenset


class RepositoryContext:
    def __init__(self, snapshot):
        self.scope = frozenset(snapshot.paths)
        self.editable = snapshot.editable
        self.entries = {}
        self.refresh(snapshot.files)

    def refresh(self, files):
        if set(files) != self.scope:
            raise Refused("context_scope_changed")
        updated = 0
        for path, raw in sorted(files.items()):
            sha = digest(raw)
            if path in self.entries and self.entries[path].sha == sha:
                continue
            text = valid_text(raw)
            symbols, imports = [], set()
            if path.endswith(".py"):
                try:
                    tree = ast.parse(text)
                except SyntaxError:
                    tree = None
                if tree:
                    for node in ast.walk(tree):
                        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                            symbols.append((node.name, node.lineno))
                        elif isinstance(node, ast.Import):
                            imports.update(n.name for n in node.names)
                        elif isinstance(node, ast.ImportFrom):
                            parent = str(PurePosixPath(path).parent).replace("/", ".")
                            prefix = parent.split(".") if parent != "." else []
                            if node.level:
                                prefix = prefix[:max(0, len(prefix)-node.level+1)]
                            base = ".".join(prefix + ([node.module] if node.module else [])) if node.level else (node.module or "")
                            imports.add(base)
                            imports.update(".".join(filter(None, (base, n.name))) for n in node.names)
            self.entries[path] = Entry(sha, tuple(sorted(symbols, key=lambda s:(s[1],s[0]))),
                                       tuple(sorted(imports)), frozenset(words(path+" "+text)))
            updated += 1
        return updated

    def dependencies(self):
        modules = {}
        for p in self.scope:
            if p.endswith(".py"):
                mod = p[:-3].replace("/", ".")
                modules[mod.removesuffix(".__init__")] = p
        return {p: tuple(sorted({modules[m] for m in self.entries[p].imports
                                if m in modules and modules[m] != p})) for p in sorted(self.scope)}

    def map_repository(self):
        graph = self.dependencies()
        return {p: {"symbols": self.entries[p].symbols, "imports": graph[p]} for p in sorted(self.scope)}

    def search_symbols(self, query):
        q = words(query)
        return [(p, name, line) for p, e in sorted(self.entries.items())
                for name, line in e.symbols if q and q <= words(name)]

    def rank(self, objective, focus=()):
        query = words(objective)
        graph = self.dependencies()
        scores = {}
        for p,e in self.entries.items():
            symbols = set().union(*(words(n) for n,_ in e.symbols))
            scores[p] = (4*len(query & words(p)) + 3*len(query & symbols) +
                         len(query & e.terms) + (8 if p in focus else 0))
        # Two bounded propagation steps favor dependencies and affected callers.
        for _ in range(2):
            prev = scores.copy()
            for p in scores:
                neighbours = set(graph[p]) | {q for q, deps in graph.items() if p in deps}
                scores[p] += sum(prev[q] / max(1, len(graph[q])) for q in neighbours)*0.15
        return sorted(scores, key=lambda p:(-scores[p], p))

    def required_paths(self, files):
        """FNXC:AdaptiveContext 2026-12-20-19:24:
        Never omit the known transitive import closure of editable code and
        public tests to meet a context target. Dynamic imports remain unknown.
        """
        self.refresh(files)
        graph = self.dependencies()
        required = set(self.editable) | {p for p in self.scope if p.startswith("tests/")}
        pending = list(required)
        while pending:
            for dependency in graph[pending.pop()]:
                if dependency not in required:
                    required.add(dependency)
                    pending.append(dependency)
        return frozenset(required)

    def retrieve(self, files, objective, max_bytes, focus=(), *, include_dependencies=False):
        if type(max_bytes) is not int or not 1 <= max_bytes <= 262144:
            raise Refused("context_budget")
        self.refresh(files)
        ranked = self.rank(objective, focus)
        required = sorted(self.required_paths(files) if include_dependencies else
                          self.editable | {p for p in self.scope if p.startswith("tests/")})
        # Required source and public tests are complete; unrelated source is ranked.
        bundle = {"files": {p: valid_text(files[p]) for p in required}, "map": {}}
        if len(canonical(bundle)) > max_bytes:
            raise Refused("required_context_exceeds_budget")
        graph = self.map_repository()
        for p in ranked:
            trial = {"files": dict(bundle["files"]), "map": dict(bundle["map"])}
            trial["map"][p] = graph[p]
            if len(canonical(trial)) <= max_bytes:
                bundle = trial
            if p not in bundle["files"]:
                trial = {"files": {**bundle["files"], p: valid_text(files[p])}, "map": dict(bundle["map"])}
                if len(canonical(trial)) <= max_bytes:
                    bundle = trial
        return bundle
