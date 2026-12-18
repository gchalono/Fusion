"""Fail-closed local testing via the existing Bubblewrap/seccomp boundary."""
import json
import os
from pathlib import Path
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time

from repository_agent import Refused

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT.parent/'controlled-coding'))
from isolation import namespace_command
from security_filter import export_filter

MAX_OUTPUT=8192


def run_tests(workspace,timeout):
    return _run_worker(workspace,timeout,'repo_test_worker.py',b'')


def run_tests_feedback(workspace,timeout):
    return _run_worker(workspace,timeout,'repo_test_worker.py',b'feedback-v1')


def run_probe(workspace,timeout,payload):
    if type(payload) is not bytes or len(payload)>65536:
        raise Refused('probe_input_limit')
    return _run_worker(workspace,timeout,'acceptance_probe.py',payload)


# FNXC:RepositoryBenchmark 2026-12-18-22:21:
# The benchmark probe shares the existing networkless, read-only workspace.
# Only generated input vectors are supplied; host oracle code stays outside.
def run_benchmark_probe(workspace,timeout,payload):
    if type(payload) is not bytes or len(payload)>65536:
        raise Refused('probe_input_limit')
    return _run_worker(workspace,timeout,'benchmark_probe.py',payload)


def _run_worker(workspace,timeout,worker,payload):
    if not shutil.which('bwrap'):
        raise Refused('sandbox_unavailable')
    with tempfile.TemporaryFile() as seccomp, tempfile.TemporaryFile() as input_file:
        input_file.write(payload)
        input_file.seek(0)
        export_filter(seccomp)
        python=str(Path(sys.executable).resolve())
        command=namespace_command(None,workspace,[],seccomp_fd=seccomp.fileno(),
                    command_override=[python,'-I','-B','/eval/'+worker],
                    readonly_mounts=[(ROOT/worker,'/eval/'+worker)])
        # Replace only the trusted workspace bind, keeping all namespace and
        # seccomp settings intact. Candidate code may use sandbox-local /tmp,
        # but cannot modify even its disposable repository snapshot.
        mounts=[i for i in range(len(command)-2)
                if command[i:i+3]==['--bind',str(workspace),'/work']]
        if len(mounts)!=1:
            raise Refused('sandbox_workspace_mount_refused')
        command[mounts[0]]='--ro-bind'
        proc=subprocess.Popen(command,env={'PATH':os.defpath,'HOME':'/tmp'},
                              stdin=input_file,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                              close_fds=True,pass_fds=(seccomp.fileno(),),start_new_session=True)
        out=bytearray()
        total=0
        deadline=time.monotonic()+timeout
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout,selectors.EVENT_READ,'out')
                selector.register(proc.stderr,selectors.EVENT_READ,'err')
                while selector.get_map():
                    remaining=deadline-time.monotonic()
                    if remaining<=0:
                        raise Refused('sandbox_test_timeout')
                    for key,_ in selector.select(min(remaining,.1)):
                        chunk=os.read(key.fileobj.fileno(),4096)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        total+=len(chunk)
                        if total>MAX_OUTPUT:
                            raise Refused('sandbox_output_limit')
                        if key.data=='out':
                            out.extend(chunk)
                remaining=deadline-time.monotonic()
                if remaining<=0:
                    raise Refused('sandbox_test_timeout')
                try:
                    code=proc.wait(timeout=remaining)
                except subprocess.TimeoutExpired:
                    raise Refused('sandbox_test_timeout') from None
            if code!=0:
                raise Refused('sandbox_test_process_failed')
            try:
                return json.loads(out)
            except (ValueError,UnicodeError):
                raise Refused('sandbox_test_report_invalid') from None
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid,signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait(timeout=5)
            proc.stdout.close()
            proc.stderr.close()
