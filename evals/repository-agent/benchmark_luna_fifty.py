"""GPT-6 Luna full fifty-task comparison with the v2 task cohort.

FNXC:RepositoryBenchmark 2026-12-20-00:34:
Separate, one-use benchmark; retain every earlier result and authority.
The existing Chat Completions function-tool protocol uses reasoning none.
The benchmark must not launch without fresh model-access/price verification
and operator consent, and it remains within the aggregate reservation cap.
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

import batch_live
import benchmark_luna_live as previous
import benchmark_v2 as v2
from types import SimpleNamespace
from feedback_controller import public_catalog, normalize_feedback, COUNT_FIELDS
import batch_repair
import benchmark_suite as suite
from benchmark_tasks import cases
from model_adapter import MAX_INPUT, unique_json
from repository_agent import Refused, canonical, digest, git, private_new
from sandbox import run_tests_feedback, run_benchmark_probe

legacy = batch_live.legacy
MODEL, URL = "gpt-6-luna", batch_live.URL
TASKS = tuple(previous.previous.TASKS)
TASK_BY_ID = {spec.id:spec for spec in TASKS}
RUN_ID = "repository-benchmark-luna-fifty-v1"
EXTRA_ROUNDS = 4
MAX_CALLS = len(TASKS) + EXTRA_ROUNDS
# Double the documented standard Luna prices for the internal reservation.
INPUT_RATE = 200000
OUTPUT_RATE = 1000000
WORST = (legacy.INPUT_BOUND*INPUT_RATE + batch_repair.MAX_OUTPUT*OUTPUT_RATE + 999999)//1000000
CAP = MAX_CALLS * WORST
AGGREGATE_CAP = 2380000
SECONDS = 5400
CONSENT = "AUTHORIZE LUNA FIFTY USD 0.399546 CUMULATIVE USD 2.38"
LAUNCH = "LAUNCH LUNA FIFTY"
CLASSIFICATION = "LIVE_AI_SYNTHETIC_REPOSITORY_LUNA_FIFTY_NOT_EXTERNAL"


def authority(home):
    return Path(home)/"fusion-repository-luna-fifty-authority-v1"


def prior_exposure(home):
    total = previous.prior_exposure(home)
    old = legacy.private_dir(previous.authority(home)/"run")
    outcome = legacy.read_private(old/"outcome.json")
    rows = sorted(old.glob("reservation-*.json"))
    if (not rows or outcome.get("classification") != previous.CLASSIFICATION
            or outcome.get("tasks_planned") != len(previous.TASKS)
            or outcome.get("tasks_attempted") != len(previous.TASKS)
            or outcome.get("unattempted_tasks") != []
            or outcome.get("terminal_transport") is not False
            or outcome.get("reserved_model_requests") != len(rows)
            or outcome.get("reserved_micro_usd") != len(rows)*previous.WORST
            or outcome.get("provider_contacts_recorded") != len(list(old.glob("contact-*.json")))):
        raise Refused("previous_benchmark_not_terminal_or_inconsistent")
    for n,path in enumerate(rows,1):
        row = legacy.read_private(path)
        if row["attempt"] != n or row["reserved_micro_usd"] != previous.WORST:
            raise Refused("previous_benchmark_reservation_invalid")
        total += row["reserved_micro_usd"]
    if not 0<=total<=AGGREGATE_CAP-CAP:
        raise Refused("aggregate_spend_cap")
    return total


def policy():
    return legacy.Policy("OpenAI", MODEL, URL, ("api.openai.com",), MAX_CALLS, CAP,
             INPUT_RATE, OUTPUT_RATE, legacy.INPUT_BOUND,
             batch_repair.MAX_OUTPUT, batch_repair.MAX_OUTPUT)


def task_manifest(spec, seed):
    files = {p:digest(v.encode()) for p,v in spec.baseline.items()}
    files["tests/test_public.py"] = digest(suite.public_tests(spec).encode())
    return {"task_id":spec.id, "source":files, "source_sha256":digest(canonical(files)),
            "cases_sha256":digest(canonical(cases(spec,seed))), "editable":sorted(spec.baseline),
            "objective_sha256":digest(spec.objective.encode())}


def plan(root):
    seeds = legacy.read_private(root/"plan.json")
    if (type(seeds) is not dict or set(seeds) != set(TASK_BY_ID) or
            any(type(n) is not int or not 0 <= n < 2**128 for n in seeds.values())):
        raise Refused("benchmark_plan_shape")
    return seeds


def binding(root, model_ref, price_ref):
    root = legacy.private_dir(root)
    signer = legacy.private_dir(root.parent/"fusion-first-live-authority")
    key = legacy.private_file(signer/"provider-key")
    pub = legacy.private_file(signer/"operator.pub")
    if legacy.private_file(root/"operator.pub").read_bytes() != pub.read_bytes():
        raise Refused("operator_key_mismatch")
    seeds = plan(root)
    return {"schema":"fusion-live-v1","kind":"repository-benchmark-luna-fifty-v1","test_double":False,
            "run_id":RUN_ID,"authority_path":str(root),"credential_file":str(key),
            "operator_public_sha256":digest(pub.read_bytes()),"implementation":legacy.implementation(),
            "plan_sha256":digest(canonical(seeds)),"tasks":[task_manifest(s,seeds[s.id]) for s in TASKS],
            "model":MODEL,"reasoning_effort":"none","destination":URL,"max_requests":MAX_CALLS,"max_output_tokens":batch_repair.MAX_OUTPUT,
            "max_input_tokens_reserved":legacy.INPUT_BOUND,"max_run_seconds":SECONDS,"max_request_seconds":60,
            "reserved_per_call_micro_usd":WORST,"internal_cap_micro_usd":CAP,
            "input_reservation_rate_micro_per_million":INPUT_RATE,
            "output_reservation_rate_micro_per_million":OUTPUT_RATE,
            "prior_reserved_micro_usd":prior_exposure(root.parent),
            "aggregate_reservation_cap_micro_usd":AGGREGATE_CAP,
            "extra_repair_rounds":EXTRA_ROUNDS,"per_task_max_rounds":batch_repair.ROUNDS,
            "model_verification_reference":model_ref,"price_verification_reference":price_ref,
            "provider_hard_cap_confirmed":False,"no_transport_retry":True,"only_review_patch":True,
            "protocol_sha256":digest(canonical({"system":batch_repair.EDGE_CASE_SYSTEM,"tools":batch_repair.TOOLS,"reasoning_effort":"none","output_field":"max_completion_tokens"}))}


def prepare(root, model_ref, price_ref):
    if not legacy.reference_ok(model_ref) or not legacy.reference_ok(price_ref):
        raise Refused("verification_references_required")
    if git(legacy.ROOT.parent.parent,"status","--porcelain"):
        raise Refused("clean_current_implementation_required")
    prior_exposure(root.parent)
    signer = legacy.private_dir(root.parent/"fusion-first-live-authority")
    private = legacy.private_file(signer/"operator-private.pem")
    public = legacy.private_file(signer/"operator.pub").read_bytes()
    if root.exists():
        legacy.private_dir(root)
        if set(p.name for p in root.iterdir()) != {"operator.pub","plan.json"}:
            raise Refused("existing_authority_not_unsigned_preparation")
    else:
        root.mkdir(mode=0o700)
        private_new(root/"operator.pub",public)
        legacy.record(root/"plan.json",{spec.id:secrets.randbits(128) for spec in TASKS})
    doc = binding(root, model_ref, price_ref)
    issued = time.time()
    doc.update(issued_at=issued,expires_at=issued+legacy.VALIDITY,nonce=secrets.token_hex(24))
    with tempfile.TemporaryDirectory(prefix="fusion-benchmark-sign-") as tmp:
        msg = Path(tmp)/"message"
        private_new(msg,canonical(doc))
        try:
            sig = subprocess.run(["openssl","pkeyutl","-sign","-rawin","-inkey",str(private),"-in",str(msg)],
                                 capture_output=True,timeout=180,check=True).stdout
        except (subprocess.SubprocessError,OSError):
            raise Refused("benchmark_unsigned_preparation_preserved") from None
    if len(sig) != 64:
        raise Refused("operator_signature_failed")
    legacy.record(root/"authorization.json",{"payload":doc,"signature":sig.hex()})
    return verify(root)


def verify(root, claimed=False):
    root = legacy.private_dir(root)
    doc = legacy.signed_document(root/"authorization.json",root/"operator.pub")
    if not legacy.reference_ok(doc.get("model_verification_reference")) or not legacy.reference_ok(doc.get("price_verification_reference")):
        raise Refused("verification_references_required")
    expected = binding(root,doc["model_verification_reference"],doc["price_verification_reference"])
    expected.update({k:doc[k] for k in ("issued_at","expires_at","nonce")})
    if (doc != expected or not 0 < doc["expires_at"]-doc["issued_at"] <= legacy.VALIDITY
            or CAP > 399546):
        raise Refused("signed_benchmark_binding_mismatch")
    if claimed:
        claim = legacy.read_private(root/"claim.json")
        if (claim["run_id"] != RUN_ID or claim["authorization_sha256"] != digest(canonical(doc))
                or not doc["issued_at"] <= claim["started_at"] <= time.time() < claim["deadline"] <= doc["expires_at"]
                or claim["deadline"]-claim["started_at"] != SECONDS):
            raise Refused("benchmark_claim_invalid")
        legacy.private_dir(root/"run")
    elif (root/"claim.json").exists() or (root/"run").exists() or doc["expires_at"] < time.time()+SECONDS+30:
        raise Refused("benchmark_authority_consumed_or_expiring")
    return doc


def to_luna_request(raw):
    """Adapt only the model-specific Chat Completions envelope, before reserve."""
    if type(raw) is not bytes or len(raw) > MAX_INPUT:
        raise Refused("luna_request_bound")
    req = unique_json(raw)
    if (type(req) is not dict or canonical(req) != raw
            or set(req) != {"model","messages","tools","tool_choice","parallel_tool_calls","stream","store","max_tokens"}
            or req["model"] != MODEL or req["max_tokens"] != batch_repair.MAX_OUTPUT):
        raise Refused("luna_legacy_request_shape")
    req["max_completion_tokens"] = req.pop("max_tokens")
    req["reasoning_effort"] = "none"
    adapted = canonical(req)
    if len(adapted) > MAX_INPUT:
        raise Refused("luna_request_bound")
    return adapted


def validate_request(raw, manifest, task_id, round_number, round_limit):
    if type(raw) is not bytes or len(raw) > MAX_INPUT or type(round_number) is not int or type(round_limit) is not int or not 1 <= round_number <= round_limit <= batch_repair.ROUNDS:
        raise Refused("benchmark_request_bound")
    req = unique_json(raw)
    if (canonical(req)!=raw or set(req)!={"model","messages","tools","tool_choice","parallel_tool_calls","stream","store","max_completion_tokens","reasoning_effort"}
            or req["model"]!=MODEL or req["tools"]!=batch_repair.TOOLS
            or req["max_completion_tokens"]!=batch_repair.MAX_OUTPUT or req["reasoning_effort"]!="none" or req["tool_choice"]!="required"
            or req["parallel_tool_calls"] is not False or req["stream"] is not False or req["store"] is not False
            or len(req["messages"])!=2 or req["messages"][0]!={"role":"system","content":batch_repair.EDGE_CASE_SYSTEM}
            or set(req["messages"][1])!={"role","content"} or req["messages"][1]["role"]!="user"):
        raise Refused("benchmark_request_shape")
    state = unique_json(req["messages"][1]["content"])
    if (manifest["task_id"]!=task_id or set(state)!={"objective","files","editable","test_feedback","remaining_rounds"}
            or digest(state["objective"].encode())!=manifest["objective_sha256"]
            or state["editable"]!=manifest["editable"] or set(state["files"])!=set(manifest["source"])
            or state["remaining_rounds"]!=round_limit-round_number+1):
        raise Refused("benchmark_request_scope")
    for path, value in state["files"].items():
        if (round_number==1 or path not in manifest["editable"]) and digest(value.encode())!=manifest["source"][path]:
            raise Refused("benchmark_readonly_source_changed")
    # Reject arbitrary feedback or private-case fields. Reconstruct permitted
    # assertion metadata exclusively from the frozen public source.
    feedback = state["test_feedback"]
    if type(feedback) is not dict or set(feedback)!={"counts","failures","unidentified_failures","assertion_details"}:
        raise Refused("benchmark_feedback_shape")
    counts = feedback["counts"]
    if type(counts) is not dict or set(counts)!=COUNT_FIELDS|{"passed"} or counts["passed"] is not False:
        raise Refused("benchmark_feedback_counts")
    details = feedback["failures"]
    if type(details) is not list or any(type(d) is not dict or d.get("kind") not in ("assertion_failure","test_error") or type(d.get("test_id")) is not str for d in details):
        raise Refused("benchmark_feedback_details")
    spec = TASK_BY_ID[task_id]
    public = public_catalog(SimpleNamespace(files={"tests/test_public.py":suite.public_tests(spec).encode()},editable=set()))
    report = {k:counts[k] for k in COUNT_FIELDS}
    report.update(failure_ids=[d["test_id"] for d in details if d["kind"]=="assertion_failure"],
                  error_ids=[d["test_id"] for d in details if d["kind"]=="test_error"])
    c, normalized = normalize_feedback(report,public)
    if (not any(c[k] for k in COUNT_FIELDS-{"tests"}) or
            {k:v for k,v in feedback.items() if k!="counts"}!=normalized):
        raise Refused("benchmark_feedback_provenance")
    return req


def permitted_round_limit(previous_extra):
    if type(previous_extra) is not int or not 0<=previous_extra<=EXTRA_ROUNDS:
        raise Refused("benchmark_extra_round_budget")
    return min(batch_repair.ROUNDS,1+EXTRA_ROUNDS-previous_extra)


def validate_sequence(out, attempt, task_id, round_number, round_limit, raw):
    if len(list(out.glob("reservation-*.json"))) != attempt:
        raise Refused("benchmark_reservation_sequence")
    if len(list(out.glob("contact-*.json"))) != attempt-1:
        raise Refused("benchmark_contact_sequence")
    res = legacy.read_private(out/f"reservation-{attempt:04}.json")
    if res["attempt"]!=attempt or res["reserved_micro_usd"]!=WORST or res["request_sha256"]!=digest(raw):
        raise Refused("benchmark_reservation_mismatch")
    contacts=[legacy.read_private(out/f"contact-{n:04}.json") for n in range(1,attempt)]
    seen={}
    last=-1
    extra=0
    for n,c in enumerate(contacts,1):
        if c["attempt"]!=n or c["task_id"] not in TASK_BY_ID or type(c["round"]) is not int:
            raise Refused("benchmark_contact_sequence")
        idx=list(TASK_BY_ID).index(c["task_id"])
        count=seen.get(c["task_id"],0)+1
        if idx<last or c["round"]!=count or count>batch_repair.ROUNDS:
            raise Refused("benchmark_contact_sequence")
        seen[c["task_id"]]=count
        last=idx
        if c["task_id"]!=task_id and count>1:
            extra+=1
    if (list(TASK_BY_ID).index(task_id)<last or seen.get(task_id,0)+1!=round_number
            or permitted_round_limit(extra)!=round_limit or not 1<=round_number<=round_limit):
        raise Refused("benchmark_contact_round_budget")
    # Independently reconstruct the outgoing source from the immediately prior
    # model response: retries cannot replace editable bytes with arbitrary text.
    if round_number>1:
        prev_raw=legacy.private_file(out/f"request-{attempt-1:04}.json").read_bytes()
        if digest(prev_raw)!=contacts[-1]["request_sha256"]:
            raise Refused("benchmark_previous_request_mismatch")
        prior=unique_json(unique_json(prev_raw)["messages"][1]["content"])
        state=unique_json(unique_json(raw)["messages"][1]["content"])
        response=legacy.private_file(out/f"response-{attempt-1:04}.raw").read_bytes()
        receipt=legacy.read_private(out/f"result-{attempt-1:04}.json")
        if receipt["response"]["sha256"]!=digest(response):
            raise Refused("benchmark_previous_response_mismatch")
        expected=dict(prior["files"])
        for edit in batch_repair.parse(response,MODEL,set(TASK_BY_ID[task_id].baseline),len(prev_raw)+512):
            expected[edit["path"]]=edit["content"]
        if expected!=state["files"]:
            raise Refused("benchmark_retry_source_mismatch")


def worker():
    try:
        msg = unique_json(sys.stdin.buffer.read(100000))
        if ctypes.CDLL(None).prctl(1,signal.SIGKILL)!=0 or os.getppid()!=msg["parent_pid"]:
            raise Refused("worker_parent_gone")
        root = authority(Path.home())
        doc = verify(root,claimed=True)
        attempt, task_id, round_number, round_limit = msg["attempt"],msg["task_id"],msg["round"],msg["round_limit"]
        raw = base64.b64decode(msg["raw"],validate=True)
        if type(attempt) is not int or not 1<=attempt<=MAX_CALLS or type(round_number) is not int:
            raise Refused("benchmark_request_bound")
        manifest = next(t for t in doc["tasks"] if t["task_id"]==task_id)
        validate_request(raw,manifest,task_id,round_number,round_limit)
        out = root/"run"
        validate_sequence(out,attempt,task_id,round_number,round_limit,raw)
        legacy.record(out/f"contact-{attempt:04}.json",{"attempt":attempt,"task_id":task_id,
                       "round":round_number,"request_sha256":digest(raw)})
        key = legacy.private_file(doc["credential_file"]).read_text().strip()
        if not key or len(key)>4096 or key.encode() in raw:
            raise Refused("credential_refused")
        status,kind,body = legacy.HTTPSForwarder(policy(),"Bearer "+key)(URL,raw)
        if key.encode() in body:
            raise Refused("credential_reflected")
        print(json.dumps({"status":status,"kind":kind,"body":base64.b64encode(body).decode()}))
    except Exception:
        print('{"error":"benchmark_provider_worker_refused"}')


def preflight(root, doc):
    # FNXC:RepositoryBenchmark 2026-12-19-08:32:
    # Confirm all failing baselines and successful independent acceptance in
    # the actual sandbox before consuming one-use authority. A scripted
    # positive control is infrastructure evidence, never model performance.
    seeds = plan(root)
    for spec in TASKS:
        with tempfile.TemporaryDirectory(prefix="fusion-benchmark-preflight-") as tmp:
            repo, includes, editable = suite.fixture(spec,tmp)
            from repository_agent import capture, materialize
            snap = capture(repo,includes,editable)
            target = Path(tmp)/"test"
            target.mkdir()
            materialize(snap.files,target)
            counts = run_tests_feedback(target,12)
            if counts["tests"]!=len(spec.public_inputs) or counts["failed"]+counts["errors"]==0:
                raise Refused("benchmark_baseline_not_failing")
            if task_manifest(spec,seeds[spec.id]) not in doc["tasks"]:
                raise Refused("benchmark_manifest_changed")
    with tempfile.TemporaryDirectory(prefix="fusion-benchmark-controls-") as tmp:
        # Use a separate control seed, not the signed live plan, for the
        # authored reference-patch infrastructure checks.
        control = v2.run(Path(tmp)/"controls", seed=0, selected=list(TASK_BY_ID),
                         checker=run_tests_feedback, probe=run_benchmark_probe)
        if (control["tasks"] != len(TASKS) or control["local_passed"] != len(TASKS)
                or control["independent_accepted"] != len(TASKS)
                or control["independent_passed"] != control["independent_cases"]
                or control["paid_model_requests"] != 0):
            raise Refused("benchmark_positive_control_failed")


def invoke_worker(root, message, timeout):
    env={"PATH":os.defpath,"HOME":str(root.parent),"PYTHONDONTWRITEBYTECODE":"1"}
    for name in ("HTTPS_PROXY","HTTP_PROXY","NO_PROXY","https_proxy","http_proxy","no_proxy","SSL_CERT_FILE","SSL_CERT_DIR"):
        if name in os.environ:
            env[name]=os.environ[name]
    p=subprocess.run([sys.executable,"-B",str(Path(__file__).resolve()),"--worker"],
                     input=canonical(message),capture_output=True,env=env,timeout=timeout,check=True)
    return unique_json(p.stdout)


def execute(root, doc):
    if verify(root) != doc:
        raise Refused("preflight_changed")
    start = time.time()
    legacy.record(root/"claim.json",{"run_id":RUN_ID,"authorization_sha256":digest(canonical(doc)),
                                    "started_at":start,"deadline":start+SECONDS})
    out = root/"run"
    out.mkdir(mode=0o700)
    deadline = time.monotonic()+SECONDS
    active_task = None
    round_number = 0
    round_limit = 1
    used_extra = 0
    request_number = 0
    timeout = 60
    terminal = False
    def transport(url,raw):
        nonlocal request_number,terminal
        request_number += 1
        try:
            if url!=URL or terminal:
                raise Refused("benchmark_transport_terminal")
            msg={"attempt":request_number,"task_id":active_task,"round":round_number,
                 "round_limit":round_limit,"raw":base64.b64encode(raw).decode(),"parent_pid":os.getpid()}
            r=invoke_worker(root,msg,timeout)
            if r["status"]!=200:
                terminal=True
            return r["status"],r["kind"],base64.b64decode(r["body"],validate=True)
        except Exception:
            terminal=True
            raise OSError("benchmark_transport_refused") from None
    gateway=legacy.Gateway(policy(),legacy.PrivateRepositoryArtifacts(out),transport)
    def dispatch(raw,seconds):
        nonlocal timeout,round_number,terminal
        timeout=min(seconds,60,deadline-time.monotonic())
        if timeout<=0 or terminal:
            raise Refused("benchmark_terminal_or_expired")
        round_number+=1
        raw=to_luna_request(raw)
        validate_request(raw,next(t for t in doc["tasks"] if t["task_id"]==active_task),active_task,round_number,round_limit)
        print(f"{active_task}: repair round {round_number}",flush=True)
        # FNXC:RepositoryBenchmark 2026-12-19-08:32:
        # Preserve the failing task's result on gateway rejection. A failure
        # after reservation is terminal for the suite, not an automatic retry.
        try:
            return gateway.handle(raw)
        except legacy.Blocked:
            terminal=True
            raise Refused("benchmark_gateway_blocked") from None
    results=[]
    seeds=plan(root)
    try:
        for spec in TASKS:
            if terminal or gateway.budget.failed or deadline<=time.monotonic()+90:
                break
            active_task=spec.id
            round_number=0
            round_limit=permitted_round_limit(used_extra)
            manifest=next(t for t in doc["tasks"] if t["task_id"]==spec.id)
            before_calls=gateway.budget.calls
            result=suite.attempt(spec,root=out/spec.id,seed=seeds[spec.id],model=MODEL,
                       dispatch=dispatch,checker=run_tests_feedback,probe=run_benchmark_probe,
                       classification="LIVE_REPOSITORY_LOCAL_REVIEW_ONLY",expected=manifest,
                       system=batch_repair.EDGE_CASE_SYSTEM,round_limit=round_limit)
            reserved=gateway.budget.calls-before_calls
            used_extra+=max(0,reserved-1)
            results.append({**result,"reserved_requests":reserved,"round_limit":round_limit})
            print(f"{spec.id}: {result['state']} {result['independent_passed']}/{result['independent_tests']}",flush=True)
    finally:
        summary={"classification":CLASSIFICATION,"tasks_planned":len(TASKS),"tasks_attempted":len(results),
                 "local_passed":sum(r["local_passed"] for r in results),
                 "independent_accepted":sum(r["state"]=="REVIEW_REQUIRED" for r in results),
                 "independent_passed":sum(r["independent_passed"] for r in results),
                 "independent_tests_planned":sum(len(cases(spec,seeds[spec.id])) for spec in TASKS),
                 "reserved_model_requests":gateway.budget.calls,"extra_repair_requests":used_extra,
                 "provider_contacts_recorded":len(list(out.glob("contact-*.json"))),
                 "reserved_micro_usd":gateway.budget.reserved,"measured_provider_spend_usd":None,
                 "terminal_transport":terminal or gateway.budget.failed,
                 "unattempted_tasks":[spec.id for spec in TASKS if spec.id not in {r["task_id"] for r in results}],
                 "results":results}
        legacy.record(out/"outcome.json",summary)
        print(json.dumps({k:v for k,v in summary.items() if k!="results"}),flush=True)
    return summary


def main():
    if sys.argv[1:]==["--worker"]:
        worker()
        return
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command",choices=("status","prepare","preflight","launch"))
    args=parser.parse_args()
    os.umask(0o077)
    root=authority(Path.home())
    try:
        print(json.dumps({"run_id":RUN_ID,"model":MODEL,"tasks":len(TASKS),"max_requests":MAX_CALLS,
            "max_reserved_micro_usd":CAP,"prior_reserved_micro_usd":prior_exposure(root.parent),
            "aggregate_reservation_cap_micro_usd":AGGREGATE_CAP,
            "extra_repair_rounds":EXTRA_ROUNDS,
            "provider_hard_cap_confirmed":False}),flush=True)
        if args.command=="status":
            return
        if args.command in ("prepare","launch") and not sys.stdin.isatty():
            raise Refused("human_terminal_required")
        if args.command=="prepare":
            model_ref=input("Exact model access verification reference: ").strip()
            price_ref=input("Current price verification reference: ").strip()
            if input("Type "+CONSENT+": ")!=CONSENT:
                raise Refused("operator_declined")
            prepare(root,model_ref,price_ref)
            print("Authority signed. Run preflight and launch separately.")
        else:
            doc=verify(root)
            preflight(root,doc)
            print("Fifty failing baselines and fifty isolated scripted positive controls verified; ready for separate launch.",flush=True)
            if args.command=="launch":
                if input("Type "+LAUNCH+": ")!=LAUNCH:
                    raise Refused("operator_declined")
                execute(root,doc)
    except (Refused,ValueError,OSError,subprocess.SubprocessError,legacy.Blocked):
        parser.exit(1,"BENCHMARK_REFUSED: inspect private evidence; no automatic paid retry\n")


if __name__=="__main__":
    main()
