"""Scripted local demonstration on an original multi-file Git fixture."""
import argparse
import json
from pathlib import Path
import shutil
import tempfile

from repository_agent import git,run_controller,Refused

ROOT=Path(__file__).resolve().parent
INCLUDES=['support_queue/__init__.py','support_queue/policy.py',
          'support_queue/scheduler.py','tests/test_scheduler.py']
EDIT=['support_queue/policy.py','support_queue/scheduler.py']
OBJECTIVE='Exclude blocked tickets and normalize priority casing and whitespace without changing tie order.'
POLICY='''"""Normalize routing priorities."""

PRIORITY = {"urgent": 0, "high": 1, "normal": 2, "low": 3}


def priority_rank(priority):
    return PRIORITY.get(priority.strip().lower(), PRIORITY["normal"])
'''
SCHEDULER='''"""Produce the next eligible tickets in priority order."""
from .policy import priority_rank


def select_tickets(tickets, capacity):
    if capacity < 0:
        raise ValueError("negative capacity")
    eligible = [ticket for ticket in tickets if not ticket.get("blocked", False)]
    return sorted(eligible, key=lambda ticket: priority_rank(ticket["priority"]))[:capacity]
'''
ACTIONS=[
    {'tool':'list_files'},
    {'tool':'read_file','path':'support_queue/policy.py'},
    {'tool':'read_file','path':'support_queue/scheduler.py'},
    {'tool':'read_file','path':'tests/test_scheduler.py'},
    {'tool':'run_tests'},
    {'tool':'replace_file','path':'support_queue/policy.py','content':POLICY},
    {'tool':'run_tests'},
    {'tool':'replace_file','path':'support_queue/scheduler.py','content':SCHEDULER},
    {'tool':'run_tests'},
    {'tool':'submit'},
]


def adaptive_fixture_driver():
    """Handwritten test double reacting to actual scoped observations."""
    pending=list(ACTIONS[:4])
    tests_seen=0
    def choose(context):
        nonlocal tests_seen
        if pending:
            return pending.pop(0)
        tool=context['last_tool']
        result=context['last_result']
        if tool in ('read_file','replace_file'):
            return {'tool':'run_tests'}
        if tool=='run_tests':
            tests_seen+=1
            if result['passed']:
                return {'tool':'submit'}
            if tests_seen==1:
                return {'tool':'replace_file','path':'support_queue/policy.py','content':POLICY}
            if tests_seen==2:
                return {'tool':'replace_file','path':'support_queue/scheduler.py','content':SCHEDULER}
        raise Refused('demo_unexpected_test_outcome')
    return choose


def fixture_repo(root):
    repo=Path(root)/'repo'
    shutil.copytree(ROOT/'fixtures/support_queue',repo)
    git(repo,'init','-q','--initial-branch=wip/fixture')
    git(repo,'add','--',*INCLUDES)
    git(repo,'-c','user.name=Fusion Synthetic Fixture','-c','user.email=fusion-fixture@example.invalid',
        'commit','-qm','Synthetic support queue baseline')
    return repo


def demo(output,*,checker):
    with tempfile.TemporaryDirectory(prefix='fusion-repository-fixture-') as tmp:
        repo=fixture_repo(tmp)
        result=run_controller(repo,list(INCLUDES),list(EDIT),output,checker=checker,objective=OBJECTIVE,choose_action=adaptive_fixture_driver())
        assert not git(repo,'status','--porcelain')
        # Check the reviewable diff against the exact untouched baseline.
        git(repo,'apply','--check',str(Path(output).resolve()/'candidate.patch'))
        return result


def main():
    from sandbox import run_tests
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output',type=Path,required=True)
    args=p.parse_args()
    try:
        result=demo(args.output,checker=run_tests)
    except (Refused,OSError):
        p.exit(1,'REPOSITORY_DEMO_INCOMPLETE; preserve private output, no paid calls\n')
    print(json.dumps({k:result[k] for k in
          ('classification','state','changed_files','local_tests','test_runs','paid_model_requests')}))


if __name__=='__main__':
    main()
