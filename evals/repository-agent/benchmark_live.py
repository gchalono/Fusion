"""Single explicit authorization for the ten-task live benchmark.

Prepare and preflight never contact the provider. Sign one immutable suite
manifest, then claim once; one global reservation gateway covers all tasks.
The prior v1 and batch-v2 ledgers are read-only. No automatic paid retries
after transport errors, no credential access from candidate sandboxes.

FNXC:RepositoryBenchmark 2026-12-18-22:29:
A successful one-fixture run is not enough. Test ten unseen synthetic repairs
under one bounded approval and report independent acceptance separately.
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
import batch_repair
import benchmark_suite as suite
from benchmark_tasks import TASKS, TASK_BY_ID, cases
from model_adapter import MAX_INPUT, unique_json
from repository_agent import Refused, canonical, digest, git, private_new
from sandbox import run_tests_feedback, run_benchmark_probe

legacy = batch_live.legacy
MODEL, URL = batch_live.MODEL, batch_live.URL
RUN_ID = "repository-benchmark-ten-v1"
MAX_CALLS = len(TASKS) * batch_repair.ROUNDS
WORST = batch_live.WORST
CAP = MAX_CALLS * WORST
SECONDS = 1500
CONSENT = "AUTHORIZE TEN TASK BENCHMARK USD 0.79"
LAUNCH = "LAUNCH TEN TASK BENCHMARK"
CLASSIFICATION = "LIVE_AI_SYNTHETIC_REPOSITORY_BENCHMARK_NOT_EXTERNAL"


def authority(home):
    return Path(home)/"fusion-repository-benchmark-authority-v1"


def prior_exposure(home):
    total = batch_live.prior_exposure(home)
    old = legacy.private_dir(Path(home)/"fusion-repository-batch-authority-v2"/"run")
    if not ((old/"outcome.json").is_file() or (old/"incomplete.json").is_file()):
        raise Refused("previous_batch_not_terminal")
    rows = sorted(old.glob("reservation-*.json"))
    if not rows:
        raise Refused("previous_batch_reservations_missing")
    for n, path in enumerate(rows, 1):
        row = legacy.read_private(path)
        if row["attempt"] != n or row["reserved_micro_usd"] != batch_live.WORST:
            raise Refused("previous_batch_reservation_invalid")
        total += row["reserved_micro_usd"]
    if total + CAP > 2000000:
        raise Refused("aggregate_spend_cap")
    return total


def policy():
    return legacy.Policy("OpenAI", MODEL, URL, ("api.openai.com",), MAX_CALLS, CAP,
             legacy.INPUT_RATE, legacy.OUTPUT_RATE, legacy.INPUT_BOUND,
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
    return {"schema":"fusion-live-v1","kind":"repository-benchmark-ten-v1","test_double":False,
            "run_id":RUN_ID,"authority_path":str(root),"credential_file":str(key),
            "operator_public_sha256":digest(pub.read_bytes()),"implementation":legacy.implementation(),
            "plan_sha256":digest(canonical(seeds)),"tasks":[task_manifest(s,seeds[s.id]) for s in TASKS],
            "model":MODEL,"destination":URL,"max_requests":MAX_CALLS,"max_output_tokens":batch_repair.MAX_OUTPUT,
            "max_input_tokens_reserved":legacy.INPUT_BOUND,"max_run_seconds":SECONDS,"max_request_seconds":60,
            "reserved_per_call_micro_usd":WORST,"internal_cap_micro_usd":CAP,
            "prior_reserved_micro_usd":prior_exposure(root.parent),
            "model_verification_reference":model_ref,"price_verification_reference":price_ref,
            "provider_hard_cap_confirmed":False,"no_transport_retry":True,"only_review_patch":True,
            "protocol_sha256":digest(canonical({"system":batch_repair.SYSTEM,"tools":batch_repair.TOOLS}))}


def prepare(root, model_ref, price_ref):
    if not legacy.reference_ok(model_ref) or not legacy.reference_ok(price_ref):
        raise Refused("verification_references_required")
    if git(legacy.ROOT.parent.parent,"status","--porcelain") or time.time()+legacy.VALIDITY >= legacy.DEPRECATION_CUTOFF:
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
    if (doc != expected or doc["expires_at"]-doc["issued_at"] > legacy.VALIDITY
            or doc["expires_at"] > legacy.DEPRECATION_CUTOFF or CAP > 790000):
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


def validate_request(raw, manifest, task_id, round_number):
    if type(raw) is not bytes or len(raw) > MAX_INPUT or type(round_number) is not int or not 1 <= round_number <= batch_repair.ROUNDS:
        raise Refused("benchmark_request_bound")
    req = unique_json(raw)
    if (canonical(req)!=raw or set(req)!={"model","messages","tools","tool_choice","parallel_tool_calls","stream","store","max_tokens"}
            or req["model"]!=MODEL or req["tools"]!=batch_repair.TOOLS
            or req["max_tokens"]!=batch_repair.MAX_OUTPUT or req["tool_choice"]!="required"
            or req["parallel_tool_calls"] is not False or req["stream"] is not False or req["store"] is not False
            or len(req["messages"])!=2 or req["messages"][0]!={"role":"system","content":batch_repair.SYSTEM}
            or set(req["messages"][1])!={"role","content"} or req["messages"][1]["role"]!="user"):
        raise Refused("benchmark_request_shape")
    state = unique_json(req["messages"][1]["content"])
    if (manifest["task_id"]!=task_id or set(state)!={"objective","files","editable","test_feedback","remaining_rounds"}
            or digest(state["objective"].encode())!=manifest["objective_sha256"]
            or state["editable"]!=manifest["editable"] or set(state["files"])!=set(manifest["source"])
            or state["remaining_rounds"]!=batch_repair.ROUNDS-round_number+1):
        raise Refused("benchmark_request_scope")
    for path, value in state["files"].items():
        if (round_number==1 or path not in manifest["editable"]) and digest(value.encode())!=manifest["source"][path]:
            raise Refused("benchmark_readonly_source_changed")
    return req


def worker():
    try:
        msg = unique_json(sys.stdin.buffer.read(100000))
        if ctypes.CDLL(None).prctl(1,signal.SIGKILL)!=0 or os.getppid()!=msg["parent_pid"]:
            raise Refused("worker_parent_gone")
        root = authority(Path.home())
        doc = verify(root,claimed=True)
        attempt, task_id, round_number = msg["attempt"],msg["task_id"],msg["round"]
        raw = base64.b64decode(msg["raw"],validate=True)
        if type(attempt) is not int or not 1<=attempt<=MAX_CALLS or type(round_number) is not int:
            raise Refused("benchmark_request_bound")
        manifest = next(t for t in doc["tasks"] if t["task_id"]==task_id)
        validate_request(raw,manifest,task_id,round_number)
        out = root/"run"
        if len(list(out.glob("reservation-*.json"))) != attempt:
            raise Refused("benchmark_reservation_sequence")
        res = legacy.read_private(out/f"reservation-{attempt:04}.json")
        if res["attempt"]!=attempt or res["reserved_micro_usd"]!=WORST or res["request_sha256"]!=digest(raw):
            raise Refused("benchmark_reservation_mismatch")
        contacts = [legacy.read_private(out/f"contact-{n:04}.json") for n in range(1,attempt)]
        # One request per signed reservation and sequential rounds per task.
        counts = sum(c["task_id"]==task_id for c in contacts)
        if counts+1!=round_number or any(c["task_id"] not in TASK_BY_ID for c in contacts):
            raise Refused("benchmark_contact_sequence")
        if contacts and list(TASK_BY_ID).index(task_id)<list(TASK_BY_ID).index(contacts[-1]["task_id"]):
            raise Refused("benchmark_task_order")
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
    # Confirm both failing baselines and successful independent acceptance in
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
        control = suite.run_offline(Path(tmp)/"controls", seed=0,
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
                 "raw":base64.b64encode(raw).decode(),"parent_pid":os.getpid()}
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
        validate_request(raw,next(t for t in doc["tasks"] if t["task_id"]==active_task),active_task,round_number)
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
            manifest=next(t for t in doc["tasks"] if t["task_id"]==spec.id)
            before_calls=gateway.budget.calls
            result=suite.attempt(spec,root=out/spec.id,seed=seeds[spec.id],model=MODEL,
                       dispatch=dispatch,checker=run_tests_feedback,probe=run_benchmark_probe,
                       classification="LIVE_REPOSITORY_LOCAL_REVIEW_ONLY",expected=manifest)
            results.append({**result,"reserved_requests":gateway.budget.calls-before_calls})
            print(f"{spec.id}: {result['state']} {result['independent_passed']}/{result['independent_tests']}",flush=True)
    finally:
        summary={"classification":CLASSIFICATION,"tasks_planned":len(TASKS),"tasks_attempted":len(results),
                 "local_passed":sum(r["local_passed"] for r in results),
                 "independent_accepted":sum(r["state"]=="REVIEW_REQUIRED" for r in results),
                 "independent_passed":sum(r["independent_passed"] for r in results),
                 "independent_tests_planned":sum(len(cases(spec,seeds[spec.id])) for spec in TASKS),
                 "reserved_model_requests":gateway.budget.calls,
                 "provider_contacts_recorded":len(list(out.glob("contact-*.json"))),
                 "reserved_micro_usd":gateway.budget.reserved,"measured_provider_spend_usd":None,
                 "terminal_transport":terminal or gateway.budget.failed,
                 "unattempted_tasks":[spec.id for spec in TASKS if spec.id not in {r["task_id"] for r in results}],
                 "results":results}
        legacy.record(out/"outcome.json",summary)
        print(json.dumps(summary),flush=True)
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
            print("Ten failing baselines and ten isolated scripted positive controls verified; ready for separate launch.",flush=True)
            if args.command=="launch":
                if input("Type "+LAUNCH+": ")!=LAUNCH:
                    raise Refused("operator_declined")
                execute(root,doc)
    except (Refused,ValueError,OSError,subprocess.SubprocessError,legacy.Blocked):
        parser.exit(1,"BENCHMARK_REFUSED: inspect private evidence; no automatic paid retry\n")


if __name__=="__main__":
    main()
