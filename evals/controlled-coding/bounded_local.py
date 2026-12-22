"""Shared sandboxed local checker, untrusted evidence only."""
import json
from pathlib import Path
import sys

from bounded_supervisor import LocalCheck
from execution import run_command

ROOT = Path(__file__).resolve().parent


def isolated_checker(root):
    checks = 0
    def check(solution, tests, timeout):
        nonlocal checks
        checks += 1
        workspace = root/f'local-check-{checks}'
        workspace.mkdir(mode=0o700)
        (workspace/'solution.py').write_text(solution)
        (workspace/'local_self_test.py').write_text(tests)
        report = run_command(None, workspace,
                             [sys.executable,'-I','-B','/eval/bounded_check_worker.py'],
                             mounts=[(ROOT/'bounded_check_worker.py','/eval/bounded_check_worker.py')],
                             timeout=timeout)
        if report['exit_code'] != 0 or report['timed_out'] or report['aborted'] or len(report['stdout']) > 4096:
            return LocalCheck(False,infrastructure_failure=True)
        try:
            counts = json.loads(report['stdout'])
            if (set(counts) != {'tests','skipped','failed','errors'}
                    or any(type(n) is not int or not 0 <= n <= 10000 for n in counts.values())):
                raise ValueError('local_counts')
        except (ValueError,TypeError):
            return LocalCheck(False,infrastructure_failure=True)
        # Only aggregate counts, never raw untrusted test output or hidden feedback.
        passed = not (counts['failed'] or counts['errors'] or counts['skipped'])
        feedback = f"Local unittest: {counts['failed']} failed; {counts['errors']} errors."
        return LocalCheck(passed,feedback=feedback,tests=counts['tests'],skipped=counts['skipped'])
    return check
