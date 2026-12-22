"""Offline guided-repair controls, never a provider or original run artifact."""
import json
from pathlib import Path
import tempfile
import unittest

import demo
import feedback_demo
from feedback_controller import run_guided, public_catalog, normalize_feedback
from repository_agent import capture, Refused
from test_repository_agent import trusted_fixture_check,counts
from test_repository_live import trusted_probe


def synthetic_detail_check(workspace,timeout):
    # Only trusted exact fixture variants execute on the host. Actual detailed
    # unittest IDs are validated separately by the real sandbox CLI.
    result=trusted_fixture_check(workspace,timeout)
    assert result['errors']==0
    ids=[]
    if (workspace/'support_queue/policy.py').read_bytes()!=demo.POLICY.encode():
        ids.append(feedback_demo.FAIL_ID)
    if (workspace/'support_queue/scheduler.py').read_bytes()!=demo.SCHEDULER.encode():
        ids.append('test_scheduler.RoutingTests.test_blocked_not_routed')
    assert len(ids)==result['failed']
    return {**result,'failure_ids':ids,'error_ids':[]}


def details(failed=1,ids=None):
    return {**counts(tests=4,failed=failed),
            'failure_ids':([feedback_demo.FAIL_ID] if ids is None and failed else ids or []),
            'error_ids':[]}


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='guided-repo-test-')
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.repo=demo.fixture_repo(self.root)
        self.snapshot=capture(self.repo,list(demo.INCLUDES),list(demo.EDIT))

    def test_original_test_catalog_and_literal_redaction(self):
        catalog=public_catalog(self.snapshot)
        self.assertEqual(len(catalog),4)
        info=catalog[feedback_demo.FAIL_ID]
        self.assertEqual(info['source_path'],'tests/test_scheduler.py')
        self.assertGreater(info['test_line'],0)
        expression=info['assertions'][0]['expression']
        self.assertIn('priority_rank',expression)
        self.assertIn('<literal>',expression)
        self.assertNotIn('URGENT',expression)

    def test_unknown_candidate_output_never_enters_feedback(self):
        _,report=normalize_feedback(details(ids=['UNTRUSTED_RUNTIME_VALUE']),public_catalog(self.snapshot))
        self.assertEqual(report['failures'],[])
        self.assertEqual(report['unidentified_failures'],1)
        self.assertNotIn('UNTRUSTED_RUNTIME_VALUE',json.dumps(report))
        _,report=normalize_feedback(details(failed=2,ids=[feedback_demo.FAIL_ID,'malicious.runtime.text']),
                                    public_catalog(self.snapshot))
        self.assertEqual([f['test_id'] for f in report['failures']],[feedback_demo.FAIL_ID])
        self.assertNotIn('malicious',json.dumps(report))

    def test_malformed_report_refused(self):
        for report in ({**details(),'traceback':'fake'},details(failed=0,ids=[feedback_demo.FAIL_ID]),
                       {**details(),'failed':True},{**details(),'tests':0}):
            with self.assertRaises(Refused):
                normalize_feedback(report,public_catalog(self.snapshot))

    def test_repeated_same_file_failure_warns_then_stops_without_another_action(self):
        actions=[]
        def choose(context):
            i=len(actions)
            if i%2==0:
                if i==4:
                    self.assertEqual(context['repair_feedback']['consecutive_same_file_failures'],2)
                    self.assertEqual(context['repair_feedback']['repeated_file'],'support_queue/scheduler.py')
                action={'tool':'replace_file','path':'support_queue/scheduler.py',
                        'content':demo.SCHEDULER+f'\n# synthetic attempt {i}\n'}
            else:
                action={'tool':'run_tests'}
            actions.append(action)
            return action
        out=self.root/'review'
        with self.assertRaisesRegex(Refused,'repeated_same_file_failure'):
            run_guided(self.repo,list(demo.INCLUDES),list(demo.EDIT),out,
                       objective=demo.OBJECTIVE,choose_action=choose,checker=lambda *_:details())
        self.assertEqual(len(actions),6)
        audit=json.loads((out/'audit.json').read_bytes())
        self.assertEqual(audit['failure_code'],'repeated_same_file_failure')
        self.assertEqual(audit['test_runs'],3)
        self.assertFalse((out/'candidate.patch').exists())

    def test_passing_baseline_without_change_cannot_create_review(self):
        out=self.root/'review'
        with self.assertRaisesRegex(Refused,'no_scoped_change'):
            run_guided(self.repo,list(demo.INCLUDES),list(demo.EDIT),out,
                       objective=demo.OBJECTIVE,choose_action=lambda _: {'tool':'run_tests'},
                       checker=lambda *_:details(failed=0))
        self.assertFalse((out/'candidate.patch').exists())

    def test_unchanged_candidate_retest_stops_before_second_checker(self):
        actions=iter([{'tool':'run_tests'},
                      {'tool':'replace_file','path':'support_queue/scheduler.py',
                       'content':self.snapshot.files['support_queue/scheduler.py'].decode()},
                      {'tool':'run_tests'}])
        calls=[]
        def checker(*_):
            calls.append(True)
            return details()
        out=self.root/'review'
        with self.assertRaisesRegex(Refused,'unchanged_candidate_retest'):
            run_guided(self.repo,list(demo.INCLUDES),list(demo.EDIT),out,
                       objective=demo.OBJECTIVE,choose_action=lambda _:next(actions),checker=checker)
        self.assertEqual(len(calls),1)
        audit=json.loads((out/'audit.json').read_bytes())
        self.assertEqual(audit['failure_code'],'unchanged_candidate_retest')
        self.assertEqual(audit['test_runs'],1)
        self.assertEqual(audit['actions'][-1]['origin'],'controller_guard')
        self.assertFalse((out/'candidate.patch').exists())

    def test_final_action_slot_is_reserved_for_automatic_review(self):
        from repository_agent import MAX_ACTIONS
        out=self.root/'review'
        actions=([{'tool':'list_files'}]*(MAX_ACTIONS-3)
                 +[{'tool':'replace_file','path':'support_queue/scheduler.py',
                    'content':demo.SCHEDULER},{'tool':'run_tests'}])
        remaining=[]
        def choose(context):
            remaining.append(context['remaining_actions'])
            return actions.pop(0)
        report=run_guided(self.repo,list(demo.INCLUDES),list(demo.EDIT),out,
                          objective=demo.OBJECTIVE,choose_action=choose,checker=lambda *_:details(failed=0))
        self.assertEqual(remaining[-1],1)
        self.assertEqual(len(report['actions']),MAX_ACTIONS)
        self.assertTrue(report['auto_review'])
        self.assertFalse(actions)

    def test_model_cannot_consume_reserved_review_slot(self):
        from repository_agent import MAX_ACTIONS
        out=self.root/'review'
        calls=[]
        def choose(context):
            calls.append(context['remaining_actions'])
            return {'tool':'list_files'}
        with self.assertRaisesRegex(Refused,'action_limit'):
            run_guided(self.repo,list(demo.INCLUDES),list(demo.EDIT),out,
                       objective=demo.OBJECTIVE,choose_action=choose,checker=lambda *_:details())
        self.assertEqual(len(calls),MAX_ACTIONS-1)
        self.assertEqual(calls[-1],1)
        self.assertFalse((out/'candidate.patch').exists())

    def test_tls_feedback_directs_second_file_and_no_model_submission(self):
        out=self.root/'review'
        result=feedback_demo.execute(out,checker=synthetic_detail_check,probe=trusted_probe)
        self.assertEqual(result['synthetic_requests'],8)
        self.assertEqual(result['reserved_before_contact'],8)
        self.assertTrue(result['auto_review'])
        self.assertEqual(result['first_failed_test'],feedback_demo.FAIL_ID)
        self.assertEqual(result['independent_passed'],24)
        self.assertEqual(result['paid_model_requests'],0)
        self.assertEqual(result['changed_files'],demo.EDIT)
        audit=json.loads((out/'audit.json').read_bytes())
        self.assertEqual(audit['actions'][-1]['origin'],'controller_auto_review')
        self.assertEqual(audit['actions'][-1]['tool'],'submit')
        self.assertEqual(len(audit['actions']),9)
        self.assertTrue((out/'candidate.patch').is_file())


if __name__=='__main__':
    unittest.main()
