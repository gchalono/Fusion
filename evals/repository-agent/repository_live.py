"""Human-operated, distinct, one-use repository experiment.

No old experiment ledger or approvals are modified. The prepare and preflight
commands never contact a provider. The operator must sign and separately launch
one exact repository fixture; partial runs consume the authority permanently.
"""
import argparse
import base64
import ctypes
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import tempfile
import time

import demo
import repo_acceptance
from model_adapter import ModelDriver, MAX_INPUT, MAX_OUTPUT, MAX_REQUESTS, parse_action, unique_json, TOOLS, SYSTEM
from repository_agent import Refused, capture, canonical, digest, git, private_new, run_controller, materialize
from sandbox import run_tests, run_probe

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT.parent/'controlled-coding'))
from live_authorization import signed_document, private_file
sys.path.insert(0,str(ROOT.parent/'planning-collector'))
from gateway import Gateway, Artifacts, Policy, HTTPSForwarder, Blocked

MODEL='gpt-4.1-mini-2025-04-14'
URL='https://api.openai.com/v1/chat/completions'
RUN_ID='repository-support-queue-one-run-v1'
CAP=250000
# Reserve 2x published standard pricing and additional framing headroom.
INPUT_BOUND=MAX_INPUT+512
INPUT_RATE=800000
OUTPUT_RATE=3200000
WORST=(INPUT_BOUND*INPUT_RATE+MAX_OUTPUT*OUTPUT_RATE+999999)//1000000
SECONDS=300
REQUEST_SECONDS=30
VALIDITY=86400
SIGN_CONSENT='AUTHORIZE ONE REPOSITORY RUN WITH INTERNAL CAP USD 0.25'
LAUNCH_CONSENT='LAUNCH ONE REPOSITORY RUN'
DEPRECATION_CUTOFF=1799884800  # 2027-01-14 UTC, fail closed before announced shutdown.
PRICING='https://developers.openai.com/api/docs/models/gpt-4.1-mini'
DEPRECATIONS='https://developers.openai.com/api/docs/deprecations'


def record(path,value):
    private_new(path,canonical(value))
    fd=os.open(path.parent,os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)


class PrivateRepositoryArtifacts(Artifacts):
    """Write-once gateway evidence with explicit 0600 permissions.

    The historical gateway's generic writer relies on the process umask.
    A filesystem default ACL can override that assumption. The repository
    worker verifies ownership and mode on reservations, so use the existing
    exclusive private writer before any bytes are persisted. Do not change
    the historical gateway or its signed implementation bindings.
    """
    def __init__(self, root, *, secrets=()):
        super().__init__(private_dir(root), offline=False, secrets=secrets)

    def write(self, name, data):
        if not name or Path(name).name!=name or name.startswith('.'):
            raise Blocked('invalid_artifact_name')
        if any(secret in data for secret in self.secrets):
            raise Blocked('sensitive_raw_artifact')
        private_new(self.root/name,data)
        fd=os.open(self.root,os.O_DIRECTORY)
        try: os.fsync(fd)
        finally: os.close(fd)
        return {'file':name,'sha256':digest(data),'bytes':len(data)}


def private_dir(path):
    path=Path(path).absolute()
    if path.is_symlink() or not path.is_dir() or path.resolve()!=path:
        raise Refused('private_directory_required')
    st=path.stat()
    if st.st_uid!=os.getuid() or st.st_mode&0o077:
        raise Refused('private_directory_permissions')
    return path


def read_private(path):
    return unique_json(private_file(path).read_bytes())


def implementation():
    paths=[*sorted(ROOT.glob('*.py')),
           *(ROOT.parent/'controlled-coding'/p for p in ('live_authorization.py','contract.py','isolation.py','security_filter.py')),
           ROOT.parent/'planning-collector/gateway.py']
    hashes={str(p.relative_to(ROOT.parent)):digest(p.read_bytes()) for p in paths}
    return {'commit':git(ROOT.parent.parent,'rev-parse','HEAD').decode().strip(),
            'files_sha256':hashes}


def file_manifest(snapshot):
    return {p:digest(snapshot.files[p]) for p in snapshot.paths}


def policy():
    return Policy('OpenAI',MODEL,URL,('api.openai.com',),MAX_REQUESTS,CAP,
                  INPUT_RATE,OUTPUT_RATE,INPUT_BOUND,MAX_OUTPUT,MAX_OUTPUT)


def binding(root,credential,model_reference,pricing_reference):
    snapshot=capture(root/'repo',list(demo.INCLUDES),list(demo.EDIT))
    # Only this original synthetic fixture is permitted, not arbitrary private source.
    for p,raw in snapshot.files.items():
        if raw!=(ROOT/'fixtures/support_queue'/p).read_bytes():
            raise Refused('fixture_snapshot_mismatch')
    if git(root/'repo','status','--porcelain'):
        raise Refused('fixture_repository_dirty')
    cases=read_private(root/'cases.json')
    if not isinstance(cases,list) or len(cases)!=24:
        raise Refused('private_case_manifest')
    return {'schema':'fusion-live-v1','kind':'repository-single-run-v1','test_double':False,
            'run_id':RUN_ID,'authority_path':str(root),'credential_file':str(credential),
            'operator_public_sha256':digest(private_file(root/'operator.pub').read_bytes()),
            'implementation':implementation(),'base_commit':snapshot.commit,
            'source_manifest':file_manifest(snapshot),'editable':sorted(demo.EDIT),
            'objective_sha256':digest(demo.OBJECTIVE.encode()),'case_manifest_sha256':digest(canonical(cases)),
            'model':MODEL,'destination':URL,'max_requests':MAX_REQUESTS,
            'max_input_tokens_reserved':INPUT_BOUND,'max_output_tokens':MAX_OUTPUT,
            'max_run_seconds':SECONDS,'max_request_seconds':REQUEST_SECONDS,
            'reserved_per_call_micro_usd':WORST,'internal_cap_micro_usd':CAP,
            'input_reservation_rate_micro_per_million':INPUT_RATE,
            'output_reservation_rate_micro_per_million':OUTPUT_RATE,
            'model_verification_reference':model_reference,'price_verification_reference':pricing_reference,
            'provider_hard_cap_confirmed':False,'no_retry':True,'only_review_patch':True}


def reference_ok(value):
    return type(value) is str and 1<=len(value)<=500 and bool(value.strip())


def verify(root,*,claimed=False):
    root=private_dir(root)
    document=signed_document(root/'authorization.json',root/'operator.pub')
    if (not reference_ok(document.get('model_verification_reference'))
        or not reference_ok(document.get('price_verification_reference'))
        or document['expires_at']-document['issued_at']>VALIDITY
        or document['expires_at']>DEPRECATION_CUTOFF
        or WORST*MAX_REQUESTS>CAP):
        raise Refused('authorization_limit_or_reference')
    credential=private_file(document['credential_file'])
    expected=binding(root,credential,document['model_verification_reference'],document['price_verification_reference'])
    expected.update({k:document[k] for k in ('issued_at','expires_at','nonce')})
    if expected!=document:
        raise Refused('signed_binding_mismatch')
    receipt=root/'claim.json'
    if claimed:
        claim=read_private(receipt)
        if (set(claim)!={'run_id','authorization_sha256','started_at','deadline'}
                or claim['run_id']!=RUN_ID or claim['authorization_sha256']!=digest(canonical(document))
                or type(claim['started_at']) not in (int,float) or type(claim['deadline']) not in (int,float)
                or not document['issued_at']<=claim['started_at']<=time.time()<claim['deadline']<=document['expires_at']
                or claim['deadline']-claim['started_at']!=SECONDS):
            raise Refused('authorization_claim_mismatch_or_deadline')
        private_dir(root/'run')
    elif receipt.exists() or receipt.is_symlink() or (root/'run').exists() or (root/'run').is_symlink():
        raise Refused('one_use_authority_consumed')
    elif document['expires_at']<time.time()+SECONDS+30:
        raise Refused('authorization_expires_before_run')
    return document


def prepare(root,signer,credential,model_reference,price_reference):
    if not reference_ok(model_reference) or not reference_ok(price_reference):
        raise Refused('verification_references_required')
    root=Path(root).absolute()
    if root.resolve()!=root or root.is_relative_to(ROOT.parent.parent):
        raise Refused('separate_private_authority_required')
    signer=private_dir(signer)
    credential=private_file(Path(credential).absolute())
    private_file(signer/'operator-private.pem')
    public=private_file(signer/'operator.pub')
    if not time.time()+VALIDITY<DEPRECATION_CUTOFF:
        raise Refused('model_retirement_near_or_elapsed')
    if git(ROOT.parent.parent,'status','--porcelain'):
        raise Refused('clean_implementation_required')
    # O_EXCL directory: the single designated authority is never overwritten.
    root.mkdir(mode=0o700,exist_ok=False)
    private_new(root/'operator.pub',public.read_bytes())
    demo.fixture_repo(root)
    record(root/'cases.json',repo_acceptance.generate_cases(secrets.randbits(128)))
    issued=time.time()
    document=binding(root,credential,model_reference,price_reference)
    document.update(issued_at=issued,expires_at=issued+VALIDITY,nonce=secrets.token_hex(24))
    with tempfile.TemporaryDirectory(prefix='fusion-repo-sign-') as tmp:
        message=Path(tmp)/'message'
        private_new(message,canonical(document))
        sig=subprocess.run(['openssl','pkeyutl','-sign','-rawin','-inkey',
             str(signer/'operator-private.pem'),'-in',str(message)],capture_output=True,timeout=5)
        if sig.returncode or len(sig.stdout)!=64:
            raise Refused('operator_signature_failed')
    record(root/'authorization.json',{'payload':document,'signature':sig.stdout.hex()})
    verify(root)
    return document


def claim(root,document):
    if verify(root)!=document:
        raise Refused('preflight_changed')
    # Claim BEFORE any worker, artifacts, or provider contact. No resume/re-sign.
    started=time.time()
    record(root/'claim.json',{'run_id':RUN_ID,'authorization_sha256':digest(canonical(document)),
                              'started_at':started,'deadline':started+SECONDS})
    (root/'run').mkdir(mode=0o700,exist_ok=False)
    return root/'run'


def authorize_contact(root,attempt,raw):
    """Worker gate: require the exact durable reservation and consume contact once."""
    doc=verify(root,claimed=True)
    out=root/'run'
    if type(attempt) is not int or not 1<=attempt<=MAX_REQUESTS:
        raise Refused('request_cap')
    if attempt*WORST>CAP or len(raw)>MAX_INPUT:
        raise Refused('request_budget')
    request=unique_json(raw)
    if (canonical(request)!=raw or set(request)!={'model','messages','tools','tool_choice',
            'parallel_tool_calls','stream','store','max_tokens'}
        or request['model']!=MODEL or request['max_tokens']!=MAX_OUTPUT
        or request['stream'] is not False or request['store'] is not False
        or request['parallel_tool_calls'] is not False or request['tool_choice']!='required'
        or request['tools']!=TOOLS or len(request['messages'])!=2
        or request['messages'][0]!={'role':'system','content':SYSTEM}
        or set(request['messages'][1])!={'role','content'}
        or request['messages'][1]['role']!='user'):
        raise Refused('unexpected_request_shape')
    # The model observes only the signed fixture and its own edits, never case data.
    state=unique_json(request['messages'][1]['content'])
    if state['objective']!=demo.OBJECTIVE or state['remaining_requests']!=MAX_REQUESTS-attempt+1:
        raise Refused('request_scope')
    if len(list(out.glob('reservation-*.json')))!=attempt:
        raise Refused('reservation_sequence')
    for n in range(1,attempt+1):
        res=read_private(out/f'reservation-{n:04}.json')
        if res['attempt']!=n or res['reserved_micro_usd']!=WORST:
            raise Refused('reservation_mismatch')
        if n<attempt and not (out/f'settled-{n:04}.json').is_file():
            raise Refused('prior_attempt_unsettled')
    if res['request_sha256']!=digest(raw):
        raise Refused('reservation_request_mismatch')
    fwd=read_private(out/f'forward-{attempt:04}.json')
    if fwd!={'attempt':attempt,'request_sha256':digest(raw)}:
        raise Refused('forward_receipt_mismatch')
    if (out/f'settled-{attempt:04}.json').exists() or (out/f'uncertain-{attempt:04}.json').exists():
        raise Refused('attempt_terminal')
    record(out/f'contact-{attempt:04}.json',fwd)
    return doc


def worker():
    """No caller-controlled URL or test override; scrubbed subprocess."""
    try:
        msg=unique_json(sys.stdin.buffer.read(100000))
        if ctypes.CDLL(None).prctl(1,signal.SIGKILL)!=0 or os.getppid()!=msg['parent_pid']:
            raise Refused('worker_parent_gone')
        root=Path(msg['root'])
        raw=base64.b64decode(msg['raw'],validate=True)
        doc=authorize_contact(root,msg['attempt'],raw)
        key=private_file(doc['credential_file']).read_text().strip()
        if not key or len(key)>4096 or key.encode() in raw:
            raise Refused('credential_refused')
        # Existing HTTPSForwarder fixes the endpoint and refuses redirects.
        status,kind,body=HTTPSForwarder(policy(),'Bearer '+key)(URL,raw)
        if key.encode() in body:
            raise Refused('credential_reflected')
        print(json.dumps({'status': status,'kind':kind,'body':base64.b64encode(body).decode()}))
    except BaseException:
        print('{"error":"repository_provider_worker_refused"}')


class LiveTransport:
    def __init__(self,root):
        self.root=root
        self.out=root/'run'
        self.attempt=0
        self.timeout=REQUEST_SECONDS
        self.terminal=False

    def __call__(self,url,raw):
        if url!=URL or self.terminal:
            raise Refused('live_transport_terminal')
        self.attempt+=1
        n=self.attempt
        record(self.out/f'forward-{n:04}.json',{'attempt':n,'request_sha256':digest(raw)})
        stage='worker_response'
        try:
            msg=canonical({'root':str(self.root),'attempt':n,'raw':base64.b64encode(raw).decode(),
                           'parent_pid':os.getpid()})
            # Never inherit API keys, arbitrary Python paths, or shell startup hooks.
            env={'PATH':os.defpath,'PYTHONDONTWRITEBYTECODE':'1'}
            for name in ('HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy',
                         'SSL_CERT_FILE','SSL_CERT_DIR'):
                if name in os.environ:env[name]=os.environ[name]
            process=subprocess.Popen([sys.executable,'-B',str(Path(__file__).resolve()),'--worker'],
                env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                start_new_session=True,close_fds=True)
            try:
                result,_=process.communicate(msg,timeout=self.timeout)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate()
                raise Refused('provider_worker_deadline') from None
            if process.returncode:
                raise Refused('provider_worker_failed')
            data=unique_json(result)
            status,kind,body=data['status'],data['kind'],base64.b64decode(data['body'],validate=True)
            stage='provider_http_or_format'
            if status!=200 or kind.split(';',1)[0].strip().lower()!='application/json':
                raise Refused('provider_http_or_format')
            stage='model_action_validation'
            parse_action(body,MODEL,len(raw))
            usage=unique_json(body)['usage']
            # Settlement is provider-reported usage, never a refund or measured bill.
            record(self.out/f'settled-{n:04}.json',{'attempt':n,'prompt_tokens':usage['prompt_tokens'],
                         'completion_tokens':usage['completion_tokens'],'response_sha256':digest(body)})
            return status,kind,body
        except BaseException:
            self.terminal=True
            if not (self.out/f'settled-{n:04}.json').exists():
                record(self.out/f'uncertain-{n:04}.json',{'attempt':n,'code':'terminal_unreconciled','stage':stage})
            raise OSError('repository_transport_refused') from None


def execute(root,document):
    out=claim(root,document)
    deadline=time.monotonic()+min(SECONDS,read_private(root/'claim.json')['deadline']-time.time())
    stage='gateway_setup'
    transport=LiveTransport(root)
    try:
        gateway=Gateway(policy(),PrivateRepositoryArtifacts(out),transport)
        def dispatch(raw,timeout):
            if transport.terminal or deadline<=time.monotonic():
                raise Refused('live_deadline_or_terminal')
            transport.timeout=min(REQUEST_SECONDS,timeout,deadline-time.monotonic())
            return gateway.handle(raw)
        driver=ModelDriver(MODEL,dispatch,request_seconds=REQUEST_SECONDS)
        stage='repository_controller'
        report=run_controller(root/'repo',list(demo.INCLUDES),list(demo.EDIT),out/'review',
             objective=demo.OBJECTIVE,choose_action=driver,checker=run_tests,
             max_seconds=min(SECONDS,deadline-time.monotonic()),classification='LIVE_REPOSITORY_LOCAL_REVIEW_ONLY')
        stage='independent_acceptance'
        snapshot=capture(root/'repo',list(demo.INCLUDES),list(demo.EDIT))
        if file_manifest(snapshot)!=document['source_manifest'] or snapshot.commit!=document['base_commit']:
            raise Refused('baseline_changed')
        cases=read_private(root/'cases.json')
        if digest(canonical(cases))!=document['case_manifest_sha256']:
            raise Refused('case_manifest_changed')
        remaining=deadline-time.monotonic()
        if remaining<=0:
            raise Refused('run_deadline')
        grade=repo_acceptance.grade(snapshot,(out/'review/candidate.patch').read_bytes(),cases,
             probe=run_probe,timeout=min(25,remaining))
        if grade['candidate_manifest']!=report['candidate_manifest']:
            raise Refused('candidate_manifest_mismatch')
        result={'classification':'LIVE_AI_REPOSITORY_FIXTURE_NOT_EXTERNAL_BENCHMARK',
                'state':'REVIEW_REQUIRED' if grade['independent_acceptance'] else 'INDEPENDENT_REJECTION',
                'changed_files':report['changed_files'],'local_tests':report['local_tests'],
                'independent_tests':grade['tests'],'independent_passed':grade['passed'],
                'independent_acceptance':grade['independent_acceptance'],
                'reserved_requests':gateway.budget.calls,'reserved_micro_usd':gateway.budget.reserved,
                'measured_provider_spend_usd':None,'patch_applied_to_source':False}
        record(out/'outcome.json',result)
        return result
    except BaseException:
        record(out/'incomplete.json',{'classification':'LIVE_REPOSITORY_INCOMPLETE',
             'stage':stage,'automatic_retry':False,'reserved_attempts':len(list(out.glob('reservation-*.json')))})
        raise Refused('live_repository_incomplete') from None


def local_preflight(root,document):
    snapshot=capture(root/'repo',list(demo.INCLUDES),list(demo.EDIT))
    with tempfile.TemporaryDirectory(prefix='fusion-repo-preflight-') as tmp:
        workspace=Path(tmp)/'workspace'
        workspace.mkdir()
        materialize(snapshot.files,workspace)
        local=run_tests(workspace,12)
        cases=read_private(root/'cases.json')
        if digest(canonical(cases))!=document['case_manifest_sha256']:
            raise Refused('case_manifest_changed')
        independent=repo_acceptance.compare(cases,run_probe(workspace,20,canonical(cases)))
        if local['tests']!=4 or local['failed']!=2 or independent['independent_acceptance']:
            raise Refused('baseline_control_failed')


def summary(doc):
    return {'classification':'REPOSITORY_PREFLIGHT_VERIFIED_NO_EXECUTION','run_id':RUN_ID,
            'model':doc['model'],'base_commit':doc['base_commit'],'max_requests':MAX_REQUESTS,
            'max_seconds':SECONDS,'per_request_reserved_micro_usd':WORST,
            'maximum_reserved_micro_usd':MAX_REQUESTS*WORST,'internal_cap_usd':'0.25',
            'provider_hard_cap_confirmed':False,'single_use':True,'actual_paid_requests':0}


def main():
    if sys.argv[1:]==['--worker']:
        worker()
        return
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=('prepare','preflight','launch'))
    p.add_argument('--authority-dir',type=Path,default=Path.home()/'fusion-repository-live-authority-v1')
    p.add_argument('--signer-dir',type=Path,default=Path.home()/'fusion-first-live-authority')
    p.add_argument('--credential-file',type=Path,default=Path.home()/'fusion-first-live-authority/provider-key')
    args=p.parse_args()
    os.umask(0o077)
    try:
        root=args.authority_dir.absolute()
        if root!=Path.home()/'fusion-repository-live-authority-v1':
            raise Refused('fixed_one_run_authority_path_required')
        if args.command in ('prepare','launch') and not sys.stdin.isatty():
            raise Refused('human_terminal_required')
        if args.command=='prepare':
            print('Scope: original synthetic support_queue fixture; two editable Python files; 24 privately frozen cases.')
            print('Model: '+MODEL+' (deprecated; verify current account access). Pricing: '+PRICING)
            print('Announced shutdown: '+DEPRECATIONS)
            print('Maximum 12 requests, USD 0.25 internal cap; provider hard cap NOT confirmed.')
            print('Only explicitly scoped fixture text and edits will be sent. No historical ledger change.')
            model_ref=input('Current exact-model account availability verification reference: ').strip()
            price_ref=input('Current conservative price verification reference: ').strip()
            if input('Type '+SIGN_CONSENT+': ')!=SIGN_CONSENT:
                raise Refused('operator_declined')
            document=prepare(root,args.signer_dir,args.credential_file,model_ref,price_ref)
            print(json.dumps(summary(document)))
            print('Signed one-use authority. No launch performed.')
        else:
            document=verify(root)
            local_preflight(root,document)
            print(json.dumps(summary(document)))
            if args.command=='launch':
                if input('Type '+LAUNCH_CONSENT+': ')!=LAUNCH_CONSENT:
                    raise Refused('operator_declined')
                print(json.dumps(execute(root,document)))
    except Exception:
        p.exit(1,'REPOSITORY_OPERATOR_REFUSED; preserve private files; no automatic retry\n')


if __name__=='__main__':
    main()
