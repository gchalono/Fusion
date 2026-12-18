"""Operator-launched full-context repair of the original support queue fixture.

One new authority, three edit/test rounds at most, no paid automatic retry.
Historical repository and shared-ledger authorities remain untouched.
"""
import argparse
import base64
import ctypes
from contextlib import closing
import json
import os
from pathlib import Path
import secrets
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

import demo
import repo_acceptance
import repository_live as legacy
import batch_repair as batch
from repository_agent import Refused, canonical, capture, digest, git, private_new
from model_adapter import unique_json, MAX_INPUT
from sandbox import run_tests_feedback, run_probe

MODEL=legacy.MODEL
URL=legacy.URL
RUN_ID='repository-support-queue-batch-v2'
WORST=(legacy.INPUT_BOUND*legacy.INPUT_RATE+batch.MAX_OUTPUT*legacy.OUTPUT_RATE+999999)//1000000
CAP=WORST*batch.ROUNDS
ROOT=legacy.ROOT
CONSENT='AUTHORIZE BATCH REPAIR USD 0.08'
LAUNCH='LAUNCH BATCH REPAIR'


def authority(home):
    return Path(home)/'fusion-repository-batch-authority-v2'


def prior_exposure(home):
    """Read the preserved shared DB and previous repository reservations."""
    home=Path(home)
    total=0
    for dirname in ('fusion-first-live-authority','fusion-live-authority'):
        path=home/dirname/'experiment.db'
        if not path.exists() and dirname=='fusion-live-authority':
            continue
        legacy.private_file(path)
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
            db.execute('PRAGMA query_only=ON')
            if db.execute("SELECT COUNT(*) FROM run_controls WHERE status='ACTIVE'").fetchone()[0]:
                raise Refused('historical_run_active')
            total+=db.execute('SELECT COALESCE(SUM(upper_micro),0) FROM reservations').fetchone()[0]
    old=legacy.private_dir(home/'fusion-repository-live-authority-v1'/'run')
    reservations=sorted(old.glob('reservation-*.json'))
    if not reservations:
        raise Refused('historical_repository_reservations_missing')
    for n,path in enumerate(reservations,1):
        row=legacy.read_private(path)
        if row['attempt']!=n or type(row['reserved_micro_usd']) is not int or row['reserved_micro_usd']<=0:
            raise Refused('historical_reservation_invalid')
        total+=row['reserved_micro_usd']
    if not 0<=total<=2000000-CAP:
        raise Refused('aggregate_spend_cap')
    return total


def policy():
    return legacy.Policy('OpenAI',MODEL,URL,('api.openai.com',),batch.ROUNDS,CAP,
             legacy.INPUT_RATE,legacy.OUTPUT_RATE,legacy.INPUT_BOUND,batch.MAX_OUTPUT,batch.MAX_OUTPUT)


def binding(root,credential,model_ref,price_ref):
    # Reuse exact original fixture/case/implementation binding, with an entirely
    # distinct run identity and full-context tool protocol.
    doc=legacy.binding(root,credential,model_ref,price_ref)
    doc.update(kind='repository-batch-run-v2',run_id=RUN_ID,
        max_requests=batch.ROUNDS,max_output_tokens=batch.MAX_OUTPUT,
        max_request_seconds=60,reserved_per_call_micro_usd=WORST,
        internal_cap_micro_usd=CAP,prior_reserved_micro_usd=prior_exposure(root.parent),
        protocol_sha256=digest(canonical({'system':batch.SYSTEM,'tools':batch.TOOLS})))
    return doc


def prepare(root,model_ref,price_ref):
    if not legacy.reference_ok(model_ref) or not legacy.reference_ok(price_ref):
        raise Refused('verification_references_required')
    signer=legacy.private_dir(root.parent/'fusion-first-live-authority')
    credential=legacy.private_file(signer/'provider-key')
    key=legacy.private_file(signer/'operator-private.pem')
    if git(ROOT.parent.parent,'status','--porcelain') or time.time()+legacy.VALIDITY>=legacy.DEPRECATION_CUTOFF:
        raise Refused('clean_current_implementation_required')
    prior_exposure(root.parent)
    public_bytes=legacy.private_file(signer/'operator.pub').read_bytes()
    # FNXC:RepositoryRepair 2026-12-18-22:04: A failed encrypted-key prompt
    # is not a consumed run. Resume only the exact untouched unsigned fixture;
    # preserve every existing file and never resume a claimed/signed authority.
    if root.exists():
        legacy.private_dir(root)
        if (set(p.name for p in root.iterdir())!={'operator.pub','repo','cases.json'}
                or legacy.private_file(root/'operator.pub').read_bytes()!=public_bytes):
            raise Refused('existing_authority_not_unsigned_preparation')
    else:
        root.mkdir(mode=0o700,exist_ok=False)
        private_new(root/'operator.pub',public_bytes)
        demo.fixture_repo(root)
        legacy.record(root/'cases.json',repo_acceptance.generate_cases(secrets.randbits(128)))
    issued=time.time()
    doc=binding(root,credential,model_ref,price_ref)
    doc.update(issued_at=issued,expires_at=issued+legacy.VALIDITY,nonce=secrets.token_hex(24))
    with tempfile.TemporaryDirectory(prefix='fusion-batch-sign-') as tmp:
        msg=Path(tmp)/'message'
        private_new(msg,canonical(doc))
        # Encrypted operator keys can prompt on the terminal. Allow time for
        # private human entry without copying the passphrase into logs or input.
        try:
            sig=subprocess.run(['openssl','pkeyutl','-sign','-rawin','-inkey',str(key),'-in',str(msg)],
                               capture_output=True,timeout=180,check=True).stdout
        except (subprocess.SubprocessError,OSError):
            raise Refused('operator_signing_failed_or_timed_out_unsigned_preparation_preserved') from None
    if len(sig)!=64:
        raise Refused('operator_signature_failed')
    legacy.record(root/'authorization.json',{'payload':doc,'signature':sig.hex()})
    return verify(root)


def verify(root,claimed=False):
    root=legacy.private_dir(root)
    doc=legacy.signed_document(root/'authorization.json',root/'operator.pub')
    expected=binding(root,legacy.private_file(doc['credential_file']),
                     doc['model_verification_reference'],doc['price_verification_reference'])
    expected.update({k:doc[k] for k in ('issued_at','expires_at','nonce')})
    if (doc!=expected or doc['expires_at']-doc['issued_at']>legacy.VALIDITY
        or doc['expires_at']>legacy.DEPRECATION_CUTOFF or CAP>80000):
        raise Refused('signed_batch_binding_mismatch')
    if claimed:
        claim=legacy.read_private(root/'claim.json')
        if (claim['authorization_sha256']!=digest(canonical(doc)) or claim['run_id']!=RUN_ID
            or not doc['issued_at']<=claim['started_at']<=time.time()<claim['deadline']<=doc['expires_at']
            or claim['deadline']-claim['started_at']!=legacy.SECONDS):
            raise Refused('claim_invalid')
        legacy.private_dir(root/'run')
    elif (root/'claim.json').exists() or (root/'run').exists() or doc['expires_at']<time.time()+legacy.SECONDS+30:
        raise Refused('one_use_authority_consumed_or_expiring')
    return doc


def worker():
    """A reserved request reaches the fixed provider through the existing forwarder."""
    try:
        msg=unique_json(sys.stdin.buffer.read(100000))
        if ctypes.CDLL(None).prctl(1,signal.SIGKILL)!=0 or os.getppid()!=msg['parent_pid']:
            raise Refused('worker_parent_gone')
        root=authority(Path.home())
        doc=verify(root,claimed=True)
        attempt=msg['attempt']
        raw=base64.b64decode(msg['raw'],validate=True)
        if type(attempt) is not int or not 1<=attempt<=batch.ROUNDS or len(raw)>MAX_INPUT:
            raise Refused('request_limit')
        out=root/'run'
        req=unique_json(raw)
        if (canonical(req)!=raw or set(req)!={'model','messages','tools','tool_choice','parallel_tool_calls','stream','store','max_tokens'}
            or req['model']!=MODEL or req['tools']!=batch.TOOLS or req['max_tokens']!=batch.MAX_OUTPUT
            or req['tool_choice']!='required' or req['parallel_tool_calls'] is not False
            or req['stream'] is not False or req['store'] is not False or len(req['messages'])!=2
            or req['messages'][0]!={'role':'system','content':batch.SYSTEM} or req['messages'][1]['role']!='user'):
            raise Refused('request_shape')
        state=unique_json(req['messages'][1]['content'])
        if (state['objective']!=demo.OBJECTIVE or state['editable']!=sorted(demo.EDIT)
            or set(state['files'])!=set(demo.INCLUDES) or state['remaining_rounds']!=batch.ROUNDS-attempt+1):
            raise Refused('request_scope')
        for path in set(demo.INCLUDES)-set(demo.EDIT):
            if digest(state['files'][path].encode())!=doc['source_manifest'][path]:
                raise Refused('readonly_source_changed')
        if len(list(out.glob('reservation-*.json')))!=attempt:
            raise Refused('reservation_sequence')
        res=legacy.read_private(out/f'reservation-{attempt:04}.json')
        if res['attempt']!=attempt or res['reserved_micro_usd']!=WORST or res['request_sha256']!=digest(raw):
            raise Refused('reservation_mismatch')
        legacy.record(out/f'contact-{attempt:04}.json',{'attempt':attempt,'request_sha256':digest(raw)})
        key=legacy.private_file(doc['credential_file']).read_text().strip()
        if not key or len(key)>4096 or key.encode() in raw:
            raise Refused('credential_refused')
        status,kind,body=legacy.HTTPSForwarder(policy(),'Bearer '+key)(URL,raw)
        if key.encode() in body:
            raise Refused('credential_reflected')
        print(json.dumps({'status':status,'kind':kind,'body':base64.b64encode(body).decode()}))
    except Exception:
        print('{"error":"batch_provider_worker_refused"}')


def execute(root,doc):
    if verify(root)!=doc:
        raise Refused('preflight_changed')
    started=time.time()
    legacy.record(root/'claim.json',{'run_id':RUN_ID,'authorization_sha256':digest(canonical(doc)),
                  'started_at':started,'deadline':started+legacy.SECONDS})
    out=root/'run'
    out.mkdir(mode=0o700)
    deadline=time.monotonic()+legacy.SECONDS
    timeout=60
    attempt=0
    def transport(url,raw):
        nonlocal attempt
        attempt+=1
        try:
            if url!=URL:
                raise Refused('destination')
            env={'PATH':os.defpath,'HOME':str(root.parent),'PYTHONDONTWRITEBYTECODE':'1'}
            for name in ('HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy',
                         'SSL_CERT_FILE','SSL_CERT_DIR'):
                if name in os.environ: env[name]=os.environ[name]
            msg=canonical({'attempt':attempt,'raw':base64.b64encode(raw).decode(),'parent_pid':os.getpid()})
            result=subprocess.run([sys.executable,'-B',str(Path(__file__).resolve()),'--worker'],
                input=msg,capture_output=True,env=env,timeout=timeout,check=True)
            data=unique_json(result.stdout)
            return data['status'],data['kind'],base64.b64decode(data['body'],validate=True)
        except Exception:
            raise OSError('batch_transport_refused') from None
    gateway=legacy.Gateway(policy(),legacy.PrivateRepositoryArtifacts(out),transport)
    def dispatch(raw,seconds):
        nonlocal timeout
        timeout=min(seconds,60,deadline-time.monotonic())
        if timeout<=0:
            raise Refused('run_deadline')
        print(f'Model repair round {gateway.budget.calls+1}/{batch.ROUNDS}',flush=True)
        return gateway.handle(raw)
    try:
        report=batch.run_batch(root/'repo',list(demo.INCLUDES),list(demo.EDIT),out/'review',
             objective=demo.OBJECTIVE,model=MODEL,dispatch=dispatch,checker=run_tests_feedback,
             classification='LIVE_REPOSITORY_LOCAL_REVIEW_ONLY',max_seconds=legacy.SECONDS)
        snap=capture(root/'repo',list(demo.INCLUDES),list(demo.EDIT))
        cases=legacy.read_private(root/'cases.json')
        if legacy.file_manifest(snap)!=doc['source_manifest'] or digest(canonical(cases))!=doc['case_manifest_sha256']:
            raise Refused('baseline_changed')
        remaining=deadline-time.monotonic()
        if remaining<=0:
            raise Refused('run_deadline')
        grade=repo_acceptance.grade(snap,(out/'review/candidate.patch').read_bytes(),cases,
                                    probe=run_probe,timeout=min(25,remaining))
        if grade['candidate_manifest']!=report['candidate_manifest']:
            raise Refused('candidate_manifest_mismatch')
        result={'classification':'LIVE_AI_REPOSITORY_FIXTURE_NOT_EXTERNAL_BENCHMARK',
                'state':'REVIEW_REQUIRED' if grade['independent_acceptance'] else 'INDEPENDENT_REJECTION',
                'changed_files':report['changed_files'],'local_tests':report['local_tests'],
                'independent_tests':grade['tests'],'independent_passed':grade['passed'],
                'model_rounds':report['model_rounds'],'reserved_micro_usd':gateway.budget.reserved,
                'paid_model_requests':gateway.budget.calls,'measured_provider_spend_usd':None}
        legacy.record(out/'outcome.json',result)
        return result
    except Exception:
        legacy.record(out/'incomplete.json',{'state':'INCOMPLETE','reserved_requests':gateway.budget.calls,
                      'reserved_micro_usd':gateway.budget.reserved,'gateway_code':gateway.last_failure_code})
        raise Refused('batch_live_incomplete') from None


def main():
    if sys.argv[1:]==['--worker']:
        worker()
        return
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('status','prepare','preflight','launch'))
    args=parser.parse_args()
    os.umask(0o077)
    root=authority(Path.home())
    try:
        summary={'run_id':RUN_ID,'model':MODEL,'max_requests':batch.ROUNDS,
                 'max_reserved_micro_usd':CAP,'prior_reserved_micro_usd':prior_exposure(root.parent),
                 'provider_hard_cap_confirmed':False}
        print(json.dumps(summary),flush=True)
        if args.command=='status':
            return
        if args.command in ('prepare','launch') and not sys.stdin.isatty():
            raise Refused('human_terminal_required')
        if args.command=='prepare':
            model_ref=input('Exact model access verification reference: ').strip()
            price_ref=input('Current price verification reference: ').strip()
            if input('Type '+CONSENT+': ')!=CONSENT:
                raise Refused('operator_declined')
            prepare(root,model_ref,price_ref)
            print('Authority signed. Run preflight and launch separately.')
        else:
            doc=verify(root)
            legacy.local_preflight(root,doc)
            print('Baseline tests verified; ready for separate launch.',flush=True)
            if args.command=='launch':
                if input('Type '+LAUNCH+': ')!=LAUNCH:
                    raise Refused('operator_declined')
                print(json.dumps(execute(root,doc)))
    except (Refused, ValueError, OSError, sqlite3.Error, subprocess.SubprocessError) as error:
        code=error.args[0] if isinstance(error,Refused) and type(error.args[0]) is str else 'batch_preflight_failed'
        parser.exit(1,'BATCH_REPAIR_REFUSED: '+code+'\n')


if __name__=='__main__':
    main()
