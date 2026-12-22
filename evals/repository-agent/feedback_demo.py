"""Offline HTTPS demonstration of failure-guided multi-file repair.

The adaptive server returns hand-written actions based on observed failing
test IDs. No model, paid request or historical authorization is used.
"""
import argparse
import json
import os
from pathlib import Path
import tempfile

import demo
import model_demo
import repo_acceptance
from feedback_controller import run_guided
from model_adapter import ModelDriver, FEEDBACK_SYSTEM, MAX_INPUT, MAX_OUTPUT, MAX_REQUESTS
from repository_agent import Refused, capture, git, canonical, private_new
from gateway import Gateway, Artifacts, Policy

FAIL_ID='test_scheduler.RoutingTests.test_case_and_whitespace'


def feedback_fixture_driver():
    # Reproduce the initial live failure pattern, then use the diagnostic to
    # choose the other module rather than repeatedly replacing the scheduler.
    initial=[{'tool':'list_files'},{'tool':'read_file','path':'support_queue/scheduler.py'},
             {'tool':'read_file','path':'support_queue/policy.py'},
             {'tool':'replace_file','path':'support_queue/scheduler.py','content':demo.SCHEDULER},
             {'tool':'run_tests'}]
    observed=False
    def choose(context):
        nonlocal observed
        if initial:
            return initial.pop(0)
        tool=context['last_tool']
        if tool=='run_tests':
            result=context['last_tests']
            feedback=context['repair_feedback']
            if observed or result['passed'] or result['failed']!=1:
                raise Refused('fixture_expected_failed_test')
            failures=feedback['failures']
            if ([f['test_id'] for f in failures]!=[FAIL_ID]
                    or failures[0]['source_path']!='tests/test_scheduler.py'
                    or not any('priority_rank' in a['expression'] for a in failures[0]['assertions'])):
                raise Refused('fixture_expected_actionable_feedback')
            observed=True
            return {'tool':'read_file','path':'tests/test_scheduler.py'}
        if tool=='read_file' and context['last_result']=={'path':'tests/test_scheduler.py'} and observed:
            return {'tool':'replace_file','path':'support_queue/policy.py','content':demo.POLICY}
        if tool=='replace_file' and context['last_result']['path']=='support_queue/policy.py' and observed:
            return {'tool':'run_tests'}
        raise Refused('fixture_unexpected_action')
    return choose


def execute(output,*,checker,probe):
    with tempfile.TemporaryDirectory(prefix='fusion-repo-feedback-offline-') as tmp:
        root=Path(tmp)
        repo=demo.fixture_repo(root)
        artifacts=root/'artifacts'
        artifacts.mkdir(mode=0o700)
        (artifacts/'.offline-test').touch()
        server,thread,transport,contacts,url,key,contract=model_demo.start_stub(root,artifacts,
                      choose_action=feedback_fixture_driver(),system=FEEDBACK_SYSTEM)
        try:
            policy=Policy('Synthetic',model_demo.MODEL,url,('localhost',),MAX_REQUESTS,
                          model_demo.RESERVATION_CAP,400000,1600000,MAX_INPUT,MAX_OUTPUT,MAX_OUTPUT)
            gateway=Gateway(policy,Artifacts(artifacts,offline=True,secrets=(key,)),transport)
            def dispatch(raw,timeout):
                normalized,bounds=contract.prepare(raw)
                if normalized!=raw or bounds['output_token_upper_bound']!=MAX_OUTPUT or timeout<=0:
                    raise Refused('synthetic_request_refused')
                transport.timeout=min(15,timeout)
                return gateway.handle(normalized)
            driver=ModelDriver(model_demo.MODEL,dispatch,guided=True)
            result=run_guided(repo,list(demo.INCLUDES),list(demo.EDIT),output,
                        checker=checker,objective=demo.OBJECTIVE,choose_action=driver)
            snap=capture(repo,list(demo.INCLUDES),list(demo.EDIT))
            grade=repo_acceptance.grade(snap,(Path(output)/'candidate.patch').read_bytes(),
                        repo_acceptance.generate_cases(314159),probe=probe)
            if (git(repo,'status','--porcelain') or not result['auto_review']
                or result['changed_files']!=demo.EDIT or result['test_runs']!=2
                or [a['counts']['failed'] for a in result['actions'] if a['tool']=='run_tests']!=[1,0]
                or not result['local_tests']['passed'] or not grade['independent_acceptance']
                or grade['candidate_manifest']!=result['candidate_manifest']
                or len(contacts)!=8 or driver.requests!=len(contacts)
                or gateway.budget.calls!=len(contacts)
                or gateway.budget.reserved!=model_demo.WORST*len(contacts)
                or not all(c['reservation_before_contact'] for c in contacts)):
                raise Refused('guided_synthetic_integration_mismatch')
            observation={'classification':'SYNTHETIC_GUIDED_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE',
                         'state':result['state'],'changed_files':result['changed_files'],
                         'synthetic_requests':len(contacts),'reserved_before_contact':len(contacts),
                         'local_test_runs':result['test_runs'],'local_tests':result['local_tests'],
                         'first_failed_test':FAIL_ID,'independent_tests':grade['tests'],
                         'independent_passed':grade['passed'],'auto_review':result['auto_review'],
                         'paid_model_requests':0,'actual_provider_spend_usd':'0.00'}
            private_new(Path(output)/'guided-observation.json',canonical(observation))
            return observation
        finally:
            transport.abort()
            server.shutdown()
            server.server_close()
            thread.join()


def main():
    from sandbox import run_tests_feedback,run_probe
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output',required=True,type=Path)
    args=p.parse_args()
    os.umask(0o077)
    try:
        print(json.dumps(execute(args.output,checker=run_tests_feedback,probe=run_probe)))
    except Exception:
        p.exit(1,'GUIDED_REPOSITORY_DEMO_INCOMPLETE; preserve private output; no paid calls\n')


if __name__=='__main__':
    main()
