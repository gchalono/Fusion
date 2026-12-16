"""Real Bubblewrap/seccomp positive and negative controls for the new grader."""
from pathlib import Path
import tempfile
import unittest

import demo
import repo_acceptance
from repository_agent import capture, git, unified
from sandbox import run_probe


class IndependentSandbox(unittest.TestCase):
    def test_known_correct_and_wrong_candidate_in_real_sandbox(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            repo=demo.fixture_repo(root)
            snapshot=capture(repo,list(demo.INCLUDES),list(demo.EDIT))
            cases=repo_acceptance.generate_cases(987)
            correct=''.join(unified(p,snapshot.files[p],code.encode()) for p,code in
                zip(demo.EDIT,(demo.POLICY,demo.SCHEDULER))).encode()
            wrong=unified(demo.EDIT[0],snapshot.files[demo.EDIT[0]],demo.POLICY.encode()).encode()
            accepted=repo_acceptance.grade(snapshot,correct,cases,probe=run_probe)
            rejected=repo_acceptance.grade(snapshot,wrong,cases,probe=run_probe)
            self.assertEqual(accepted['tests'],24)
            self.assertEqual(accepted['passed'],24)
            self.assertTrue(accepted['independent_acceptance'])
            self.assertFalse(rejected['independent_acceptance'])
            self.assertEqual(git(repo,'status','--porcelain'),b'')
