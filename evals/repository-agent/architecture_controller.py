"""Experimental orchestration seam; no model transport, credential loader or live CLI.

FNXC:AdaptiveExecution 2026-12-20-07:39:
Compare ranked surgical repair against full-context replacement with identical
request and wall-clock limits. Preserve valid intermediate changes privately.
Independent acceptance receives a fresh baseline plus only the scoped patch.
"""
from dataclasses import dataclass
from pathlib import Path
import time

from context_engine import RepositoryContext
from adaptive_policy import choose
from surgical_edits import apply_edits
from repository_agent import (Session, Refused, canonical, digest, fingerprint, git,
    make_output, private_new, MAX_EDITS, MAX_TOTAL_BYTES, valid_text, unified)
from feedback_controller import public_catalog, normalize_feedback
from workflow_verifier import verify
from requirement_evidence import Requirement, Specification


@dataclass(frozen=True)
class Limits:
    requests: int = 3
    context_bytes: int = 16384
    seconds: int = 90

    def __post_init__(self):
        if (type(self.requests) is not int or not 1 <= self.requests <= 3 or
            type(self.context_bytes) is not int or not 1 <= self.context_bytes <= 65536 or
            type(self.seconds) is not int or not 1 <= self.seconds <= 300):
            raise Refused("invalid_limits")


class ScriptedRuntime:
    """Trusted authored-control adapter, not a provider implementation."""
    def __init__(self, handler):
        self.handler = handler

    def complete(self, request):
        return self.handler(request)


class SupervisedRuntime:
    """FNXC:AdaptiveSupervisor 2026-12-20-19:56:
    Only the separately authorized supervisor owns dispatch and counts.
    Never label its contact attempts as confirmed billing.
    """
    def __init__(self, handler, contacts):
        self.handler=handler
        self.contacts=contacts

    def complete(self, request, timeout):
        return self.handler(request, timeout)


def replace_all(snapshot, files, edits, remaining):
    if type(edits) is not list or not 1 <= len(edits) <= remaining:
        raise Refused("replacement_count")
    result = dict(files)
    seen = set()
    for edit in edits:
        if type(edit) is not dict or set(edit)!={"path","content"}:
            raise Refused("replacement_shape")
        p = edit["path"]
        if type(p) is not str or p not in snapshot.editable or p in seen or type(edit["content"]) is not str:
            raise Refused("replacement_scope")
        seen.add(p)
        try:
            result[p] = edit["content"].encode("utf-8")
            compile(valid_text(result[p]), "<candidate>", "exec")
        except (SyntaxError, UnicodeError, ValueError):
            raise Refused("invalid_python_edit") from None
    if sum(map(len,result.values())) > MAX_TOTAL_BYTES:
        raise Refused("snapshot_total_size_exceeded")
    return result


def checkpoint(session, round_number):
    changed = [p for p in session.snapshot.paths if session.files[p] != session.base[p]]
    patch = "".join(unified(p,session.base[p],session.files[p]) for p in changed).encode()
    name = f"checkpoint-{round_number:02}"
    private_new(session.output/(name+".patch"),patch)
    private_new(session.output/(name+".json"),canonical({"base":session.snapshot.commit,
        "fingerprint":fingerprint(session.files),"patch_sha256":digest(patch),
        "changed":changed,"round":round_number,"state":"UNVERIFIED",
        "requires_new_authorization_for_live_resume":True}))


def run(repo, snapshot, objective, vectors, output, *, arm, runtime, checker, probe, compare,
        limits=Limits()):
    if arm not in ("standalone","fusion","adaptive") or type(runtime) not in (ScriptedRuntime,SupervisedRuntime):
        raise Refused("unsupported_runtime")
    supervised=type(runtime) is SupervisedRuntime
    contacts_before=runtime.contacts() if supervised else 0
    output = make_output(repo,output)
    context = RepositoryContext(snapshot)
    catalog = public_catalog(snapshot)
    if not catalog:
        raise Refused("public_test_catalog_empty")
    private_new(output/"heldout.json",canonical(vectors))
    detail = None

    def checked(workspace, timeout):
        nonlocal detail
        counts, detail = normalize_feedback(checker(workspace,timeout),catalog)
        return counts

    session = Session(snapshot,output,checker=checked,objective=objective,max_seconds=limits.seconds)
    start = time.monotonic()
    result = {"classification":"OFFLINE_SCRIPTED_MULTIFILE_NOT_MODEL_PERFORMANCE",
        "arm":arm,"state":"INCOMPLETE","requests":0,"context_bytes":0,"edit_bytes":0,
        "paid_model_requests":0,"local_passed":False,"independent_passed":0,
        "independent_tests":len(vectors),"case_sha256":digest(canonical(vectors)),
        "baseline_sha256":fingerprint(snapshot.files),"failure":None}
    if supervised:
        result["classification"]="SUPERVISED_SYNTHETIC_REPOSITORY_REVIEW_ONLY"
        result.pop("paid_model_requests")
    edit_operations = 0
    specification = Specification([Requirement("behavior",objective,("independent_cases",))])
    result["specification_sha256"] = specification.sha
    try:
        counts = session.execute({"tool":"run_tests"})
        if counts["passed"]:
            raise Refused("baseline_already_passes")
        for n in range(1,limits.requests+1):
            session.remaining()
            focus=tuple(p for p in snapshot.paths if session.files[p]!=snapshot.files[p])
            if arm == "adaptive":
                route=choose(snapshot,session.files,context,objective,limits.context_bytes,focus=focus)
                bundle,edit_format,mode=route.context,route.edit_format,route.mode
            elif arm == "fusion":
                bundle = context.retrieve(session.files,objective,limits.context_bytes,focus=focus)
                edit_format,mode="surgical","ranked"
            else:
                bundle = {"files":{p:valid_text(session.files[p]) for p in snapshot.paths},"map":{}}
                if len(canonical(bundle)) > limits.context_bytes:
                    raise Refused("full_context_exceeds_budget")
                edit_format,mode="replace_files","full"
            # Neither arm receives private inputs, expected outputs, or the other arm.
            request = {"objective":objective,"arm":arm,"context":bundle,"editable":sorted(snapshot.editable),
                       "feedback":{"counts":counts,**detail},"remaining_requests":limits.requests-n+1}
            if arm=="adaptive":
                request["edit_format"]=edit_format
                result.setdefault("routes",[]).append({"context":mode,"edit_format":edit_format})
            result["requests"] += 1
            result["context_bytes"] += len(canonical(request))
            response = (runtime.complete(request,session.remaining()) if supervised else runtime.complete(request))
            session.remaining()
            if type(response) is not dict or response.get("finish")!="complete" or set(response)!={"finish","edits"}:
                raise Refused("truncated_or_invalid_response")
            response_bytes=len(canonical(response))
            if response_bytes>32768:
                raise Refused("response_budget_exhausted")
            result["edit_bytes"] += response_bytes
            remaining = MAX_EDITS-edit_operations
            candidate = (apply_edits(snapshot,session.files,response["edits"],remaining=remaining)
                         if edit_format=="surgical" else replace_all(snapshot,session.files,response["edits"],remaining))
            edit_operations += len(response["edits"])
            changed = [p for p in snapshot.paths if candidate[p]!=session.files[p]]
            if not changed:
                raise Refused("unchanged_candidate")
            # Batch is prevalidated atomically; use the existing bounded Session
            # for source changes, local checks, and candidate.patch generation.
            for p in changed:
                session.execute({"tool":"replace_file","path":p,"content":valid_text(candidate[p])})
            checkpoint(session,n)
            counts = session.execute({"tool":"run_tests"})
            if counts["passed"]:
                result["local_passed"]=True
                session.execute({"tool":"submit"})
                verification = verify(snapshot,(output/"candidate.patch").read_bytes(),vectors,objective,
                                 probe=probe,compare_answers=compare,timeout=min(25,session.remaining()))
                verified=verification["grade"]
                if verified["candidate_manifest"] != {p:digest(v) for p,v in session.files.items()}:
                    raise Refused("candidate_provenance_mismatch")
                if (verified["case_manifest_sha256"]!=result["case_sha256"] or git(repo,"status","--porcelain") or git(repo,"rev-parse","HEAD").decode().strip()!=snapshot.commit):
                    raise Refused("benchmark_provenance_mismatch")
                session.remaining()
                result["independent_passed"]=verified["passed"]
                candidate_fingerprint=fingerprint(session.files)
                result["candidate_sha256"]=candidate_fingerprint
                gate=verification["gate"]
                if gate["candidate"]!=candidate_fingerprint or gate["specification"]!=specification.sha:
                    raise Refused("candidate_provenance_mismatch")
                result["requirements_verified"]=gate["requirements"]
                private_new(output/"verification.json",canonical(verification))
                result["state"]="REVIEW_REQUIRED" if gate["accepted"] else "INDEPENDENT_REJECTION"
                break
        else:
            raise Refused("repair_budget_exhausted")
    except Exception as ex:
        failure = ex.args[0] if isinstance(ex,Refused) else "controller_failure"
        # Do not expose arbitrary exception text from runtime or sandbox.
        result["failure"] = failure if failure in {
            "baseline_already_passes","full_context_exceeds_budget","required_context_exceeds_budget",
            "truncated_or_invalid_response","repair_budget_exhausted","response_budget_exhausted","stale_edit",
            "surgical_scope","ambiguous_or_missing_edit","invalid_python_edit","unchanged_candidate",
            "sandbox_unavailable","sandbox_test_process_failed","sandbox_test_timeout","session_deadline",
            "candidate_provenance_mismatch","benchmark_provenance_mismatch"
        } else "controller_refused"
        session.status="INCOMPLETE"
        session.failure_code=result["failure"]
    session.finish()
    if supervised:
        result["provider_contact_attempts_recorded"]=runtime.contacts()-contacts_before
    result["elapsed_ms"]=round((time.monotonic()-start)*1000)
    result["changed_files"]=[p for p in snapshot.paths if session.files[p]!=snapshot.files[p]]
    private_new(output/"result.json",canonical(result))
    return result
