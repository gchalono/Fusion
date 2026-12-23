"""Run 5, 6, and 7 continuations; earlier authority and exposure remain durable."""
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from contextlib import closing
import time

from contract import canonical, micro

RUN = 'parse-duration:C'
PREVIOUS_RUN = 'parse-duration:B'
RUN3_RUN = 'parse-duration:A'
TASK = 'parse-duration'
DESIGN = 'controlled-live-local-self-test-v1'
RUN6 = 'stable-toposort:A'
TASK6 = 'stable-toposort'
DESIGN6 = 'controlled-live-adaptive-self-test-v2'
RUN7 = 'stable-toposort:B'
TASK7 = 'stable-toposort'
DESIGN7 = 'controlled-live-bounded-supervisor-v3'
ROOT = Path(__file__).resolve().parent
CODE_FILES = ('live.py', 'live-agent.mts', 'live-agent-outcome.mjs',
              'self-test-session.mjs', 'execution.py', 'isolation.py',
              'sandbox_entry.py', 'security_filter.py', 'contract.py', 'budget.py', 'pilot.py',
              'independent.py', 'harness.py', 'acceptance_runner.py', 'acceptance_worker.py',
              'live_authorization.py', 'reliability_authorization.py', 'reliability_operator.py', 'real_transport.py',
              '../planning-collector/gateway.py', 'bounded_live.py', 'bounded_supervisor.py',
              'bounded_local.py', 'bounded_check_worker.py', 'grade_counts.py', 'authority_revocation.py')


def implementation_binding():
    files = {name: hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in CODE_FILES}
    return {'files': files, 'sha256': hashlib.sha256(canonical(files)).hexdigest()}


def _validate_prior_run(document, expected_run, prior_aggregate, root, expected_predecessor, *, task=TASK, design=DESIGN):
    if (document.get('kind') != 'coding-run'
            or document.get('run_id') != expected_run
            or document.get('task_id') != task
            or document.get('aggregate_nonce') != prior_aggregate.get('nonce')
            or document.get('contract_sha256') != root.get('contract_sha256')
            or document.get('ledger_path') != root.get('ledger_path')
            or document.get('experiment_design') != design
            or document.get('reliability_authorized') is not True
            or document.get('historical_phase2n_arm') is not False
            or document.get('predecessor_run_id') != expected_predecessor
            or document.get('authorized_spend_usd') != '0.12'
            or document.get('max_requests') != 4
            or document.get('max_seconds') != 300
            or document.get('provider_side_cap_confirmed') is not False
            or document.get('accept_no_provider_hard_cap') is not True):
        raise ValueError('reliability_historical_run_mismatch')
    if any(not isinstance(document.get(key), str)
           or not re.fullmatch('[0-9a-f]{64}', document[key])
           for key in ('implementation_sha256', 'fixture_sha256')):
        raise ValueError('reliability_historical_binding_missing')


def _chain_v3(config, aggregate, *, historical=False):
    """Verify root -> B renewal -> Run 3 -> Run 4 -> Run 5 authority."""
    from live_authorization import signed_document, validate_renewal
    if (config.get('reliability') is not True or config.get('followup')
            or config.get('run_id') != RUN or aggregate.get('reliability_version') != 3
            or type(aggregate.get('reliability_version')) is not int
            or aggregate.get('renewal_version') is not None
            or aggregate.get('renewal_run_id') != RUN
            or aggregate.get('budget_semantics') != 'cumulative-existing-ledger'):
        raise ValueError('reliability_scope_required')
    root = signed_document(config['original_aggregate_authorization_file'],
                           config['operator_public_key'], expired_predecessor=True)
    b_renewal = signed_document(config['previous_aggregate_authorization_file'],
                                config['operator_public_key'], expired_predecessor=True)
    validate_renewal(b_renewal, root, historical=True)
    run3_aggregate = signed_document(config['run3_reliability_aggregate_authorization_file'],
                                     config['operator_public_key'], expired_predecessor=True)
    run3 = signed_document(config['run3_run_authorization_file'],
                           config['operator_public_key'], expired_predecessor=True)
    run4_aggregate = signed_document(config['previous_reliability_aggregate_authorization_file'],
                                     config['operator_public_key'], expired_predecessor=True)
    run4 = signed_document(config['previous_run_authorization_file'],
                           config['operator_public_key'], expired_predecessor=True)
    digest = lambda value: hashlib.sha256(canonical(value)).hexdigest()
    root_fields = ('schema', 'kind', 'contract_sha256', 'ledger_path', 'authorized_spend_usd',
                   'accept_no_provider_hard_cap')
    if (run3_aggregate.get('reliability_version') != 1
            or type(run3_aggregate.get('reliability_version')) is not int
            or run3_aggregate.get('renewal_version') is not None
            or run3_aggregate.get('renewal_run_id') != RUN3_RUN
            or run3_aggregate.get('budget_semantics') != 'cumulative-existing-ledger'
            or run3_aggregate.get('continues_nonce') != b_renewal['nonce']
            or run3_aggregate.get('continues_sha256') != digest(b_renewal)
            or any(run3_aggregate.get(k) != root.get(k) for k in root_fields)
            or run4_aggregate.get('reliability_version') != 2
            or type(run4_aggregate.get('reliability_version')) is not int
            or run4_aggregate.get('renewal_version') is not None
            or run4_aggregate.get('renewal_run_id') != PREVIOUS_RUN
            or run4_aggregate.get('budget_semantics') != 'cumulative-existing-ledger'
            or run4_aggregate.get('continues_nonce') != run3_aggregate['nonce']
            or run4_aggregate.get('continues_sha256') != digest(run3_aggregate)
            or run4_aggregate.get('predecessor_run_nonce') != run3['nonce']
            or run4_aggregate.get('predecessor_run_sha256') != digest(run3)
            or run4.get('model') != run3.get('model')
            or any(run4_aggregate.get(k) != root.get(k) for k in root_fields)):
        raise ValueError('reliability_historical_aggregate_mismatch')
    _validate_prior_run(run3, RUN3_RUN, run3_aggregate, root, 'merge-intervals:B')
    _validate_prior_run(run4, PREVIOUS_RUN, run4_aggregate, root, RUN3_RUN)
    if (not b_renewal['expires_at'] <= run3_aggregate['issued_at']
            or not run3_aggregate['issued_at'] <= run3['issued_at'] < run3['expires_at'] <= run3_aggregate['expires_at']
            or not max(run3_aggregate['expires_at'], run3['expires_at']) <= run4_aggregate['issued_at']
            or not run4_aggregate['issued_at'] <= run4['issued_at'] < run4['expires_at'] <= run4_aggregate['expires_at']
            or not max(run4_aggregate['expires_at'], run4['expires_at']) <= aggregate['issued_at']
            or not (aggregate['expires_at'] <= time.time() if historical else
                    aggregate['issued_at'] <= time.time() < aggregate['expires_at'])
            or aggregate.get('continues_nonce') != run4_aggregate['nonce']
            or aggregate.get('continues_sha256') != digest(run4_aggregate)
            or aggregate.get('predecessor_run_nonce') != run4['nonce']
            or aggregate.get('predecessor_run_sha256') != digest(run4)
            or aggregate.get('nonce') in (root['nonce'], b_renewal['nonce'], run3_aggregate['nonce'], run4_aggregate['nonce'])):
        raise ValueError('reliability_chain_mismatch')
    if any(aggregate.get(k) != root.get(k) for k in root_fields):
        raise ValueError('reliability_changes_original_authority')
    return root, b_renewal, run3_aggregate, run3, run4_aggregate, run4


def _chain_v4(config, aggregate, *, historical=False, revoked_at=None):
    if revoked_at is not None and not historical:
        raise ValueError('revocation_historical_only')
    if aggregate.get('reliability_version') != 4:
        raise ValueError('reliability_scope_required')
    from live_authorization import signed_document
    from pilot import fixture_binding
    if (type(aggregate.get('reliability_version')) is not int
            or config.get('reliability') is not True or config.get('followup')
            or config.get('run_id') != RUN6 or aggregate.get('renewal_version') is not None
            or aggregate.get('renewal_run_id') != RUN6
            or aggregate.get('budget_semantics') != 'cumulative-existing-ledger'):
        raise ValueError('reliability_scope_required')
    run5_aggregate = signed_document(config['run5_reliability_aggregate_authorization_file'],
                                     config['operator_public_key'], expired_predecessor=True)
    run5 = signed_document(config['run5_run_authorization_file'],
                           config['operator_public_key'], expired_predecessor=True)
    earlier = _chain_v3(dict(config, run_id=RUN), run5_aggregate, historical=True)
    root, b_renewal, run3_aggregate, run3, run4_aggregate, run4 = earlier
    _validate_prior_run(run5, RUN, run5_aggregate, root, PREVIOUS_RUN)
    digest = lambda value: hashlib.sha256(canonical(value)).hexdigest()
    root_fields = ('schema', 'kind', 'contract_sha256', 'ledger_path', 'authorized_spend_usd',
                   'accept_no_provider_hard_cap')
    if (run5.get('model') != run4.get('model')
            or run5.get('fixture_sha256') != fixture_binding(TASK)['derived_fixture_sha256']
            or not run5_aggregate['issued_at'] <= run5['issued_at'] < run5['expires_at'] <= run5_aggregate['expires_at']
            or not max(run5_aggregate['expires_at'], run5['expires_at']) <= aggregate['issued_at']
            or not (aggregate['issued_at'] <= revoked_at < aggregate['expires_at']
                    if revoked_at is not None else aggregate['expires_at'] <= time.time()
                    if historical else aggregate['issued_at'] <= time.time() < aggregate['expires_at'])
            or aggregate.get('continues_nonce') != run5_aggregate['nonce']
            or aggregate.get('continues_sha256') != digest(run5_aggregate)
            or aggregate.get('predecessor_run_nonce') != run5['nonce']
            or aggregate.get('predecessor_run_sha256') != digest(run5)
            or aggregate.get('nonce') in tuple(d['nonce'] for d in (*earlier, run5_aggregate, run5))
            or any(aggregate.get(k) != root.get(k) for k in root_fields)):
        raise ValueError('reliability_run6_chain_mismatch')
    return (*earlier, run5_aggregate, run5)


def chain(config, aggregate):
    version = aggregate.get('reliability_version')
    if version == 3:
        return _chain_v3(config, aggregate)
    if version == 4:
        return _chain_v4(config, aggregate)
    from live_authorization import signed_document
    from pilot import fixture_binding
    if (type(version) is not int or version != 5 or config.get('reliability') is not True
            or config.get('followup') or config.get('run_id') != RUN7
            or aggregate.get('renewal_version') is not None or aggregate.get('renewal_run_id') != RUN7
            or aggregate.get('budget_semantics') != 'cumulative-existing-ledger'):
        raise ValueError('reliability_scope_required')
    from authority_revocation import digest as revocation_digest, verify_revocation_binding
    revocation_path = config.get('run6_revocation_authorization_file')
    bound_nonce = aggregate.get('predecessor_revocation_nonce')
    bound_digest = aggregate.get('predecessor_revocation_sha256')
    if bool(revocation_path) != bool(bound_nonce and bound_digest) or (
            not revocation_path and (bound_nonce is not None or bound_digest is not None)):
        raise ValueError('revocation_reference_required')
    revocation = None
    if revocation_path:
        revocation = signed_document(revocation_path, config['operator_public_key'],
                                     permanent_revocation=True)
        if (revocation['nonce'] != bound_nonce or revocation_digest(revocation) != bound_digest
                or not revocation['issued_at'] <= aggregate['issued_at']):
            raise ValueError('revocation_successor_binding_mismatch')
    prior_time = ({'active_at':revocation['issued_at']} if revocation
                  else {'expired_predecessor':True})
    run6_aggregate = signed_document(config['run6_reliability_aggregate_authorization_file'],
                                     config['operator_public_key'], **prior_time)
    run6 = signed_document(config['run6_run_authorization_file'],
                           config['operator_public_key'], **prior_time)
    earlier = _chain_v4(dict(config, run_id=RUN6), run6_aggregate, historical=True,
                        revoked_at=revocation['issued_at'] if revocation else None)
    if revocation:
        verify_revocation_binding(revocation, run6_aggregate, run6)
    root, run5 = earlier[0], earlier[-1]
    _validate_prior_run(run6,RUN6,run6_aggregate,root,RUN,task=TASK6,design=DESIGN6)
    digest = lambda value: hashlib.sha256(canonical(value)).hexdigest()
    root_fields = ('schema','kind','contract_sha256','ledger_path','authorized_spend_usd','accept_no_provider_hard_cap')
    if (run6.get('model') != run5.get('model')
            or run6.get('fixture_sha256') != fixture_binding(TASK6)['derived_fixture_sha256']
            or not run6_aggregate['issued_at'] <= run6['issued_at'] < run6['expires_at'] <= run6_aggregate['expires_at']
            or (not revocation and not max(run6_aggregate['expires_at'],run6['expires_at']) <= aggregate['issued_at'])
            or not aggregate['issued_at'] <= time.time() < aggregate['expires_at']
            or aggregate.get('continues_nonce') != run6_aggregate['nonce']
            or aggregate.get('continues_sha256') != digest(run6_aggregate)
            or aggregate.get('predecessor_run_nonce') != run6['nonce']
            or aggregate.get('predecessor_run_sha256') != digest(run6)
            or aggregate.get('nonce') in tuple(d['nonce'] for d in (*earlier,run6_aggregate,run6))
            or any(aggregate.get(k) != root.get(k) for k in root_fields)):
        raise ValueError('reliability_run7_chain_mismatch')
    return (*earlier,run6_aggregate,run6)


def receipts(db, config, aggregate, *, claimed=False):
    from live_authorization import verify_aggregate_receipts
    history = chain(config, aggregate)
    root, b_renewal, run3_aggregate, run3, run4_aggregate, run4 = history[:6]
    verify_aggregate_receipts(db, b_renewal, root, claimed=True)
    digest = lambda value: hashlib.sha256(canonical(value)).hexdigest()
    if db.execute("SELECT nonce,digest,run FROM live_authority WHERE kind='aggregate-reliability'").fetchall() != [
            (run3_aggregate['nonce'], digest(run3_aggregate), 'aggregate-reliability:'+b_renewal['nonce'])]:
        raise ValueError('reliability_run3_aggregate_receipt_required')
    predecessors = [(run3, RUN3_RUN), (run4, PREVIOUS_RUN)]
    if len(history) >= 8:
        run5_aggregate, run5 = history[6:8]
        predecessors.append((run5, RUN))
    if len(history) == 10:
        run6_aggregate, run6 = history[8:10]
        predecessors.append((run6, RUN6))
        from authority_revocation import KIND, verify_revocation_receipt
        from live_authorization import signed_document
        if config.get('run6_revocation_authorization_file'):
            revocation = signed_document(config['run6_revocation_authorization_file'],
                                         config['operator_public_key'], permanent_revocation=True)
            if (revocation['nonce'] != aggregate.get('predecessor_revocation_nonce')
                    or digest(revocation) != aggregate.get('predecessor_revocation_sha256')):
                raise ValueError('revocation_successor_binding_mismatch')
            verify_revocation_receipt(db, revocation, run6_aggregate, run6)
        elif db.execute("SELECT 1 FROM live_authority WHERE kind=? AND run=?",
                        (KIND, 'revoked-run:'+run6['nonce'])).fetchone():
            raise ValueError('revocation_reference_required')
    for previous_run, expected_id in predecessors:
        if db.execute("SELECT digest FROM live_authority WHERE kind='run' AND nonce=? AND run=?",
                      (previous_run['nonce'], expected_id)).fetchone() != (digest(previous_run),):
            raise ValueError('reliability_predecessor_run_unclaimed')
    continuation_receipts = db.execute(
        "SELECT nonce,digest,run FROM live_authority WHERE kind='aggregate-reliability-continuation' ORDER BY rowid").fetchall()
    run4_receipt = (run4_aggregate['nonce'], digest(run4_aggregate),
                    'aggregate-reliability-continuation:'+run3_aggregate['nonce'])
    expected_history = [run4_receipt]
    predecessor_aggregate = run4_aggregate
    if len(history) >= 8:
        expected_history.append((run5_aggregate['nonce'], digest(run5_aggregate),
                                 'aggregate-reliability-continuation:'+run4_aggregate['nonce']))
        predecessor_aggregate = run5_aggregate
    if len(history) == 10:
        expected_history.append((run6_aggregate['nonce'], digest(run6_aggregate),
                                 'aggregate-reliability-continuation:'+run5_aggregate['nonce']))
        predecessor_aggregate = run6_aggregate
    current_receipt = (aggregate['nonce'], digest(aggregate),
                       'aggregate-reliability-continuation:'+predecessor_aggregate['nonce'])
    if continuation_receipts not in (expected_history, [*expected_history, current_receipt]):
        raise ValueError('reliability_continuation_fork_or_replay')
    collision = db.execute('SELECT kind,digest,run FROM live_authority WHERE nonce=?', (aggregate['nonce'],)).fetchone()
    expected_collision = ('aggregate-reliability-continuation', *current_receipt[1:])
    if collision and collision != expected_collision:
        raise ValueError('reliability_nonce_collision')
    if claimed and continuation_receipts != [*expected_history, current_receipt]:
        raise ValueError('unclaimed_reliability_authority')
    return predecessor_aggregate


def verify_ledger(config, contract, run, aggregate, *, unused=False, experiment_data=None):
    from live_authorization import private_file
    from pilot import fixture_binding
    version = aggregate.get('reliability_version')
    scopes = {3:(RUN,TASK,DESIGN,PREVIOUS_RUN),4:(RUN6,TASK6,DESIGN6,RUN),5:(RUN7,TASK7,DESIGN7,RUN6)}
    if type(version) is not int or version not in scopes:
        raise ValueError('reliability_scope_required')
    run_id, task, design, predecessor = scopes[version]
    binding = fixture_binding(task)
    if (run.get('run_id') != run_id or run.get('task_id') != task
            or run.get('experiment_design') != design
            or run.get('reliability_authorized') is not True
            or run.get('historical_phase2n_arm') is not False
            or run.get('predecessor_run_id') != predecessor
            or run.get('implementation_sha256') != implementation_binding()['sha256']
            or run.get('fixture_sha256') != binding['derived_fixture_sha256']):
        raise ValueError('reliability_design_or_implementation_mismatch')
    if not (aggregate['issued_at'] <= run['issued_at'] < run['expires_at'] <= aggregate['expires_at']):
        raise ValueError('reliability_run_authority_window_mismatch')
    path = private_file(config['ledger_path'])
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro', uri=True)) as db:
        db.execute('PRAGMA query_only=ON')
        row = db.execute('SELECT body FROM experiment_contract WHERE id=1').fetchone()
        stored = json.loads(row[0]) if row else {}
        if (canonical({k: stored.get(k) for k in contract.data}) != canonical(contract.data)
                or run_id not in stored.get('coding_run_ids', [])
                or (experiment_data is not None and canonical(stored) != canonical(experiment_data))):
            raise ValueError('reliability_immutable_contract_mismatch')
        from authority_revocation import refuse_revoked
        refuse_revoked(db, run)
        receipts(db, config, aggregate)
        historical_runs = [('merge-intervals:A', 'INCOMPLETE'), ('merge-intervals:B', 'COMPLETE'),
                           (RUN3_RUN, 'INCOMPLETE'), (PREVIOUS_RUN, 'INCOMPLETE')]
        if version >= 4:
            historical_runs.append((RUN, 'INCOMPLETE'))
        if version == 5:
            historical_runs.append((RUN6, 'INCOMPLETE'))
        for identity, status in historical_runs:
            if (db.execute("SELECT status FROM run_controls WHERE stage='coding' AND run=?", (identity,)).fetchone() != (status,)
                    or db.execute("SELECT COUNT(*) FROM live_authority WHERE kind='run' AND run=?", (identity,)).fetchone()[0] != 1):
                raise ValueError('reliability_historical_runs_required')
        if db.execute("SELECT 1 FROM reservations r WHERE run='merge-intervals:B' AND (SELECT state FROM transitions WHERE reservation_id=r.id ORDER BY id DESC LIMIT 1) IS NOT 'SETTLED'").fetchone():
            raise ValueError('reliability_unsettled_predecessor')
        total = db.execute('SELECT COALESCE(SUM(upper_micro),0) FROM reservations').fetchone()[0]
        coding = db.execute("SELECT COALESCE(SUM(upper_micro),0) FROM reservations WHERE stage='coding'").fetchone()[0]
        if unused:
            if min(run['expires_at'], aggregate['expires_at']) < time.time()+300:
                raise ValueError('reliability_authority_expires_before_deadline')
            for table in ('run_controls', 'live_authority', 'reservations', 'run_policies'):
                if db.execute(f'SELECT 1 FROM {table} WHERE run=?', (run_id,)).fetchone():
                    raise ValueError('reliability_run_already_used')
            if db.execute('SELECT 1 FROM live_authority WHERE nonce=?', (run['nonce'],)).fetchone():
                raise ValueError('reliability_nonce_collision')
            if db.execute("SELECT 1 FROM run_controls WHERE status='ACTIVE'").fetchone():
                raise ValueError('reliability_active_run_conflict')
            if total+120000 > 2000000 or coding+120000 > micro(stored['coding_allocation_usd']):
                raise ValueError('reliability_insufficient_remaining_budget')
        return total
