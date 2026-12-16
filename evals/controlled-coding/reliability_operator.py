"""Human-only commands. Importing/help/preflight never sign or launch a run."""
import argparse
import hashlib
import os
from pathlib import Path
import secrets
import json
import sqlite3
import tempfile
from contextlib import closing
import subprocess
import sys
import time

from contract import Contract, canonical
from live_authorization import private_file, signed_document
from pilot import fixture_binding
from reliability_authorization import (DESIGN, PREVIOUS_RUN, RUN, TASK, DESIGN6, RUN6, TASK6, DESIGN7, RUN7, TASK7,
                                       chain, implementation_binding, verify_ledger)

ROOT = Path(__file__).resolve().parent
AGGREGATE_NAME = 'aggregate-self-test-005'
RUN_NAME = 'run-self-test-005'
REVOCATION_NAME = 'revoke-self-test-006.json'


def scope(args):
    if getattr(args, 'run7', False):
        return RUN7, TASK7, DESIGN7, RUN6, 5, 'aggregate-self-test-007', 'run-self-test-007'
    if getattr(args, 'run6', False):
        return RUN6, TASK6, DESIGN6, RUN, 4, 'aggregate-self-test-006', 'run-self-test-006'
    return RUN, TASK, DESIGN, PREVIOUS_RUN, 3, AGGREGATE_NAME, RUN_NAME



def authority_directory(path):
    auth = path.resolve()
    info = auth.stat()
    if not auth.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('private_authority_directory_required')
    return auth


def write_private_new(path, data):
    """Exclusive, explicitly private creation, including on ACL-backed filesystems."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        # Do not depend on the process umask or inherited default ACL.
        os.fchmod(fd, 0o600)
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('private_artifact_permissions')
        with os.fdopen(fd, 'wb', closefd=False) as output:
            output.write(data)
            output.flush()
            os.fsync(fd)
    finally:
        os.close(fd)


def command(args, mode):
    auth = authority_directory(args.authority_dir)
    run_id, task, _, _, _, aggregate_name, run_name = scope(args)
    result = [sys.executable, '-B', str(ROOT/'live.py'), mode,
            *([] if mode == '--reliability-preflight' else ['--reliability']),
            '--task', task, '--run', run_id, '--runtime', str(ROOT.parents[1]),
            '--output', str(args.output.absolute()), '--ledger', str(auth/'experiment.db'),
            '--authorization', str(auth/(run_name+'.json')),
            '--aggregate-authorization', str(auth/(aggregate_name+'.json')),
            '--previous-aggregate-authorization', str(auth/'aggregate-renewal-B.json'),
            '--original-aggregate-authorization', str(auth/'aggregate.json'),
            '--previous-reliability-aggregate-authorization', str(auth/'aggregate-self-test-004.json'),
            '--previous-run-authorization', str(auth/'run-self-test-004.json'),
            '--run3-aggregate-authorization', str(auth/'aggregate-self-test-003.json'),
            '--run3-run-authorization', str(auth/'run-self-test-003.json'),
            '--operator-public-key', str(auth/'operator.pub'), '--contract', str(auth/'contract.json')]
    if getattr(args, 'run6', False) or getattr(args, 'run7', False):
        result.extend(['--run5-aggregate-authorization', str(auth/'aggregate-self-test-005.json'),
                       '--run5-run-authorization', str(auth/'run-self-test-005.json')])
    if getattr(args, 'run7', False):
        result.extend(['--run6-aggregate-authorization',str(auth/'aggregate-self-test-006.json'),
                       '--run6-run-authorization',str(auth/'run-self-test-006.json')])
    if getattr(args, 'revoked_run6', False):
        if not getattr(args,'run7',False):
            raise ValueError('revocation_scope_required')
        result.extend(['--run6-revocation-authorization',str(auth/REVOCATION_NAME)])
    return result


def revoke_predecessor(args):
    from authority_revocation import build_revocation, record_revocation
    from reliability_authorization import receipts
    if not getattr(args,'run7',False) or getattr(args,'revoked_run6',False) or not sys.stdin.isatty():
        raise ValueError('private_run7_revocation_terminal_required')
    auth = authority_directory(args.authority_dir)
    if args.output.exists() or args.output.is_symlink():
        raise ValueError('new_output_required')
    for name in ('aggregate-self-test-007','run-self-test-007'):
        if any((auth/(name+suffix)).exists() or (auth/(name+suffix)).is_symlink()
               for suffix in ('.payload','.sig','.json')):
            raise ValueError('successor_already_signed')
    path = auth/REVOCATION_NAME
    if path.exists() or path.is_symlink():
        raise ValueError('revocation_artifact_exists_stop')
    ledger_path = private_file(auth/'experiment.db').resolve()
    private_file(auth/'operator-private.pem')
    contract = Contract(auth/'contract.json')
    pub = auth/'operator.pub'
    prior_aggregate = signed_document(auth/'aggregate-self-test-006.json',pub)
    prior_run = signed_document(auth/'run-self-test-006.json',pub)
    if (prior_run.get('run_id') != RUN6 or prior_aggregate.get('reliability_version') != 4
            or prior_run.get('contract_sha256') != contract.sha256
            or prior_run.get('ledger_path') != str(ledger_path)
            or prior_run.get('max_seconds') != 300):
        raise ValueError('revocation_prior_scope')
    config = dict(reliability=True,followup=False,run_id=RUN6,ledger_path=str(ledger_path),
                  operator_public_key=str(pub),
                  original_aggregate_authorization_file=str(auth/'aggregate.json'),
                  previous_aggregate_authorization_file=str(auth/'aggregate-renewal-B.json'),
                  run3_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-003.json'),
                  run3_run_authorization_file=str(auth/'run-self-test-003.json'),
                  previous_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-004.json'),
                  previous_run_authorization_file=str(auth/'run-self-test-004.json'),
                  run5_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-005.json'),
                  run5_run_authorization_file=str(auth/'run-self-test-005.json'))
    def check(db):
        receipts(db,config,prior_aggregate,claimed=True)
        stored = json.loads(db.execute('SELECT body FROM experiment_contract WHERE id=1').fetchone()[0])
        if canonical({k:stored.get(k) for k in contract.data}) != canonical(contract.data):
            raise ValueError('revocation_contract_mismatch')
        for table in ('run_controls','live_authority','reservations','run_policies'):
            if db.execute(f'SELECT 1 FROM {table} WHERE run=?',(RUN7,)).fetchone():
                raise ValueError('revocation_successor_already_used')
    with closing(sqlite3.connect(ledger_path.as_uri()+'?mode=ro',uri=True)) as db:
        db.execute('PRAGMA query_only=ON')
        check(db)
        build_revocation(db,prior_aggregate,prior_run,secrets.token_hex(24))
    consent = 'REVOKE TERMINATED RUN 6 AUTHORITY WITHOUT REFUND OR RETRY'
    if input('Type '+consent+': ') != consent:
        raise ValueError('operator_declined')
    os.umask(0o077)
    with closing(sqlite3.connect(ledger_path.as_uri()+'?mode=rw',uri=True)) as db:
        db.execute('PRAGMA synchronous=FULL')
        with db:
            db.execute('BEGIN IMMEDIATE')
            check(db)
            document = build_revocation(db,prior_aggregate,prior_run,secrets.token_hex(24))
            with tempfile.TemporaryDirectory(prefix='fusion-revocation-') as tmp:
                message = Path(tmp)/'message'
                write_private_new(message,canonical(document))
                result = subprocess.run(['openssl','pkeyutl','-sign','-rawin',
                    '-inkey',str(auth/'operator-private.pem'),'-in',str(message)],
                    capture_output=True,timeout=5)
                if result.returncode or len(result.stdout) != 64:
                    raise ValueError('revocation_signing_failed')
            write_private_new(path,canonical(dict(payload=document,signature=result.stdout.hex())))
            if signed_document(path,pub,permanent_revocation=True) != document:
                raise ValueError('revocation_signature_mismatch')
            record_revocation(db,document,prior_aggregate,prior_run)
    print('Prior authority revoked; documents and reservations preserved. No launch performed.')


def sign(args):
    if not sys.stdin.isatty():
        raise ValueError('private_operator_terminal_required')
    auth = authority_directory(args.authority_dir)
    if args.output.exists() or args.output.is_symlink():
        raise ValueError('new_output_required')
    run_id, task, design, predecessor_run, version, aggregate_name, run_name = scope(args)
    for name in (aggregate_name, run_name):
        for suffix in ('.payload', '.sig', '.json'):
            path = auth/(name+suffix)
            if path.exists() or path.is_symlink():
                raise ValueError('existing_signing_artifacts_stop_do_not_overwrite')
    private_file(auth/'provider-key')  # Metadata only.
    private_file(auth/'operator-private.pem')  # Metadata only; OpenSSL signs in the human terminal.
    contract = Contract(auth/'contract.json')
    original = signed_document(auth/'aggregate.json', auth/'operator.pub', expired_predecessor=True)
    prior_number = f'{version+1:03d}'
    revocation = None
    if getattr(args,'revoked_run6',False):
        if version != 5:
            raise ValueError('revocation_scope_required')
        revocation = signed_document(auth/REVOCATION_NAME,auth/'operator.pub',permanent_revocation=True)
    prior_time = {'active_at':revocation['issued_at']} if revocation else {'expired_predecessor':True}
    prior_aggregate = signed_document(auth/f'aggregate-self-test-{prior_number}.json', auth/'operator.pub', **prior_time)
    prior_run = signed_document(auth/f'run-self-test-{prior_number}.json', auth/'operator.pub', **prior_time)
    if (original['contract_sha256'] != contract.sha256
            or original['ledger_path'] != str(auth/'experiment.db')):
        raise ValueError('original_contract_and_ledger_required')
    availability = input('Current exact-model availability verification reference: ').strip()
    pricing = input('Current conservative original-price verification reference: ').strip()
    if not availability or not pricing:
        raise ValueError('current_verification_references_required')
    acknowledgment = 'AUTHORIZE FRESH SELF-TEST RUN WITHIN THE SAME CUMULATIVE TWO DOLLARS WITHOUT PROVIDER HARD CAP'
    if input('Type '+acknowledgment+': ') != acknowledgment:
        raise ValueError('operator_declined')
    now = time.time() if revocation else int(time.time())
    aggregate = dict(original, issued_at=now, expires_at=now+3600,
                     nonce=secrets.token_hex(24), reliability_version=version,
                     continues_nonce=prior_aggregate['nonce'],
                     continues_sha256=hashlib.sha256(canonical(prior_aggregate)).hexdigest(),
                     predecessor_run_nonce=prior_run['nonce'],
                     predecessor_run_sha256=hashlib.sha256(canonical(prior_run)).hexdigest(),
                     renewal_run_id=run_id, budget_semantics='cumulative-existing-ledger')
    run = dict(schema='fusion-live-v1', test_double=False, issued_at=now, expires_at=now+3600,
               nonce=secrets.token_hex(24), kind='coding-run',
               aggregate_nonce=aggregate['nonce'], contract_sha256=contract.sha256,
               ledger_path=str(auth/'experiment.db'), authorized_spend_usd='0.12',
               run_id=run_id, task_id=task, live_authorized=True, reliability_authorized=True,
               experiment_design=design, historical_phase2n_arm=False,
               predecessor_run_id=predecessor_run,
               implementation_sha256=implementation_binding()['sha256'],
               fixture_sha256=fixture_binding(task)['derived_fixture_sha256'],
               model=contract.data['model'], approved_hosts=['api.openai.com'],
               provider_side_cap_confirmed=False, accept_no_provider_hard_cap=True,
               model_availability_verified=True, model_availability_evidence=availability,
               pricing_verified=True, pricing_verification_evidence=pricing,
               max_requests=4, max_seconds=300, key_file=str(auth/'provider-key'))
    config = dict(reliability=True, followup=False, run_id=run_id,
                  ledger_path=run['ledger_path'], operator_public_key=str(auth/'operator.pub'),
                  original_aggregate_authorization_file=str(auth/'aggregate.json'),
                  previous_aggregate_authorization_file=str(auth/'aggregate-renewal-B.json'),
                  run3_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-003.json'),
                  run3_run_authorization_file=str(auth/'run-self-test-003.json'),
                  previous_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-004.json'),
                  previous_run_authorization_file=str(auth/'run-self-test-004.json'))
    if version >= 4:
        config.update(run5_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-005.json'),
                      run5_run_authorization_file=str(auth/'run-self-test-005.json'))
    if version == 5:
        config.update(run6_reliability_aggregate_authorization_file=str(auth/'aggregate-self-test-006.json'),
                      run6_run_authorization_file=str(auth/'run-self-test-006.json'))
    if revocation:
        aggregate.update(predecessor_revocation_nonce=revocation['nonce'],
                         predecessor_revocation_sha256=hashlib.sha256(canonical(revocation)).hexdigest())
        config['run6_revocation_authorization_file'] = str(auth/REVOCATION_NAME)
    chain(config, aggregate)
    retained = verify_ledger(config, contract, run, aggregate, unused=True)
    print('Retained reserved micro-USD:', retained)
    print('Bound implementation SHA256:', run['implementation_sha256'])
    os.umask(0o077)
    for name, payload in ((aggregate_name, aggregate), (run_name, run)):
        message = auth/(name+'.payload')
        write_private_new(message,canonical(payload))
        result = subprocess.run(['openssl', 'pkeyutl', '-sign', '-rawin',
                                 '-inkey', str(auth/'operator-private.pem'), '-in', str(message)],
                                capture_output=True, timeout=300)
        if result.returncode or len(result.stdout) != 64:
            raise ValueError('human_signing_failed_preserve_partial_artifacts')
        write_private_new(auth/(name+'.sig'),result.stdout)
        write_private_new(auth/(name+'.json'),canonical(dict(payload=payload,signature=result.stdout.hex())))
    print('Two new documents signed. Ledger and prior documents unchanged. Run preflight next; no launch performed.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['sign', 'preflight', 'launch', 'revoke-predecessor'])
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--run7', action='store_true', help='Fresh bounded supervisor continuation')
    group.add_argument('--run6', action='store_true', help='Fresh stable-toposort:A continuation; requires expired Run 5 authority')
    parser.add_argument('--revoked-run6',action='store_true',help='Require signed and ledger-recorded Run 6 revocation')
    parser.add_argument('--authority-dir', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'revoke-predecessor':
            revoke_predecessor(args)
        elif args.action == 'sign':
            sign(args)
        elif args.action == 'preflight':
            subprocess.run(command(args, '--reliability-preflight'), check=True)
        else:
            if not sys.stdin.isatty():
                raise ValueError('private_operator_terminal_required')
            subprocess.run(command(args, '--reliability-preflight'), check=True)
            if input('Type LAUNCH ONE FRESH SELF-TEST RUN: ') != 'LAUNCH ONE FRESH SELF-TEST RUN':
                raise ValueError('operator_declined')
            subprocess.run(command(args, '--arm-live'), check=True)
    except Exception:
        parser.exit(1, 'OPERATOR_STEP_REFUSED; preserve files and inspect privately; no automatic retry\n')


if __name__ == '__main__':
    main()
