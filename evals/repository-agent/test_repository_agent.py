"""Synthetic fixture tests; no model inference or real credential access."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import demo
from repository_agent import (Refused,Session,capture,git,make_output,run_script,run_controller,
                              unified,MAX_ACTIONS,MAX_FILE_BYTES)


def counts(tests=4,failed=0,errors=0,skipped=0):
    return {'tests':tests,'failed':failed,'errors':errors,'skipped':skipped,
            'expected_failures':0,'unexpected_successes':0}


def trusted_fixture_check(workspace,timeout):
    """Execute ONLY the exact handwritten fixture files, not arbitrary inputs.

    This is a test-only checker, expressly NOT evidence of sandbox isolation.
    The production CLI cannot select this checker.
    """
    root=Path(workspace)
    expected=demo.ROOT/'fixtures/support_queue'
    for name in demo.INCLUDES:
        alternatives=[(expected/name).read_bytes()]
        if name=='support_queue/policy.py':
            alternatives.append(demo.POLICY.encode())
        if name=='support_queue/scheduler.py':
            alternatives.append(demo.SCHEDULER.encode())
        assert (root/name).read_bytes() in alternatives, 'Unexpected fixture source'
    assert {str(p.relative_to(root)) for p in root.rglob('*') if p.is_file()}==set(demo.INCLUDES)
    r=subprocess.run([sys.executable,'-B','-m','unittest','discover','-s','tests'],
                     cwd=root,env={'PATH':os.defpath,'PYTHONDONTWRITEBYTECODE':'1'},
                     capture_output=True,timeout=timeout)
    ran=re.search(rb'Ran (\d+) tests?',r.stderr)
    assert ran,'No local test count'
    failures=re.search(rb'failures=(\d+)',r.stderr)
    errors=re.search(rb'errors=(\d+)',r.stderr)
    assert r.returncode in (0,1)
    return counts(int(ran.group(1)),int(failures.group(1)) if failures else 0,
                  int(errors.group(1)) if errors else 0)


class RepositoryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='repo-agent-test-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.repo=demo.fixture_repo(self.root)
        self.output=self.root/'review'
        self.snapshot=capture(self.repo,list(demo.INCLUDES),list(demo.EDIT))

    def session(self,checker=lambda *_:counts()):
        return Session(self.snapshot,make_output(self.repo,self.output),checker=checker)

    def test_full_scripted_multi_file_repair_and_review(self):
        before=git(self.repo,'rev-parse','HEAD')
        result=run_script(self.repo,list(demo.INCLUDES),list(demo.EDIT),demo.ACTIONS,self.output,
                          checker=trusted_fixture_check)
        self.assertEqual(result['state'],'REVIEW_REQUIRED')
        self.assertEqual(result['changed_files'],demo.EDIT)
        self.assertEqual(result['paid_model_requests'],0)
        self.assertIsNone(result['independent_acceptance'])
        self.assertEqual([a['counts']['failed'] for a in result['actions'] if a['tool']=='run_tests'],[2,1,0])
        self.assertEqual(result['local_tests']['tests'],4)
        self.assertTrue(result['local_tests']['passed'])
        self.assertEqual(git(self.repo,'rev-parse','HEAD'),before)
        self.assertEqual(git(self.repo,'status','--porcelain'),b'')
        git(self.repo,'apply','--check',str(self.output/'candidate.patch'))
        self.assertEqual((self.output/'candidate.patch').stat().st_mode&0o777,0o600)
        self.assertEqual((self.output/'audit.json').stat().st_mode&0o777,0o600)

    def test_snapshot_ignores_dirty_working_file_and_untracked_local_file(self):
        original=self.snapshot.files['support_queue/policy.py']
        (self.repo/'support_queue/policy.py').write_text('# working copy edit')
        (self.repo/'untracked.txt').write_text('local only')
        snap=capture(self.repo,list(demo.INCLUDES),list(demo.EDIT))
        self.assertEqual(snap.files['support_queue/policy.py'],original)
        self.assertNotIn('untracked.txt',snap.files)
        with self.assertRaisesRegex(Refused,'not_regular_tracked_file'):
            capture(self.repo,[*demo.INCLUDES,'untracked.txt'],list(demo.EDIT))

    def test_rejects_symlink_credential_and_traversal_paths(self):
        (self.repo/'linked.py').symlink_to('support_queue/policy.py')
        git(self.repo,'add','linked.py')
        git(self.repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','link')
        with self.assertRaisesRegex(Refused,'not_regular_tracked_file'):
            capture(self.repo,[*demo.INCLUDES,'linked.py'],demo.EDIT)
        for path in ('../outside','.git/config','.env','auth/key.py','a.pem','/etc/passwd','a//b','a\\b'):
            with self.subTest(path=path),self.assertRaises(Refused):
                capture(self.repo,[*demo.INCLUDES,path],demo.EDIT)

    def test_test_files_never_editable(self):
        with self.assertRaisesRegex(Refused,'read_only'):
            capture(self.repo,demo.INCLUDES,['tests/test_scheduler.py'])
        s=self.session()
        with self.assertRaisesRegex(Refused,'file_not_editable'):
            s.execute({'tool':'replace_file','path':'tests/test_scheduler.py','content':'pass\n'})
        with self.assertRaisesRegex(Refused,'terminal_session'):
            s.execute({'tool':'list_files'})

    def test_bad_action_no_arbitrary_shell(self):
        s=self.session()
        with self.assertRaisesRegex(Refused,'invalid_action'):
            s.execute({'tool':'shell','command':'echo nope'})
        self.assertEqual(s.status,'INCOMPLETE')
        self.assertFalse((self.output/'candidate.patch').exists())

    def test_nonpassing_and_empty_tests_refuse_submission(self):
        for i,report in enumerate((counts(failed=1),counts(tests=0),counts(skipped=1))):
            s=Session(self.snapshot,make_output(self.repo,self.root/f'case{i}'),checker=lambda *_,r=report:r)
            s.execute({'tool':'replace_file','path':demo.EDIT[0],'content':demo.POLICY})
            s.execute({'tool':'run_tests'})
            with self.assertRaisesRegex(Refused,'passing_current_tests_required'):
                s.execute({'tool':'submit'})

    def test_any_edit_invalidates_previous_passing_tests(self):
        s=self.session()
        s.execute({'tool':'replace_file','path':demo.EDIT[0],'content':demo.POLICY})
        s.execute({'tool':'run_tests'})
        s.execute({'tool':'replace_file','path':demo.EDIT[1],'content':demo.SCHEDULER})
        with self.assertRaisesRegex(Refused,'passing_current_tests_required'):
            s.execute({'tool':'submit'})

    def test_sandbox_mutation_does_not_change_host_candidate(self):
        def checker(workspace,timeout):
            (workspace/'support_queue/policy.py').write_text('malicious mutation')
            (workspace/'tests/test_scheduler.py').write_text('mutated tests')
            (workspace/'generated.py').write_text('generated')
            return counts()
        s=self.session(checker)
        s.execute({'tool':'replace_file','path':demo.EDIT[0],'content':demo.POLICY})
        s.execute({'tool':'run_tests'})
        s.execute({'tool':'submit'})
        patch=(self.output/'candidate.patch').read_text()
        self.assertNotIn('malicious mutation',patch)
        self.assertNotIn('mutated tests',patch)
        self.assertNotIn('generated.py',patch)
        self.assertNotIn('tests/test_scheduler.py',patch)

    def test_malformed_test_report_and_output_refuse(self):
        s=self.session(lambda *_:{'tests':True})
        with self.assertRaisesRegex(Refused,'test_infrastructure_or_report_failure'):
            s.execute({'tool':'run_tests'})
        self.assertEqual(s.status,'INCOMPLETE')

    def test_action_and_file_limits(self):
        s=self.session()
        for _ in range(MAX_ACTIONS):
            s.execute({'tool':'list_files'})
        with self.assertRaisesRegex(Refused,'action_limit'):
            s.execute({'tool':'list_files'})
        s=Session(self.snapshot,make_output(self.repo,self.root/'size'),checker=lambda *_:counts())
        with self.assertRaisesRegex(Refused,'file_size'):
            s.execute({'tool':'replace_file','path':demo.EDIT[0],'content':'#'*(MAX_FILE_BYTES+1)})

    def test_review_output_cannot_be_in_source_or_overwritten(self):
        with self.assertRaisesRegex(Refused,'outside_source'):
            make_output(self.repo,self.repo/'review')
        make_output(self.repo,self.output)
        with self.assertRaises(FileExistsError):
            make_output(self.repo,self.output)

    def test_diff_preserves_missing_final_newline(self):
        patch=unified('support_queue/policy.py',self.snapshot.files['support_queue/policy.py'],b'x=1')
        p=self.root/'no-newline.patch'
        p.write_text(patch)
        git(self.repo,'apply','--check',str(p))
        self.assertIn('\\ No newline at end of file',patch)

    def test_script_early_submit_refused(self):
        with self.assertRaises(Refused):
            run_script(self.repo,demo.INCLUDES,demo.EDIT,[{'tool':'submit'},{'tool':'submit'}],
                       self.output,checker=lambda *_:counts())
        self.assertFalse((self.output/'candidate.patch').exists())
        self.assertEqual(json.loads((self.output/'audit.json').read_text())['state'],'INCOMPLETE')

    def test_driver_action_limit_stops_before_an_extra_callback(self):
        observations=[]
        def choose(context):
            observations.append(context)
            return {'tool':'list_files'}
        with self.assertRaisesRegex(Refused,'action_limit'):
            run_controller(self.repo,demo.INCLUDES,demo.EDIT,self.output,objective=demo.OBJECTIVE,
                           choose_action=choose,checker=lambda *_:counts())
        self.assertEqual(len(observations),MAX_ACTIONS)
        self.assertEqual(observations[-1]['remaining_actions'],1)
        self.assertEqual(json.loads((self.output/'audit.json').read_text())['failure_code'],'action_limit')
        self.assertFalse((self.output/'candidate.patch').exists())

    def test_driver_failure_does_not_export_an_unreviewed_patch(self):
        def choose(context):
            raise RuntimeError('synthetic internal exception')
        with self.assertRaisesRegex(Refused,'driver_failure'):
            run_controller(self.repo,demo.INCLUDES,demo.EDIT,self.output,objective=demo.OBJECTIVE,
                           choose_action=choose,checker=lambda *_:counts())
        self.assertFalse((self.output/'candidate.patch').exists())
        self.assertNotIn('synthetic internal exception',(self.output/'audit.json').read_text())

    def test_demo_actual_git_fixture_review_artifacts(self):
        result=demo.demo(self.output,checker=trusted_fixture_check)
        self.assertEqual(result['state'],'REVIEW_REQUIRED')


if __name__=='__main__':
    unittest.main()
