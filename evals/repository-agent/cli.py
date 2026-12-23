"""Run a bounded local action script against an explicitly scoped Git repository."""
import argparse
import json
from pathlib import Path

from repository_agent import Refused,run_script
from sandbox import run_tests


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo',type=Path,required=True)
    parser.add_argument('--objective',required=True,help='Task description, hashed into the review record')
    parser.add_argument('--scope',type=Path,required=True,help='Local JSON with include and edit path lists')
    parser.add_argument('--actions',type=Path,required=True,help='Local JSON action list, not model output')
    parser.add_argument('--output',type=Path,required=True,help='New private directory outside source repository')
    args=parser.parse_args()
    try:
        if args.scope.stat().st_size>16384 or args.actions.stat().st_size>524288:
            raise Refused('local_input_limit')
        scope=json.loads(args.scope.read_text())
        if type(scope) is not dict or set(scope)!={'include','edit'}:
            raise Refused('invalid_scope')
        actions=json.loads(args.actions.read_text())
        result=run_script(args.repo,scope['include'],scope['edit'],actions,args.output,checker=run_tests,objective=args.objective)
    except Refused as e:
        parser.exit(1,'REPOSITORY_WORKFLOW_REFUSED: '+e.args[0]+'; no source changes or paid calls\n')
    except (OSError,ValueError):
        parser.exit(1,'REPOSITORY_WORKFLOW_REFUSED; inspect private directory\n')
    print(json.dumps({k:result[k] for k in ('classification','state','changed_files','local_tests','test_runs','paid_model_requests')}))


if __name__=='__main__':
    main()
