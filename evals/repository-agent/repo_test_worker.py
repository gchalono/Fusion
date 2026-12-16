"""Trusted local test wrapper mounted read-only inside the networkless sandbox.

Candidate tests and imports are untrusted: their results are explicitly local
evidence, never independent acceptance. Never expose raw test output.
"""
import contextlib
import json
import os
import resource
import sys
import unittest

# Bound the process even if a candidate writes excessively or consumes memory.
def lower_limit(kind,cap):
    soft,hard=resource.getrlimit(kind)
    limit=min(v for v in (soft,hard,cap) if v!=resource.RLIM_INFINITY)
    resource.setrlimit(kind,(limit,limit))

lower_limit(resource.RLIMIT_AS,384*1024*1024)
lower_limit(resource.RLIMIT_FSIZE,1024*1024)
lower_limit(resource.RLIMIT_CPU,10)
lower_limit(resource.RLIMIT_NPROC,64)
sys.path.insert(0,'/work')
with open(os.devnull,'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
    suite=unittest.defaultTestLoader.discover('/work/tests',pattern='test*.py')
    result=unittest.TextTestRunner(stream=quiet,verbosity=0).run(suite)
counts={'tests':result.testsRun,'failed':len(result.failures),'errors':len(result.errors),
        'skipped':len(result.skipped),'expected_failures':len(result.expectedFailures),
        'unexpected_successes':len(result.unexpectedSuccesses)}
print(json.dumps(counts,separators=(',',':')))
