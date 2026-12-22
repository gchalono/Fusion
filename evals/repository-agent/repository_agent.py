"""Offline-first bounded repository session.

Only explicitly selected, committed text files are read. No model transport,
source checkout writes, shell commands, credential loading, or patch application.
A caller may supply a sandbox test driver; the CLI uses the real isolated driver.
Local tests are evidence, not independent model performance or certification.
"""
from dataclasses import dataclass
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

MAX_FILES = 64
MAX_FILE_BYTES = 32768
MAX_TOTAL_BYTES = 262144
MAX_READ_BYTES = 131072
MAX_ACTIONS = 24
MAX_EDITS = 8
MAX_TEST_RUNS = 4
MAX_SECONDS = 90
MAX_TEST_SECONDS = 12

class Refused(ValueError):
    """Fixed public failure code. Never include untrusted content."""


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(data):
    return json.dumps(data,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()


def safe_path(value):
    if (type(value) is not str or len(value)>240 or
        not all(re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*',part) and
                part.lower() not in {'credentials','secrets','private','tokens','auth','id_rsa','id_ed25519'}
                and not re.search(r'\.(?:pem|key|p12|pfx|env)$',part,re.I)
                and not re.search(r'(?:password|credential|api[-_]?key|provider[-_]?key|private[-_]?key)',part,re.I)
                for part in value.split('/'))):
        raise Refused('path_not_allowlisted_text')
    if Path(value).suffix.lower() not in {'.py','.md','.txt','.json','.toml','.cfg','.ini'}:
        raise Refused('path_not_allowlisted_text')
    return value


def valid_text(raw):
    if len(raw)>MAX_FILE_BYTES or b'\x00' in raw or b'\r' in raw:
        raise Refused('file_size_or_binary_refused')
    try:
        return raw.decode('utf-8')
    except UnicodeError:
        raise Refused('file_encoding_refused') from None


def git(repo,*args):
    # No hooks, global config, credential prompts, or lazy-fetch of missing blobs.
    env={'PATH':os.defpath,'HOME':'/nonexistent','GIT_CONFIG_NOSYSTEM':'1',
         'GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0',
         'GIT_NO_LAZY_FETCH':'1','GIT_OPTIONAL_LOCKS':'0',
         'GIT_ALLOW_PROTOCOL':'','GIT_NO_REPLACE_OBJECTS':'1'}
    try:
        result=subprocess.run(['git','-C',str(repo),'-c','core.hooksPath=/dev/null',*args],
                              env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                              check=True,timeout=5)
    except (OSError,subprocess.SubprocessError):
        raise Refused('git_snapshot_failed') from None
    return result.stdout


@dataclass(frozen=True)
class Snapshot:
    commit: str
    files: dict
    paths: tuple
    editable: frozenset


def capture(repo, includes, editable):
    repo=Path(repo).resolve()
    if not repo.is_dir() or Path(git(repo,'rev-parse','--show-toplevel').decode().strip()).resolve()!=repo:
        raise Refused('repository_root_required')
    if type(includes) is not list or type(editable) is not list or not 1<=len(includes)<=MAX_FILES:
        raise Refused('explicit_file_scope_required')
    includes=[safe_path(p) for p in includes]
    edits=[safe_path(p) for p in editable]
    if len(set(includes))!=len(includes) or not edits or len(set(edits))!=len(edits) or not set(edits)<=set(includes):
        raise Refused('invalid_edit_scope')
    for p in edits:
        name=p.split('/')[-1]
        if (not p.endswith('.py') or p.startswith('tests/') or name.startswith('test_')
                or name.endswith('_test.py') or name in ('conftest.py','setup.py')):
            raise Refused('tests_or_non_source_read_only')
    if not any(p.startswith('tests/') and p.split('/')[-1].startswith('test_') and p.endswith('.py') for p in includes):
        raise Refused('explicit_existing_tests_required')
    commit=git(repo,'rev-parse','--verify','HEAD^{commit}').decode().strip()
    if not re.fullmatch('[0-9a-f]{40,64}',commit):
        raise Refused('invalid_head')
    files={}
    for path in includes:
        row=git(repo,'ls-tree','-z','--full-tree',commit,'--',':(literal)'+path)
        try:
            fields,name=row.removesuffix(b'\0').split(b'\t',1)
            mode,kind,oid=fields.decode().split()
            if name.decode()!=path or mode not in ('100644','100755') or kind!='blob' or not re.fullmatch('[0-9a-f]{40,64}',oid):
                raise ValueError
        except (ValueError,UnicodeError):
            raise Refused('not_regular_tracked_file') from None
        size=int(git(repo,'cat-file','-s',oid))
        if not 0<=size<=MAX_FILE_BYTES:
            raise Refused('file_size_or_binary_refused')
        raw=git(repo,'cat-file','blob',oid)
        if len(raw)!=size:
            raise Refused('snapshot_length_mismatch')
        valid_text(raw)
        files[path]=raw
        if sum(map(len,files.values()))>MAX_TOTAL_BYTES:
            raise Refused('snapshot_total_size_exceeded')
    return Snapshot(commit,files,tuple(sorted(files)),frozenset(edits))


def materialize(files,directory):
    # Fresh destination and parent paths only, no links from the source tree.
    root=Path(directory)
    for path,raw in files.items():
        safe_path(path)
        target=root/path
        target.parent.mkdir(parents=True,exist_ok=True)
        with target.open('xb') as f:
            f.write(raw)


def unified(path,before,after):
    lines=difflib.unified_diff(before.decode().splitlines(True),after.decode().splitlines(True),
                               fromfile='a/'+path,tofile='b/'+path)
    # git requires explicit missing-final-newline markers.
    return ''.join(line if line.endswith('\n') else line+'\n\\ No newline at end of file\n' for line in lines)


def private_new(path, data):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        os.fchmod(fd,0o600)
        info=os.fstat(fd)
        if info.st_uid!=os.getuid() or info.st_mode & 0o077:
            raise Refused('private_output_permissions')
        with os.fdopen(fd,'wb',closefd=False) as f:
            f.write(data)
            f.flush()
            os.fsync(fd)
    finally:
        os.close(fd)


def make_output(repo,path):
    path=Path(path).absolute()
    if path.resolve().is_relative_to(Path(repo).resolve()):
        raise Refused('output_must_be_outside_source')
    path.mkdir(mode=0o700,exist_ok=False)
    path.chmod(0o700)
    return path


def fingerprint(files):
    return digest(canonical({p:digest(raw) for p,raw in files.items()}))


class Session:
    """Bounded structured tool surface; action failures are terminal."""
    fields={'list_files':set(),'read_file':{'path'},'replace_file':{'path','content'},
            'run_tests':set(),'submit':set()}

    def __init__(self,snapshot,output,*,checker,objective='Synthetic local repository task',clock=time.monotonic,max_seconds=MAX_SECONDS):
        if type(objective) is not str or not objective.strip() or len(objective.encode('utf-8'))>4096:
            raise Refused('objective_size_or_shape')
        self.objective=objective
        self.snapshot=snapshot
        self.base=dict(snapshot.files)
        self.files=dict(self.base)
        self.output=Path(output)
        self.checker=checker
        self.clock=clock
        if type(max_seconds) not in (int,float) or not 0<max_seconds<=300:
            raise Refused('invalid_session_deadline')
        self.deadline=clock()+max_seconds
        self.actions=[]
        self.read_bytes=0
        self.edits=0
        self.test_runs=0
        self.status='ACTIVE'
        self.failure_code=None
        self.last_test=None
        self.last_test_digest=None

    def remaining(self):
        left=self.deadline-self.clock()
        if left<=0:
            raise Refused('session_deadline')
        return left

    def _audit(self,status,event):
        self.actions.append({'sequence':len(self.actions)+1,'status':status,**event})

    def finish(self):
        changed=[p for p in self.snapshot.paths if self.base[p]!=self.files[p]]
        record={'classification':getattr(self,'classification','OFFLINE_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE'),
                'state':self.status,'base_commit':self.snapshot.commit,
                'failure_code':self.failure_code,
                'objective_sha256':digest(self.objective.encode('utf-8')),
                'actions':self.actions,'changed_files':changed,
                'source_manifest':{p:digest(self.base[p]) for p in self.snapshot.paths},
                'candidate_manifest':{p:digest(self.files[p]) for p in self.snapshot.paths},
                'local_tests':self.last_test,'test_runs':self.test_runs,
                'independent_acceptance':None,'paid_model_requests':None if getattr(self,'classification','')=='LIVE_REPOSITORY_LOCAL_REVIEW_ONLY' else 0}
        private_new(self.output/'audit.json',canonical(record))
        return record

    def execute(self,action):
        if self.status!='ACTIVE':
            raise Refused('terminal_session')
        event={}
        try:
            self.remaining()
            if len(self.actions)>=MAX_ACTIONS:
                raise Refused('action_limit')
            if type(action) is not dict or type(action.get('tool')) is not str:
                raise Refused('invalid_action')
            tool=action['tool']
            if tool not in self.fields or set(action)!={'tool',*self.fields[tool]}:
                raise Refused('invalid_action')
            event['tool']=tool
            if tool=='list_files':
                result=[{'path':p,'bytes':len(self.files[p]),'editable':p in self.snapshot.editable}
                        for p in self.snapshot.paths]
            elif tool in ('read_file','replace_file'):
                path=safe_path(action['path'])
                if path not in self.files:
                    raise Refused('file_not_in_scope')
                event['path']=path
                if tool=='read_file':
                    self.read_bytes+=len(self.files[path])
                    if self.read_bytes>MAX_READ_BYTES:
                        raise Refused('read_budget')
                    result={'path':path,'content':valid_text(self.files[path])}
                    event['bytes']=len(self.files[path])
                else:
                    if path not in self.snapshot.editable:
                        raise Refused('file_not_editable')
                    if self.edits>=MAX_EDITS or type(action['content']) is not str:
                        raise Refused('edit_budget_or_shape')
                    try:
                        raw=action['content'].encode('utf-8')
                        compile(valid_text(raw),'<candidate>','exec')
                    except (SyntaxError,UnicodeError,TypeError):
                        raise Refused('invalid_python_edit') from None
                    if sum(len(v) for p,v in self.files.items() if p!=path)+len(raw)>MAX_TOTAL_BYTES:
                        raise Refused('snapshot_total_size_exceeded')
                    self.edits+=1
                    event['before_sha256']=digest(self.files[path])
                    self.files[path]=raw
                    event['after_sha256']=digest(raw)
                    self.last_test_digest=None
                    self.last_test=None
                    result={'path':path,'updated':True}
            elif tool=='run_tests':
                if self.test_runs>=MAX_TEST_RUNS:
                    raise Refused('test_run_limit')
                self.test_runs+=1
                # The sandbox receives a disposable copy, never this in-memory
                # candidate, output directory, original checkout, or ledger.
                with tempfile.TemporaryDirectory(prefix='repo-test-',dir=self.output) as tmp:
                    materialize(self.files,tmp)
                    result=self.checker(Path(tmp),min(MAX_TEST_SECONDS,self.remaining()))
                self.remaining()
                expected={'tests','failed','errors','skipped','expected_failures','unexpected_successes'}
                if (type(result) is not dict or set(result)!=expected or
                    any(type(v) is not int or not 0<=v<=10000 for v in result.values())):
                    raise Refused('test_infrastructure_or_report_failure')
                self.last_test=result.copy()
                self.last_test['passed']=result['tests']>0 and not any(result[k] for k in expected-{'tests'})
                self.last_test_digest=fingerprint(self.files)
                result=self.last_test.copy()
                event['counts']=result
            else:
                if self.last_test_digest!=fingerprint(self.files) or not self.last_test or not self.last_test['passed']:
                    raise Refused('passing_current_tests_required')
                changed=[p for p in self.snapshot.paths if self.base[p]!=self.files[p]]
                if not changed or not set(changed)<=self.snapshot.editable:
                    raise Refused('no_scoped_change')
                patch=''.join(unified(p,self.base[p],self.files[p]) for p in changed).encode()
                if len(patch)>2*MAX_TOTAL_BYTES:
                    raise Refused('patch_size_exceeded')
                private_new(self.output/'candidate.patch',patch)
                self.status='REVIEW_REQUIRED'
                result={'changed_files':changed,'patch_sha256':digest(patch),'applied':False}
                event.update(result)
            self._audit('ok',event)
            return result
        except Refused as error:
            self.status='INCOMPLETE'
            self.failure_code=error.args[0]
            self._audit('refused',{**event,'code':error.args[0]})
            raise
        except Exception:
            self.status='INCOMPLETE'
            self.failure_code='unexpected_local_failure'
            self._audit('refused',{**event,'code':'unexpected_local_failure'})
            raise Refused('unexpected_local_failure') from None


def run_script(repo,includes,editable,actions,output,*,checker,objective='Synthetic local repository task'):
    # No live model adapter; actions are supplied by the operator locally.
    snapshot=capture(repo,includes,editable)
    out=make_output(repo,output)
    session=Session(snapshot,out,checker=checker,objective=objective)
    try:
        if type(actions) is not list or not 1<=len(actions)<=MAX_ACTIONS or not isinstance(actions[-1],dict) or actions[-1].get('tool')!='submit':
            raise Refused('bounded_script_must_end_in_submit')
        for i,action in enumerate(actions):
            if isinstance(action,dict) and action.get('tool')=='submit' and i!=len(actions)-1:
                raise Refused('early_submission_refused')
            session.execute(action)
    except Refused as error:
        if session.status=='ACTIVE':
            session.status='INCOMPLETE'
            session.failure_code=error.args[0] if error.args and error.args[0] in (
                'bounded_script_must_end_in_submit','early_submission_refused','action_limit',
                'session_deadline','demo_unexpected_test_outcome') else 'driver_refused'
        session.finish()
        raise
    return session.finish()


def run_controller(repo,includes,editable,output,*,objective,choose_action,checker,max_seconds=MAX_SECONDS,classification='OFFLINE_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE'):
    """Drive a bounded session from structured observations.

    The injected driver is trusted local code for now. A future live adapter
    must enforce a separately authorized request budget and interruptible
    deadlines; this prototype does not call providers or mint authority.
    """
    snapshot=capture(repo,includes,editable)
    out=make_output(repo,output)
    session=Session(snapshot,out,checker=checker,objective=objective,max_seconds=max_seconds)
    session.classification=classification
    prior=None
    observation=None
    try:
        while session.status=='ACTIVE':
            if len(session.actions)>=MAX_ACTIONS:
                raise Refused('action_limit')
            remaining=session.remaining()
            # No environment variables, host paths, test output, credentials,
            # or hidden tests. Only explicitly selected file contents returned
            # by read_file, scoped metadata, and aggregate local test counts.
            context={'objective':objective,'last_tool':prior,'last_result':observation,
                     'remaining_actions':MAX_ACTIONS-len(session.actions),
                     'remaining_seconds':remaining}
            action=choose_action(context)
            session.remaining()
            observation=session.execute(action)
            prior=action['tool']
    except Refused as error:
        if session.status=='ACTIVE':
            session.status='INCOMPLETE'
            session.failure_code=error.args[0] if error.args and error.args[0] in (
                'bounded_script_must_end_in_submit','early_submission_refused','action_limit',
                'session_deadline','demo_unexpected_test_outcome') else 'driver_refused'
        session.finish()
        raise
    except Exception:
        session.status='INCOMPLETE'
        session.failure_code='driver_failure'
        session.finish()
        raise Refused('driver_failure') from None
    return session.finish()
