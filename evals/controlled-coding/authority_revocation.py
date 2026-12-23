"""Permanent, signed early closure of a consumed and quiescent authorization.

No ledger replacement, refund, run restart, edit to signed documents, or paid
contact. Old binaries are unable to resume after their original run deadline.
Unsettled or uncertain reservations deliberately disqualify early closure.
"""
import hashlib
import time

from contract import canonical

KIND = 'terminal-authority-revocation'


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def refuse_revoked(db, run):
    if db.execute("SELECT 1 FROM live_authority WHERE kind=? AND run=?",
                  (KIND, 'revoked-run:'+run['nonce'])).fetchone():
        raise ValueError('run_authority_revoked')


def terminal_snapshot(db, prior_run, when):
    run = prior_run['run_id']
    receipt = db.execute("SELECT digest FROM live_authority WHERE kind='run' AND nonce=? AND run=?",
                         (prior_run['nonce'], run)).fetchone()
    if receipt != (digest(prior_run),):
        raise ValueError('revocation_unclaimed_run')
    row = db.execute("SELECT started,deadline,status FROM run_controls WHERE stage='coding' AND run=?",
                     (run,)).fetchone()
    # Waiting for the execution deadline is essential for compatibility with
    # older code which otherwise permits resume of INCOMPLETE runs.
    if (not row or row[2] not in ('COMPLETE','INCOMPLETE')
            or not prior_run['issued_at'] <= row[0] < row[1] <= when
            or row[1] > prior_run['expires_at']
            or row[1]-row[0] > prior_run['max_seconds']):
        raise ValueError('revocation_execution_not_terminal')
    reservations = db.execute("""
        SELECT r.id,r.upper_micro,b.input_upper,b.output_upper,
               (SELECT state FROM transitions WHERE reservation_id=r.id ORDER BY id DESC LIMIT 1)
        FROM reservations r LEFT JOIN request_bounds b ON b.reservation_id=r.id
        WHERE r.stage='coding' AND r.run=? ORDER BY r.id
        """, (run,)).fetchall()
    if any(b is None or o is None or state != 'SETTLED' for _,_,b,o,state in reservations):
        raise ValueError('revocation_unsettled_reservation')
    return {'control':list(row), 'reservations':[list(r) for r in reservations]}


def build_revocation(db, prior_aggregate, prior_run, nonce, *, when=None):
    when = time.time() if when is None else when
    if (not prior_aggregate['issued_at'] <= prior_run['issued_at'] <= when
            < prior_run['expires_at'] <= prior_aggregate['expires_at']
            or prior_run['aggregate_nonce'] != prior_aggregate['nonce']
            or prior_run['contract_sha256'] != prior_aggregate['contract_sha256']
            or prior_run['ledger_path'] != prior_aggregate['ledger_path']):
        raise ValueError('revocation_authority_window_or_binding')
    if db.execute("SELECT 1 FROM run_controls WHERE status='ACTIVE'").fetchone():
        raise ValueError('revocation_active_run_conflict')
    refuse_revoked(db, prior_run)
    snapshot = terminal_snapshot(db, prior_run, when)
    return {'schema':'fusion-live-v1', 'test_double':False, 'kind':KIND,
            'nonce':nonce, 'issued_at':when, 'expires_at':prior_run['expires_at'],
            'run_id':prior_run['run_id'], 'ledger_path':prior_run['ledger_path'],
            'contract_sha256':prior_run['contract_sha256'],
            'prior_aggregate_nonce':prior_aggregate['nonce'],
            'prior_aggregate_sha256':digest(prior_aggregate),
            'prior_run_nonce':prior_run['nonce'], 'prior_run_sha256':digest(prior_run),
            'terminal_snapshot_sha256':digest(snapshot)}


def verify_revocation_binding(document, prior_aggregate, prior_run):
    when = document['issued_at']
    if (document.get('kind') != KIND or document.get('nonce') in
            (prior_run['nonce'],prior_aggregate['nonce'])
            or document.get('run_id') != prior_run['run_id']
            or document.get('ledger_path') != prior_aggregate['ledger_path']
            or document.get('contract_sha256') != prior_aggregate['contract_sha256']
            or document.get('prior_aggregate_nonce') != prior_aggregate['nonce']
            or document.get('prior_run_nonce') != prior_run['nonce']
            or document.get('prior_aggregate_sha256') != digest(prior_aggregate)
            or document.get('prior_run_sha256') != digest(prior_run)
            or document['expires_at'] != prior_run['expires_at']
            or not prior_aggregate['issued_at'] <= prior_run['issued_at'] <= when
                < prior_run['expires_at'] <= prior_aggregate['expires_at']):
        raise ValueError('revocation_binding_mismatch')


def verify_revocation_receipt(db, document, prior_aggregate, prior_run):
    verify_revocation_binding(document, prior_aggregate, prior_run)
    expected = (document['nonce'], digest(document))
    if db.execute("SELECT nonce,digest FROM live_authority WHERE kind=? AND run=?",
                  (KIND, 'revoked-run:'+prior_run['nonce'])).fetchall() != [expected]:
        raise ValueError('revocation_receipt_missing_or_mismatch')
    if digest(terminal_snapshot(db, prior_run, document['issued_at'])) != document.get('terminal_snapshot_sha256'):
        raise ValueError('revocation_terminal_snapshot_changed')


def record_revocation(db, document, prior_aggregate, prior_run):
    # Caller must hold BEGIN IMMEDIATE on original ledger. Recheck the exact
    # state under lock just before appending the immutable receipt.
    if not db.in_transaction:
        raise ValueError('revocation_transaction_required')
    verify_revocation_binding(document, prior_aggregate, prior_run)
    expected = build_revocation(db, prior_aggregate, prior_run, document['nonce'],
                                when=document['issued_at'])
    if expected != document:
        raise ValueError('revocation_terminal_snapshot_changed')
    db.execute('INSERT INTO live_authority VALUES (?,?,?,?)',
               (KIND, document['nonce'], digest(document), 'revoked-run:'+prior_run['nonce']))
