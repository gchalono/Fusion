"""Offline-first guided repair. No transport or live authority in this module.

Test identities are matched to the immutable, explicitly scoped public tests.
The model receives bounded static assertion locations, never raw tracebacks,
exception messages, runtime values, candidate stdout, or the acceptance suite.
"""
import ast
import copy
from pathlib import PurePosixPath
import re

from repository_agent import Refused, Session, capture, make_output, fingerprint, MAX_ACTIONS, MAX_SECONDS

COUNT_FIELDS={'tests','failed','errors','skipped','expected_failures','unexpected_successes'}
MAX_FEEDBACK=12
MAX_ASSERTIONS=3
ID=re.compile(r'[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+')
SAFE_ASSERTION=re.compile(r'assert[A-Za-z0-9_]*')
# Public assertion expressions are derived from immutable source, with
# literal strings/bytes removed. No exception message or actual runtime value
# is used, and the model can inspect the full selected public test via read_file.
ASSERTION_INFO='original public test assertion location; not runtime traceback'


def public_expression(node):
    class Redact(ast.NodeTransformer):
        def visit_Constant(self,value):
            if isinstance(value.value,(str,bytes)):
                return ast.copy_location(ast.Constant(value='<literal>'),value)
            if type(value.value) is int and abs(value.value)>1000000:
                return ast.copy_location(ast.Constant(value='<number>'),value)
            return value
    sanitized=Redact().visit(copy.deepcopy(node))
    expression=' '.join(ast.unparse(sanitized).split())
    return expression[:160]


def public_catalog(snapshot):
    catalog={}
    for path,raw in snapshot.files.items():
        if path in snapshot.editable or not path.startswith('tests/') or not path.endswith('.py'):
            continue
        parts=PurePosixPath(path).with_suffix('').parts[1:]
        if not parts or any(not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',p) for p in parts):
            continue
        try: tree=ast.parse(raw)
        except (SyntaxError,ValueError): continue
        module='.'.join(parts)
        for cls in tree.body:
            if not isinstance(cls,ast.ClassDef):
                continue
            for method in cls.body:
                if not isinstance(method,(ast.FunctionDef,ast.AsyncFunctionDef)) or not method.name.startswith('test'):
                    continue
                ident=f'{module}.{cls.name}.{method.name}'
                if len(ident)>200 or not ID.fullmatch(ident):
                    continue
                assertions=[]
                for node in ast.walk(method):
                    if isinstance(node,ast.Assert):
                        assertions.append({'assertion':'assert','line':node.lineno,'expression':public_expression(node.test)})
                    elif (isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute)
                          and isinstance(node.func.value,ast.Name) and node.func.value.id=='self'
                          and SAFE_ASSERTION.fullmatch(node.func.attr)):
                        assertions.append({'assertion':node.func.attr,'line':node.lineno,'expression':public_expression(node)})
                assertions.sort(key=lambda a:a['line'])
                if len(catalog)>=256 or ident in catalog:
                    raise Refused('public_test_catalog_bound_or_duplicate')
                catalog[ident]={'test_id':ident,'source_path':path,'test_line':method.lineno,
                                'assertions':assertions[:MAX_ASSERTIONS]}
    return catalog


def normalize_feedback(report,catalog):
    """Untrusted sandbox report -> counts and catalog-derived public metadata."""
    if (type(report) is not dict or set(report)!=COUNT_FIELDS|{'failure_ids','error_ids'}
            or any(type(report[k]) is not int or not 0<=report[k]<=10000 for k in COUNT_FIELDS)
            or sum(report[k] for k in COUNT_FIELDS-{'tests'})>report['tests']):
        raise Refused('test_feedback_report_shape')
    counts={k:report[k] for k in COUNT_FIELDS}
    details=[]
    for key,kind,count_key in [('failure_ids','assertion_failure','failed'),('error_ids','test_error','errors')]:
        raw=report[key]
        if type(raw) is not list or len(raw)>min(32,counts[count_key]):
            raise Refused('test_feedback_report_shape')
        # Never propagate unknown or duplicate candidate-controlled names.
        known=sorted({i for i in raw if type(i) is str and len(i)<=200 and i in catalog})
        for ident in known:
            details.append({'kind':kind,**catalog[ident]})
    details=details[:MAX_FEEDBACK]
    return counts,{'failures':details,
                   'unidentified_failures':counts['failed']+counts['errors']-len(details),
                   'assertion_details':ASSERTION_INFO}


class RepairTracker:
    """Detect repeated failures after edits to the same file, without interpreting code."""
    def __init__(self):
        self.edited=set()
        self.previous=None
        self.path=None
        self.streak=0
        self.latest=None
        self.rounds=[]
        self.stall_warnings=0

    def edit(self,path):
        self.edited.add(path)

    def tested(self,counts,feedback):
        changed=sorted(self.edited)
        self.edited.clear()
        if counts['passed']:
            self.previous=None
            self.path=None
            self.streak=0
            self.latest=None
            self.rounds.append({'passed':True,'edited_since_test':changed,'failures':[]})
            return
        signature=(tuple((k,counts[k]) for k in sorted(COUNT_FIELDS)),
                   tuple((f['kind'],f['test_id']) for f in feedback['failures']),
                   feedback['unidentified_failures'])
        path=changed[0] if len(changed)==1 else None
        if self.previous==signature and path is not None and path==self.path:
            self.streak+=1
        else:
            self.streak=1 if path is not None else 0
        self.previous=signature
        self.path=path
        warning=self.streak>=2
        if warning:
            self.stall_warnings+=1
        self.latest={**feedback,'edited_since_test':changed,'consecutive_same_file_failures':self.streak,
                     'repeated_file':path if warning else None,
                     'guidance':('Unchanged failure after repeated edits to this file. '
                                 'Inspect the listed original failing test and other editable dependencies '
                                 'before making another change.') if warning else
                                'Inspect the failing test and relevant editable source before repairing.'}
        self.rounds.append({'passed':False,**self.latest})
        if self.streak>=3:
            raise Refused('repeated_same_file_failure')


def run_guided(repo,includes,editable,output,*,objective,choose_action,checker,max_seconds=MAX_SECONDS):
    """Guided controller: last successful test automatically stages review only.

    No implicit model retry. The sandbox checker is trusted host wiring and must
    return a structured detailed report; the candidate never controls the catalog.
    """
    snap=capture(repo,includes,editable)
    out=make_output(repo,output)
    catalog=public_catalog(snap)
    if not catalog:
        raise Refused('public_test_catalog_empty')
    tracker=RepairTracker()
    details=None

    def count_only(workspace,timeout):
        nonlocal details
        counts,details=normalize_feedback(checker(workspace,timeout),catalog)
        return counts

    session=Session(snap,out,checker=count_only,objective=objective,max_seconds=max_seconds)
    session.classification='OFFLINE_GUIDED_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE'
    prior=observation=None
    last_checked_digest=None
    try:
        while session.status=='ACTIVE':
            remaining=session.remaining()
            if len(session.actions)>=MAX_ACTIONS:
                raise Refused('action_limit')
            if prior=='run_tests' and session.last_test and session.last_test['passed']:
                # Existing Session.submit independently checks current candidate
                # fingerprint, all test counts and a nonempty scoped diff.
                session.execute({'tool':'submit'})
                session.actions[-1]['origin']='controller_auto_review'
                break
            # FNXC:RepositoryFeedback 2026-12-18-21:30: Reserve the final local action for controller review, never another model call.
            if len(session.actions)>=MAX_ACTIONS-1:
                raise Refused('action_limit')
            context={'objective':objective,'last_tool':prior,'last_result':observation,
                     'remaining_actions':MAX_ACTIONS-len(session.actions)-1,
                     'remaining_seconds':remaining,
                     'repair_feedback':tracker.latest}
            action=choose_action(context)
            session.remaining()
            if type(action) is dict and action.get('tool')=='submit':
                raise Refused('guided_manual_submit_refused')
            # FNXC:RepositoryFeedback 2026-12-18-21:30: Re-running unchanged candidate bytes cannot advance this frozen fixture. Refuse without another test or model request.
            if type(action) is dict and action=={'tool':'run_tests'} and last_checked_digest==fingerprint(session.files):
                session._audit('refused',{'tool':'run_tests','code':'unchanged_candidate_retest','origin':'controller_guard'})
                raise Refused('unchanged_candidate_retest')
            observation=session.execute(action)
            session.actions[-1]['origin']='model_action'
            prior=action['tool']
            if prior=='replace_file':
                if session.actions[-1]['before_sha256']!=session.actions[-1]['after_sha256']:
                    tracker.edit(action['path'])
            if prior=='run_tests':
                # Feedback is from immutable public test definitions; keep its
                # provenance and avoid mixing it with independent acceptance.
                last_checked_digest=fingerprint(session.files)
                session.actions[-1]['public_test_feedback']=details
                tracker.tested(observation,details)
                observation={**observation,'public_test_feedback':details}
    except Refused as error:
        if session.status=='ACTIVE':
            session.status='INCOMPLETE'
            session.failure_code=error.args[0] if error.args and error.args[0] in {
                'action_limit','session_deadline','repeated_same_file_failure',
                'guided_manual_submit_refused','model_driver_refused','unchanged_candidate_retest'} else 'guided_controller_refused'
        session.finish()
        raise
    except Exception:
        session.status='INCOMPLETE'
        session.failure_code='guided_controller_failure'
        session.finish()
        raise Refused('guided_controller_failure') from None
    result=session.finish()
    return {**result,'repair_rounds':tracker.rounds,'stall_warnings':tracker.stall_warnings,
            'auto_review':session.actions[-1].get('origin')=='controller_auto_review'}
