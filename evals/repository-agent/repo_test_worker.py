"""Trusted local test wrapper mounted read-only inside the networkless sandbox.

Candidate tests and imports are untrusted: their results are explicitly local
evidence, never independent acceptance. Never expose raw test output.
"""
import contextlib
import json
import os
import re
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
feedback=sys.stdin.buffer.read(32)==b'feedback-v1'
sys.path.insert(0,'/work')
with open(os.devnull,'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
    suite=unittest.defaultTestLoader.discover('/work/tests',pattern='test*.py')
    result=unittest.TextTestRunner(stream=quiet,verbosity=0).run(suite)
counts={'tests':result.testsRun,'failed':len(result.failures),'errors':len(result.errors),
        'skipped':len(result.skipped),'expected_failures':len(result.expectedFailures),
        'unexpected_successes':len(result.unexpectedSuccesses)}
if feedback:
    # Traceback strings, messages, captured output and exception values are
    # deliberately discarded. IDs are untrusted until matched to the host's
    # catalog of original selected tests.
    def ids(items):
        result=[]
        for test,_ in items[:32]:
            name=test.id()
            if type(name) is str and len(name)<=200 and re.fullmatch(r'[A-Za-z0-9_.]+',name):
                result.append(name)
        return result
    counts['failure_ids']=ids(result.failures)
    counts['error_ids']=ids(result.errors)
print(json.dumps(counts,separators=(',',':')))
