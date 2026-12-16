"""Untrusted local-test evidence, confined to the existing no-network sandbox.

The child may lie or fail. Only the separate independent grader can accept a
candidate. No private test or credential is mounted into this workspace.
"""
import json
import os
import resource
import subprocess
import sys
import tempfile
import unittest


def child():
    # Bound any regular-file output from the untrusted test process.
    resource.setrlimit(resource.RLIMIT_FSIZE, (65536, 65536))
    sys.path.insert(0, '/work')
    suite = unittest.defaultTestLoader.discover('/work', pattern='local_self_test.py')
    with open(os.devnull, 'w') as sink:
        outcome = unittest.TextTestRunner(stream=sink, verbosity=0).run(suite)
    print(json.dumps({'tests': outcome.testsRun, 'skipped': len(outcome.skipped),
                      'failed': len(outcome.failures), 'errors': len(outcome.errors)}))


def parent():
    # The child receives no protected paths or environment secrets. Its stdout
    # is captured in a size-limited regular file, never an unbounded host pipe.
    with tempfile.TemporaryFile() as output:
        result = subprocess.run([sys.executable, '-I', '-B', __file__, '--child'],
                                stdin=subprocess.DEVNULL, stdout=output,
                                stderr=subprocess.DEVNULL, timeout=4, close_fds=True)
        if result.returncode:
            raise ValueError('local_check_child_failed')
        output.seek(0)
        raw = output.read(4097)
    if len(raw) > 4096:
        raise ValueError('local_check_output_too_large')
    counts = json.loads(raw)
    if (set(counts) != {'tests','skipped','failed','errors'}
            or any(type(n) is not int or n < 0 for n in counts.values())
            or counts['skipped'] + counts['failed'] + counts['errors'] > counts['tests']):
        raise ValueError('local_check_counts')
    print(json.dumps(counts))


if __name__ == '__main__':
    if sys.argv[1:] == ['--child']:
        child()
    elif not sys.argv[1:]:
        parent()
    else:
        raise SystemExit('local_check_invalid_mode')
