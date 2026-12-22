"""Prospective signed Run 7 path; bounded controller, no Pi closing request.

Never contacted by the historical Run 5/6 designs. Live transport is available
only after verification and atomic claim of the full signed continuation chain.
The local checker and independent grader have no inference socket or credential.
"""
import difflib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading

from bounded_local import isolated_checker
from bounded_supervisor import BoundedSupervisor, MAX_REQUESTS, supervisor_failure_code
from budget import AggregateBudget
from contract import canonical
from independent import evaluate_patch
from live_authorization import claim, verify_authority
from reliability_authorization import DESIGN7, RUN7, TASK7, verify_ledger
from real_transport import RealTransport

ROOT = Path(__file__).resolve().parent


def _sandbox_ready():
    from ctypes.util import find_library
    if not shutil.which('bwrap') or not find_library('seccomp'):
        raise ValueError('sandbox_dependencies_required')
    probe = subprocess.run(['bwrap','--unshare-user','--unshare-net','--ro-bind','/','/','/bin/true'],
                           capture_output=True,timeout=5)
    if probe.returncode:
        raise ValueError('sandbox_namespace_unavailable')


def execute_verified(args,config,contract,authority,aggregate,binding,*,preflight=False):
    # This entry must not be able to claim authority outside live.execute.
    if not preflight and args.arm_live is not True:
        raise ValueError('explicit_arm_live_required')
    run, signed_aggregate = verify_authority(config,contract)
    if run != authority or signed_aggregate != aggregate:
        raise ValueError('bounded_authority_changed')
    if (config.get('reliability') is not True or config.get('followup')
            or aggregate.get('reliability_version') != 5
            or args.run != RUN7 or args.task != TASK7 or run.get('experiment_design') != DESIGN7
            or run.get('fixture_sha256') != binding['derived_fixture_sha256']):
        raise ValueError('bounded_signed_scope_required')
    root = args.output.absolute()
    if root.exists() or root.is_symlink():
        raise ValueError('new_output_required')
    public = [Path('/usr'),Path('/lib'),Path('/lib64'),Path('/bin'),
              Path(sys.executable).resolve().parent.parent]
    protected = [Path(run['key_file']), args.ledger, args.contract, args.operator_public_key,
                 *[Path(v) for k,v in config.items() if k.endswith('authorization_file')]]
    for private in protected:
        resolved = private.resolve()
        if (private.is_symlink() or resolved.is_relative_to(root.resolve())
                or any(resolved.is_relative_to(p.resolve()) for p in public)):
            raise ValueError('private_material_in_mount_or_output')
    if (root.resolve().is_relative_to(args.ledger.parent.resolve())
            or any(root.resolve().is_relative_to(p.resolve()) for p in public)):
        raise ValueError('new_private_output_required')
    info = args.ledger.parent.stat()
    if not args.ledger.parent.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('private_ledger_directory_required')
    data = dict(contract.data,planning_run_ids=binding['canonical_order'],
                coding_run_ids=[t+':'+a for t in binding['canonical_order'] for a in 'ABC'],
                frozen_coding_token_limit=16000,fixture_manifest_sha256=binding['frozen_manifest_sha256'])
    retained = verify_ledger(config,contract,run,aggregate,unused=True,experiment_data=data)
    _sandbox_ready()
    if preflight:
        return {'classification':'RELIABILITY_PREFLIGHT_VERIFIED_NO_EXECUTION',
                'run':RUN7,'experiment_design':DESIGN7,'retained_reserved_micro_usd':retained,
                'aggregate_renewal':False,'provider_hard_cap_confirmed':False,
                'implementation_sha256':run['implementation_sha256'],
                'internal_aggregate_cap_usd':'2.00','internal_per_run_cap_usd':'0.12',
                'max_requests':4,'controller_max_requests':MAX_REQUESTS,'max_seconds':300}
    os.umask(0o077)
    ledger = AggregateBudget(args.ledger,experiment_contract=data)
    claim(ledger,run,aggregate,reliability_config=config)
    ledger.control_run('coding',RUN7,'start')
    transport = None
    gateway = None
    abort = threading.Event()
    stage = 'output_setup'
    created = False
    try:
        root.mkdir(mode=0o700,parents=True,exist_ok=False)
        created = True
        audit = root/'gateway'
        audit.mkdir(mode=0o700)
        stage = 'transport_setup'
        transport = RealTransport(**config)
        from live import build_gateway
        gateway = build_gateway(audit,contract,ledger,RUN7,transport,'BOUNDED-HOST-NO-MOUNTED-TOKEN',abort)
        stage = 'generation_and_local_validation'
        objective = (ROOT/'fixtures'/TASK7/'objective.txt').read_text()
        candidate = BoundedSupervisor(contract,dispatch=gateway.handle,
                                      isolated_check=isolated_checker(root)).run(objective)
        if abort.is_set():
            raise ValueError('bounded_gateway_aborted')
        abort.set()
        transport.abort()
        stage = 'accounting'
        with ledger.connect() as db:
            bounds = db.execute('SELECT input_upper,output_upper FROM request_bounds b JOIN reservations r ON r.id=b.reservation_id WHERE r.run=? ORDER BY r.id',(RUN7,)).fetchall()
            states = db.execute("SELECT (SELECT state FROM transitions WHERE reservation_id=r.id ORDER BY id DESC LIMIT 1) FROM reservations r WHERE r.run=? ORDER BY r.id",(RUN7,)).fetchall()
        if (len(bounds) != candidate.requests or candidate.requests not in (2,3)
                or candidate.reserved_token_upper != sum(sum(b) for b in bounds)
                or states != [('SETTLED',)]*candidate.requests):
            raise ValueError('bounded_accounting_incomplete')
        initial = (ROOT/'fixtures'/TASK7/'initial/solution.py').read_text()
        patch = ''.join(difflib.unified_diff(initial.splitlines(True),candidate.solution.splitlines(True),
                                             fromfile='a/solution.py',tofile='b/solution.py'))
        (root/'candidate.patch').write_text(patch)
        (root/'local_self_test.py').write_text(candidate.tests)
        stage = 'independent_grading'
        grade = evaluate_patch(TASK7,patch,root/'independent-check',timeout=min(30,ledger.remaining_seconds('coding',RUN7)))
        if grade.get('infrastructure_failure'):
            raise ValueError('independent_grader_failed')
        # Raw grader log remains in its private output; stdout reports counts only.
        summary = {k:grade[k] for k in ('success','tests','passed','failed','errors')}
        result = {'classification':'LIVE_MODEL_CODING_BOUNDED_SUPERVISOR','run':RUN7,
                  'experiment_design':DESIGN7,'historical_phase2n_arm':False,
                  'independent_acceptance':summary,'requests':candidate.requests,
                  'local_self_test':{'localSelfTest':'passed','repairs':candidate.repairs},
                  'reserved_token_upper':candidate.reserved_token_upper,
                  'implementation_sha256':run['implementation_sha256'],'ledger':ledger.snapshot()}
        (root/'live-observation.json').write_bytes(canonical(result))
        ledger.control_run('coding',RUN7,'COMPLETE')
        return result
    except BaseException as error:
        abort.set()
        if transport: transport.abort()
        ledger.control_run('coding',RUN7,'INCOMPLETE')
        if created:
            from gateway import safe_failure_code
            failure = safe_failure_code(getattr(gateway,'failure_code',None) or '', 'gateway_failure')
            (root/'failure-diagnostic.json').write_bytes(canonical({
                'classification':'BOUNDED_LIVE_INCOMPLETE','run':RUN7,'stage':stage,
                'gateway_failure_code':failure,
                'supervisor_failure_code':supervisor_failure_code(error)}))
        raise
    finally:
        if transport: transport.abort()
