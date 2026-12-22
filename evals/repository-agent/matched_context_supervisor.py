"""Shared-budget supervisor for the matched-context benchmark.

FNXC:AdaptiveSupervisor 2026-12-20-19:52:
Both arms must use the same frozen cohort and one durable reservation ledger.
Reconstruct every outgoing request from trusted source, prior decoded edits,
and normalized public-test evidence before the transport is allowed to run.
The executable rehearsal is offline-only; no credential loader or live command.
"""
from dataclasses import dataclass
from pathlib import Path
import argparse
import json
import tempfile
import time

from adaptive_gateway_rehearsal import control_reply
from adaptive_policy import choose
from architecture_controller import Limits, ScriptedRuntime, SupervisedRuntime, replace_all, run as controller_run
from benchmark_suite import compare
from benchmark_tasks import cases
from context_engine import RepositoryContext
from feedback_controller import COUNT_FIELDS, normalize_feedback, public_catalog
from gateway import Gateway, Policy
from luna_adaptive_protocol import MODEL, INPUT_BOUND, MAX_OUTPUT, encode, decode
from matched_context_benchmark import (ARMS, CONTEXT_CAP, EXTRA_PER_ARM, INPUT_RATE,
    OUTPUT_RATE, WORST, cohort, seed_for)
from repository_agent import (Refused, MAX_EDITS, canonical, digest, fingerprint,
    materialize, capture, git, valid_text, private_new)
from repository_live import PrivateRepositoryArtifacts, private_dir, read_private, record
from sandbox import run_tests_feedback, run_benchmark_probe
from surgical_edits import apply_edits

OFFLINE_URL = "https://offline.invalid/v1/chat/completions"
CLASSIFICATION = "OFFLINE_SHARED_SUPERVISOR_AUTHORED_NOT_MODEL_PERFORMANCE"


@dataclass(frozen=True)
class Trial:
    spec: object
    snapshot: object
    stratum: str
    arm: str
    case_sha256: str

    def manifest(self):
        return {"task":self.spec.id,"arm":self.arm,"stratum":self.stratum,
                "baseline":fingerprint(self.snapshot.files),
                "editable":sorted(self.snapshot.editable),
                "objective":digest(self.spec.objective.encode()),
                "cases":self.case_sha256}


def trials_for(seed, pairs):
    if type(seed) is not int or not 0 <= seed < 2**128 or type(pairs) is not int or not 1 <= pairs <= 50:
        raise Refused("invalid_supervisor_cohort")
    trials=[]
    for i,(spec,snap,stratum) in enumerate(list(cohort())[:pairs]):
        case_sha=digest(canonical(cases(spec,seed_for(seed,spec.id))))
        for arm in (ARMS if i%2==0 else ARMS[::-1]):
            trials.append(Trial(spec,snap,stratum,arm,case_sha))
    return tuple(trials)


def expected_request(trial, files, report, round_number, round_limit):
    snap=trial.snapshot
    if (set(files)!=set(snap.paths) or any(files[p]!=snap.files[p] for p in snap.paths if p not in snap.editable)
            or type(round_number) is not int or type(round_limit) is not int
            or not 1<=round_number<=round_limit<=3):
        raise Refused("supervisor_candidate_or_round")
    counts, detail=normalize_feedback(report,public_catalog(snap))
    if counts["tests"]<=0 or not any(counts[k] for k in COUNT_FIELDS-{"tests"}):
        raise Refused("supervisor_failing_public_tests_required")
    focus=tuple(p for p in snap.paths if files[p]!=snap.files[p])
    if trial.arm=="adaptive":
        route=choose(snap,files,RepositoryContext(snap),trial.spec.objective,CONTEXT_CAP,focus=focus)
        bundle,fmt=route.context,route.edit_format
    elif trial.arm=="standalone":
        bundle={"files":{p:valid_text(files[p]) for p in snap.paths},"map":{}}
        fmt="replace_files"
    else:
        raise Refused("supervisor_arm")
    if len(canonical(bundle))>CONTEXT_CAP:
        raise Refused("supervisor_context_cap")
    req={"objective":trial.spec.objective,"arm":trial.arm,"context":bundle,
         "editable":sorted(snap.editable),"feedback":{"counts":{**counts,"passed":False},**detail},
         "remaining_requests":round_limit-round_number+1}
    if trial.arm=="adaptive":
        req["edit_format"]=fmt
    return encode(req),fmt


def next_candidate(trial,files,raw,response,fmt,edits_used):
    decoded=decode(response,raw)
    edits=decoded["edits"]
    remaining=MAX_EDITS-edits_used
    patched=(apply_edits(trial.snapshot,files,edits,remaining=remaining) if fmt=="surgical"
             else replace_all(trial.snapshot,files,edits,remaining))
    if patched==files:
        raise Refused("supervisor_unchanged_candidate")
    return patched,edits_used+len(edits),decoded


def read_bound(root,name,sha):
    path=root/name
    # The same private-reader contract used by previous live supervisors.
    from repository_live import private_file
    data=private_file(path).read_bytes()
    if digest(data)!=sha:
        raise Refused("supervisor_artifact_hash")
    return data


def validate_contact(root,trials,index,round_number,raw,attempt,*,host="offline.invalid"):
    """Replay the trial from durable receipts; no model-generated feedback trusted.

    FNXC:AdaptiveSupervisor 2026-12-20-19:52:
    This validator is callable without a gateway, key, or network. The future
    separately authorized worker must call it before its one provider contact.
    """
    root=private_dir(root)
    if (type(index) is not int or not 0<=index<len(trials) or type(attempt) is not int
            or not 1<=attempt<=len(trials)+2*EXTRA_PER_ARM or type(round_number) is not int):
        raise Refused("supervisor_contact_index")
    if read_private(root/"plan.json")!={"trials":[t.manifest() for t in trials],
            "extra_per_arm":EXTRA_PER_ARM,"max_requests":len(trials)+2*EXTRA_PER_ARM}:
        raise Refused("supervisor_plan_mismatch")
    if (len(list(root.glob("reservation-*.json")))!=attempt or
            len(list(root.glob("contact-*.json")))!=attempt-1):
        raise Refused("supervisor_contact_count")
    reservation=read_private(root/f"reservation-{attempt:04}.json")
    if (reservation["attempt"]!=attempt or reservation["request_sha256"]!=digest(raw)
            or reservation["reserved_micro_usd"]!=WORST or reservation["upstream_host"]!=host):
        raise Refused("supervisor_reservation_mismatch")
    read_bound(root,f"request-{attempt:04}.json",digest(raw))
    extra={a:0 for a in ARMS}
    previous=-1
    seen={}
    history=[]
    for n in range(1,attempt):
        c=read_private(root/f"contact-{n:04}.json")
        old=c["trial"]
        if (type(old) is not int or not previous<=old<=index or old<0
                or c["attempt"]!=n or c["round"]!=seen.get(old,0)+1 or c["round"]>3
                or c["arm"]!=trials[old].arm):
            raise Refused("supervisor_contact_order")
        old_res=read_private(root/f"reservation-{n:04}.json")
        if (old_res["attempt"]!=n or old_res["request_sha256"]!=c["request_sha256"]
                or old_res["reserved_micro_usd"]!=WORST or old_res["upstream_host"]!=host):
            raise Refused("supervisor_prior_reservation")
        if c["round"]>1:
            extra[c["arm"]]+=1
        seen[old]=c["round"]
        previous=old
        if old==index:
            history.append(c)
    trial=trials[index]
    if (round_number!=len(history)+1 or any(n>EXTRA_PER_ARM for n in extra.values())
            or (round_number>1 and extra[trial.arm]>=EXTRA_PER_ARM)):
        raise Refused("supervisor_round_budget")
    # Every earlier trial must have a finished immutable receipt, even if no
    # dispatch was necessary. Existing runs cannot be reopened or replayed.
    for i in range(index):
        end=read_private(root/f"trial-end-{i:03}.json")
        if end["trial"]!=i or end["reserved"]!=seen.get(i,0):
            raise Refused("supervisor_trial_end")
    start=read_private(root/f"trial-start-{index:03}.json")
    prior_extra=extra[trial.arm]-max(0,len(history)-1)
    limit=min(3,1+EXTRA_PER_ARM-prior_extra)
    if start!={"trial":index,"manifest":trial.manifest(),"round_limit":limit} or not 1<=round_number<=limit:
        raise Refused("supervisor_trial_start")
    if (root/f"trial-end-{index:03}.json").exists():
        raise Refused("supervisor_trial_finished")
    files=dict(trial.snapshot.files)
    used=0
    for r in range(1,round_number+1):
        evidence=read_private(root/f"feedback-{index:03}-{r:02}.json")
        if evidence["candidate"]!=fingerprint(files):
            raise Refused("supervisor_feedback_candidate")
        expected,fmt=expected_request(trial,files,evidence["report"],r,limit)
        if r==round_number:
            if raw!=expected:
                raise Refused("supervisor_wire_mismatch")
            return {"attempt":attempt,"trial":index,"arm":trial.arm,"round":r,
                    "request_sha256":digest(raw)}
        contact=history[r-1]
        if contact["request_sha256"]!=digest(expected):
            raise Refused("supervisor_previous_wire_mismatch")
        n=contact["attempt"]
        read_bound(root,f"request-{n:04}.json",digest(expected))
        result=read_private(root/f"result-{n:04}.json")
        if result["request"]["sha256"]!=digest(expected):
            raise Refused("supervisor_previous_result")
        response=read_bound(root,f"response-{n:04}.raw",result["response"]["sha256"])
        files,used,_=next_candidate(trial,files,expected,response,fmt,used)
    raise Refused("supervisor_unreachable")


def checked_workspace(workspace, files):
    root=Path(workspace)
    seen=set()
    for path in root.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise Refused("supervisor_workspace_shape")
        if path.is_file():
            rel=path.relative_to(root).as_posix()
            if rel not in files or path.read_bytes()!=files[rel]:
                raise Refused("supervisor_workspace_mismatch")
            seen.add(rel)
    if seen!=set(files):
        raise Refused("supervisor_workspace_mismatch")


class Supervisor:
    """Offline default; the separately signed worker owns actual transport."""
    live=False
    def __init__(self, root, trials, authored_transport, *, seconds=5400, clock=time.monotonic):
        self.root=private_dir(root)
        if any(self.root.iterdir()):
            raise Refused("supervisor_ledger_not_empty")
        self.trials=tuple(trials)
        self.forward=authored_transport
        self.deadline=clock()+seconds
        self.clock=clock
        self.index=-1
        self.current=None
        self.extra={a:0 for a in ARMS}
        self.terminal=False
        self.contacts=0
        self.pending=None
        record(root/"plan.json",{"trials":[t.manifest() for t in trials],
                "extra_per_arm":EXTRA_PER_ARM,"max_requests":len(trials)+2*EXTRA_PER_ARM})
        max_calls=len(trials)+2*EXTRA_PER_ARM
        self.gateway=Gateway(self.make_policy(max_calls),PrivateRepositoryArtifacts(root),self._transport)

    def make_policy(self,max_calls):
        return Policy("offline-test",MODEL,OFFLINE_URL,("offline.invalid",),max_calls,
                      max_calls*WORST,INPUT_RATE,OUTPUT_RATE,INPUT_BOUND,MAX_OUTPUT,MAX_OUTPUT)

    def active(self):
        if self.terminal or self.gateway.budget.failed or self.clock()>=self.deadline:
            self.terminal=True
            raise Refused("supervisor_terminal")

    def begin(self,index):
        self.active()
        if self.current is not None or index!=self.index+1 or not 0<=index<len(self.trials):
            raise Refused("supervisor_trial_order")
        self.index=index
        self.current=self.trials[index]
        self.files=dict(self.current.snapshot.files)
        self.used=0
        self.calls=0
        self.report=None
        self.limit=min(3,1+EXTRA_PER_ARM-self.extra[self.current.arm])
        self.before=self.gateway.budget.calls
        record(self.root/f"trial-start-{index:03}.json",
               {"trial":index,"manifest":self.current.manifest(),"round_limit":self.limit})
        return self.limit

    def checker(self, workspace, timeout, trusted_checker):
        self.active()
        if self.current is None or self.report is not None:
            raise Refused("supervisor_observation_order")
        checked_workspace(workspace,self.files)
        report=trusted_checker(workspace, min(timeout,self.deadline-self.clock()))
        self.active()
        counts,detail=normalize_feedback(report,public_catalog(self.current.snapshot))
        # Persist only catalog-known identities and static assertion structure.
        # Unknown candidate-controlled names are never sent or retained here.
        clean={**counts,
               "failure_ids":[d["test_id"] for d in detail["failures"] if d["kind"]=="assertion_failure"],
               "error_ids":[d["test_id"] for d in detail["failures"] if d["kind"]=="test_error"]}
        self.report=clean
        return clean

    def complete(self,request,timeout=60):
        try:
            self.active()
            if self.current is None or self.report is None or self.calls>=self.limit:
                raise Refused("supervisor_request_order")
            r=self.calls+1
            raw,fmt=expected_request(self.current,self.files,self.report,r,self.limit)
            if request.get("arm")!=self.current.arm or raw!=encode(request):
                raise Refused("supervisor_wire_mismatch")
            record(self.root/f"feedback-{self.index:03}-{r:02}.json",
                   {"candidate":fingerprint(self.files),"report":self.report})
            self.timeout=min(60,timeout,self.deadline-self.clock())
            if self.timeout<=0:
                raise Refused("supervisor_deadline")
            self.pending=(r,raw)
            status,kind,response=self.gateway.handle(raw)
            if status!=200 or kind!="application/json" or self.contacts!=self.gateway.budget.calls:
                raise Refused("supervisor_transport_failure")
            self.active()
            self.files,self.used,reply=next_candidate(self.current,self.files,raw,response,fmt,self.used)
            self.calls+=1
            self.report=None
            return reply
        except Exception:
            # Reservations are never refunded or retried, including unknown
            # provider outcome, malformed response and timeout.
            self.terminal=True
            raise Refused("supervisor_dispatch_refused") from None
        finally:
            self.pending=None

    def _transport(self,url,raw):
        self.active()
        if url!=OFFLINE_URL or self.pending is None or raw!=self.pending[1]:
            raise Refused("supervisor_destination_or_wire")
        n=self.gateway.budget.calls
        receipt=validate_contact(self.root,self.trials,self.index,self.pending[0],raw,n)
        record(self.root/f"contact-{n:04}.json",receipt)
        self.contacts+=1
        return self.forward(self.current.spec,raw)

    def finish(self,result):
        if self.current is None or not isinstance(result,dict):
            raise Refused("supervisor_trial_finish")
        trial=self.current
        reserved=self.gateway.budget.calls-self.before
        self.extra[trial.arm]+=max(0,reserved-1)
        if self.extra[trial.arm]>EXTRA_PER_ARM or reserved>self.limit:
            self.terminal=True
            raise Refused("supervisor_accounting")
        if (result.get("state")=="REVIEW_REQUIRED" and
                (result.get("candidate_sha256")!=fingerprint(self.files) or
                 result.get("case_sha256")!=trial.case_sha256 or self.calls!=reserved)):
            self.terminal=True
            raise Refused("supervisor_candidate_provenance")
        record(self.root/f"trial-end-{self.index:03}.json",
               {"trial":self.index,"reserved":reserved,"state":result.get("state")})
        self.current=None
        return reserved



def arm_metrics(root,rows,trials):
    """Report observed wire/usage, not provider billing or token estimates."""
    metrics={a:{"trials_attempted":0,"accepted":0,"reservations":0,"contacts":0,
                "wire_bytes":0,"reported_prompt_tokens":0,"reported_completion_tokens":0,
                "provider_reported_usage_records":0,"gateway_latency_ms":0,
                "gateway_result_records":0} for a in ARMS}
    for row in rows:
        m=metrics[row["arm"]]
        m["trials_attempted"]+=1
        m["accepted"]+=row["state"]=="REVIEW_REQUIRED"
        m["reservations"]+=row["reserved"]
    for path in sorted(root.glob("contact-*.json")):
        contact=read_private(path)
        m=metrics[trials[contact["trial"]].arm]
        m["contacts"]+=1
        n=contact["attempt"]
        m["wire_bytes"]+=len(read_bound(root,f"request-{n:04}.json",contact["request_sha256"]))
        result_path=root/f"result-{n:04}.json"
        if not result_path.exists():
            continue
        receipt=read_private(result_path)
        m["gateway_latency_ms"]+=receipt["latency_ms"]
        m["gateway_result_records"]+=1
        usages=receipt["provider_reported_usage_unverified"]
        if isinstance(usages,list) and len(usages)==1 and isinstance(usages[0],dict):
            p,o,t=(usages[0].get(k) for k in ("prompt_tokens","completion_tokens","total_tokens"))
            if all(type(x) is int and x>=0 for x in (p,o,t)) and p<=INPUT_BOUND and o<=MAX_OUTPUT and p+o==t:
                m["reported_prompt_tokens"]+=p
                m["reported_completion_tokens"]+=o
                m["provider_reported_usage_records"]+=1
    return metrics


def rehearsal(output,seed,pairs):
    output=Path(output).absolute()
    if output.resolve().is_relative_to(Path(__file__).resolve().parents[2]):
        raise Refused("output_must_be_outside_source")
    output.mkdir(mode=0o700)
    trials=trials_for(seed,pairs)
    gateway_root=output/"ledger"
    gateway_root.mkdir(mode=0o700)
    supervisor=Supervisor(gateway_root,trials,lambda spec,raw:(200,"application/json",control_reply(spec,raw)))
    return run_trials(output,seed,trials,supervisor)


def run_trials(output,seed,trials,supervisor):
    rows=[]
    try:
        for index,trial in enumerate(trials):
            if supervisor.terminal or supervisor.deadline<=supervisor.clock()+12:
                break
            limit=supervisor.begin(index)
            with tempfile.TemporaryDirectory(prefix="fusion-supervisor-") as tmp:
                repo=Path(tmp)/"repo"
                repo.mkdir()
                materialize(trial.snapshot.files,repo)
                git(repo,"init","-q","--initial-branch=wip/supervisor")
                git(repo,"add","--",*trial.snapshot.paths)
                git(repo,"-c","user.name=Fusion Synthetic Fixture","-c","user.email=fixture@example.invalid",
                    "commit","-qm","Matched supervisor fixture")
                snap=capture(repo,list(trial.snapshot.paths),sorted(trial.snapshot.editable))
                if fingerprint(snap.files)!=trial.manifest()["baseline"]:
                    raise Refused("supervisor_fixture_mismatch")
                result=controller_run(repo,snap,trial.spec.objective,cases(trial.spec,seed_for(seed,trial.spec.id)),
                     output/f"trial-{index:03}",arm=trial.arm,runtime=(SupervisedRuntime(supervisor.complete,lambda:supervisor.contacts)
                         if supervisor.live else ScriptedRuntime(supervisor.complete)),
                     checker=lambda workspace,timeout:supervisor.checker(workspace,timeout,run_tests_feedback),
                     probe=run_benchmark_probe,compare=lambda v,a:compare(trial.spec,v,a),
                     limits=Limits(requests=limit,context_bytes=CONTEXT_CAP))
            reserved=supervisor.finish(result)
            rows.append({"trial":index,"task":trial.spec.id,"arm":trial.arm,"reserved":reserved,**result})
    finally:
        summary={"classification":("LIVE_MATCHED_SYNTHETIC_REPOSITORY_REVIEW_ONLY" if supervisor.live else CLASSIFICATION),"planned":len(trials),"attempted":len(rows),
                 "accepted":sum(r["state"]=="REVIEW_REQUIRED" for r in rows),
                 "independent_passed":sum(r["independent_passed"] for r in rows),
                 "independent_tests":sum(r["independent_tests"] for r in rows),
                 "mock_contacts":supervisor.contacts,"reservations":supervisor.gateway.budget.calls,
                 "simulated_reserved_micro_usd":supervisor.gateway.budget.reserved,
                 "extra_per_arm":supervisor.extra,"paid_requests":0,"terminal":supervisor.terminal,
                 "provider_hard_cap_confirmed":False}
        if supervisor.live:
            summary.update(provider_contact_attempts_recorded=summary.pop("mock_contacts"),
                           reserved_micro_usd=summary.pop("simulated_reserved_micro_usd"),
                           measured_provider_spend_usd=None)
            summary.pop("paid_requests")
        try:
            summary["arms"]=arm_metrics(supervisor.root,rows,trials)
        except Exception:
            summary["arms"]=None
            summary["terminal"]=True
        record(output/"outcome.json",{**summary,"rows":rows})
    return summary


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--seed",required=True,type=int)
    parser.add_argument("--pairs",type=int,default=4)
    args=parser.parse_args()
    result=rehearsal(args.output,args.seed,args.pairs)
    print(json.dumps(result,sort_keys=True))
    if result["accepted"]!=result["planned"] or result["terminal"]:
        raise SystemExit(1)
