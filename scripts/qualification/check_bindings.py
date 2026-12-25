"""
FNXC:QualificationInfra 2026-12-23-09:44:
Shared guard for qualified-artifact reuse verifiers (the M1-A/M1-B `ledgerline/qualification.py` copies).
A verifier accepts a prior run as the qualification source only if that run came from its own workflow file and its dedicated dispatch branch (module constants WORKFLOW_PATH and BRANCH).
Each dispatch carries a copied verifier, so a copy can keep the previous dispatch's constants: M1-B shipped with M1-A's values and refused its own qualification run before inference (run 51297885999, fixed in 68e78463).
This guard binds the constants to the workflow that invokes the verifier: WORKFLOW_PATH must equal that workflow's own path, and BRANCH must equal the branch the workflow's head-ref guard admits.
Constants are read with ast (the verifier is never imported or executed). Any ambiguity fails closed: no head-ref guard, several guarded branches, a non-literal constant, or one verifier invoked from several workflows.

Usage: python3 -I scripts/qualification/check_bindings.py [REPO_ROOT]    exit 0 = consistent (or no verifier invoked), 1 = problems printed
Owners adopt it from their own test suites with problems(repo_root) == [].
"""
import ast, pathlib, re, sys

# A workflow line that runs a verifier, e.g. `python3 -I m1-inputs/.github/m1b/ledgerline/qualification.py verify-run ...`.
INVOKE = re.compile(r"(?:^|[\s/])((?:\.github|scripts)/[\w./-]*?/qualification\.py)\b")
# The dedicated-branch guard, e.g. `[[ ... && "$HEAD_REF" == ci/m1b-live-run ]]`.
HEAD_REF_GUARD = re.compile(r'"\$HEAD_REF"\s*==\s*"?([\w./-]+)"?')


def module_constants(path: pathlib.Path) -> dict:
    """Top-level string constants of a verifier module, read without executing it."""
    found = {}
    for node in ast.parse(path.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name in ("WORKFLOW_PATH", "BRANCH"):
                found[name] = node.value.value if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str) else None
    return found


def problems(root) -> list:
    root = pathlib.Path(root)
    out, invokers = [], {}
    for wf in sorted((root / ".github" / "workflows").glob("*.y*ml")):
        text = wf.read_text(encoding="utf-8")
        modules = {m.group(1) for m in INVOKE.finditer(text)}
        if not modules:
            continue
        rel_wf = wf.relative_to(root).as_posix()
        branches = sorted(set(HEAD_REF_GUARD.findall(text)))
        for mod in sorted(modules):
            invokers.setdefault(mod, []).append(rel_wf)
            target = root / mod
            if not target.is_file():
                out.append(f"{rel_wf}: invokes {mod}, which does not exist")
                continue
            consts = module_constants(target)
            if consts.get("WORKFLOW_PATH") is None:
                out.append(f"{mod}: WORKFLOW_PATH is missing or not a string literal")
            elif consts["WORKFLOW_PATH"] != rel_wf:
                out.append(f"{mod}: WORKFLOW_PATH {consts['WORKFLOW_PATH']!r} but it is invoked from {rel_wf!r}")
            if len(branches) != 1:
                out.append(f"{rel_wf}: expected exactly one \"$HEAD_REF\" == <branch> guard, found {branches or 'none'}")
            elif consts.get("BRANCH") is None:
                out.append(f"{mod}: BRANCH is missing or not a string literal")
            elif consts["BRANCH"] != branches[0]:
                out.append(f"{mod}: BRANCH {consts['BRANCH']!r} but {rel_wf} admits only {branches[0]!r}")
    for mod, wfs in sorted(invokers.items()):
        if len(wfs) > 1:
            out.append(f"{mod}: invoked from several workflows {wfs}; a verifier binds exactly one workflow")
    return out


if __name__ == "__main__":
    found = problems(sys.argv[1] if len(sys.argv) > 1 else ".")
    for p in found:
        print(f"::error::{p}")
    sys.exit(1 if found else 0)
