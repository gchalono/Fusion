"""
FNXC:QualificationInfra 2026-12-23-09:44:
Regression tests for scripts/qualification/check_bindings.py.
The invariant: a qualified-artifact verifier's WORKFLOW_PATH and BRANCH equal the workflow that invokes it and the branch that workflow's head-ref guard admits, for every invoking workflow.
The defect shape is the real one from 68e78463^: the M1-B verifier kept M1-A's workflow and branch, and its own qualification run was refused before inference (run 51297885999).
Credential-free and network-free; run with: python3 -I -m unittest discover -s scripts/qualification/tests -v
"""
import importlib.util, pathlib, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("check_bindings", HERE.parent / "check_bindings.py")
cb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cb)


def workflow(name, module, branch):
    guard = f'          [[ "$HEAD_REPO" == "$REPO" && "$HEAD_REF" == {branch} ]] || exit 1\n' if branch else ""
    return (f"name: {name}\njobs:\n  preflight:\n    steps:\n      - run: |\n{guard}"
            f"          python3 -I m1-inputs/{module} verify-run run.json jobs.json artifacts.json\n")


def verifier(wf_path, branch):
    return f'SCHEMA = "fusion-m1-qualification-v1"\nWORKFLOW_PATH = "{wf_path}"\nBRANCH = "{branch}"\n'


class Tree:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)

    def write(self, rel, text):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")

    def dispatch(self, tag, wf_consts=None, branch_consts=None, guard_branch=None):
        wf = f".github/workflows/{tag}-live-run.yml"
        mod = f".github/{tag}/ledgerline/qualification.py"
        branch = f"ci/{tag}-live-run"
        self.write(wf, workflow(tag, mod, guard_branch if guard_branch is not None else branch))
        self.write(mod, verifier(wf_consts or wf, branch_consts or branch))


class CheckBindings(unittest.TestCase):
    def setUp(self):
        self.t = Tree()
        self.addCleanup(self.t.tmp.cleanup)

    def test_consistent_dispatches_pass(self):
        self.t.dispatch("m1")
        self.t.dispatch("m1b")
        self.assertEqual(cb.problems(self.t.root), [])

    def test_no_verifier_invoked_passes(self):
        self.t.write(".github/workflows/pr-checks.yml", "name: PR Checks\njobs: {}\n")
        self.assertEqual(cb.problems(self.t.root), [])

    def test_copied_verifier_with_previous_dispatch_constants_is_refused(self):
        # The 68e78463^ shape: M1-B's verifier still names M1-A's workflow and branch.
        self.t.dispatch("m1")
        self.t.dispatch("m1b", wf_consts=".github/workflows/m1-live-run.yml", branch_consts="ci/m1-live-run")
        found = cb.problems(self.t.root)
        self.assertEqual(len(found), 2, found)
        self.assertTrue(any("WORKFLOW_PATH" in p and "m1b-live-run.yml" in p for p in found))
        self.assertTrue(any("BRANCH" in p and "ci/m1b-live-run" in p for p in found))

    def test_wrong_branch_alone_is_refused(self):
        self.t.dispatch("m1b", branch_consts="ci/m1-live-run")
        self.assertEqual(len(cb.problems(self.t.root)), 1)

    def test_workflow_without_head_ref_guard_fails_closed(self):
        self.t.dispatch("m1b", guard_branch="")
        self.assertTrue(any("HEAD_REF" in p for p in cb.problems(self.t.root)))

    def test_non_literal_constant_fails_closed(self):
        self.t.dispatch("m1b")
        self.t.write(".github/m1b/ledgerline/qualification.py",
                     'import os\nWORKFLOW_PATH = os.environ["WF"]\nBRANCH = "ci/m1b-live-run"\n')
        self.assertTrue(any("not a string literal" in p for p in cb.problems(self.t.root)))

    def test_missing_verifier_file_is_refused(self):
        self.t.write(".github/workflows/m1b-live-run.yml",
                     workflow("m1b", ".github/m1b/ledgerline/qualification.py", "ci/m1b-live-run"))
        self.assertTrue(any("does not exist" in p for p in cb.problems(self.t.root)))

    def test_one_verifier_shared_by_two_workflows_is_refused(self):
        self.t.dispatch("m1b")
        self.t.write(".github/workflows/other.yml",
                     workflow("other", ".github/m1b/ledgerline/qualification.py", "ci/m1b-live-run"))
        self.assertTrue(any("several workflows" in p for p in cb.problems(self.t.root)))

    def test_verifier_is_not_executed(self):
        self.t.dispatch("m1b")
        marker = self.t.root / "executed"
        self.t.write(".github/m1b/ledgerline/qualification.py",
                     f'open({str(marker)!r}, "w").write("x")\nWORKFLOW_PATH = ".github/workflows/m1b-live-run.yml"\nBRANCH = "ci/m1b-live-run"\n')
        self.assertEqual(cb.problems(self.t.root), [])
        self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
