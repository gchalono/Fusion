"""Opt-in native Fusion repository agent; explicit signed budget, review only.

FNXC:ExternalAgent 2026-12-20-12:24:
General external tasks use the actual Pi tool loop, a disposable source export,
the existing isolated execution and reservation gateway, and a fresh verifier.
The benchmark-specific authorities and code remain unchanged.
"""
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time

from external_workspace import clone, snapshot, inventory, materialize, manifest, review, seed_context, repository_url, shell_git
from model_adapter import unique_json
from repository_agent import Refused, canonical, digest, git, private_new
from repository_live import PrivateRepositoryArtifacts, private_dir, private_file, read_private, record, signed_document, reference_ok
import matched_context_live as historical
from gateway import Gateway, Policy, HTTPSForwarder, Blocked, validate_response, length_truncated
from execution import run_command, runtime_mounts, coding_command
from isolation import inference_socket

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
MODEL="gpt-6-luna"
URL="https://api.openai.com/v1/chat/completions"
WIRE_BYTES=32000
INPUT_BOUND=WIRE_BYTES+512
OUTPUT=2048
INPUT_RATE=200000
OUTPUT_RATE=1000000
WORST=(INPUT_BOUND*INPUT_RATE+OUTPUT*OUTPUT_RATE+999999)//1000000
SECONDS=300
REQUEST_TIMEOUT=55
MAX_CALLS=20
VALIDITY=86400
RUN_ROOT="fusion-external-agent-v1"

def store(home):
    p=Path(home).absolute()/RUN_ROOT
    if not p.exists():
        p.mkdir(mode=0o700)
    return private_dir(p)

def signer(home):
    return private_dir(Path(home)/"fusion-first-live-authority")

def root_check(root):
    root=private_dir(root)
    if root.parent.name!=RUN_ROOT or not re.fullmatch(r"run-[0-9a-f]{16}",root.name):
        raise Refused("external_authority_path")
    private_dir(root.parent)
    return root

def historical_exposure(home):
    total=historical.previous_reserved(home)
    old=private_dir(historical.authority(home)/"run")
    ledger=private_dir(old/"ledger")
    result=read_private(old/"outcome.json")
    rows=sorted(ledger.glob("reservation-*.json"))
    contacts=sorted(ledger.glob("contact-*.json"))
    if (result.get("classification")!="LIVE_MATCHED_SYNTHETIC_REPOSITORY_REVIEW_ONLY"
            or result.get("terminal") is not False or result.get("attempted")!=100
            or result.get("reservations")!=len(rows) or result.get("provider_contact_attempts_recorded")!=len(contacts)
            or result.get("reserved_micro_usd")!=len(rows)*historical.WORST or len(rows)!=len(contacts)):
        raise Refused("external_history_unreconciled")
    for n,(r,c) in enumerate(zip(rows,contacts),1):
        row,contact=read_private(r),read_private(c)
        if (row.get("attempt")!=n or contact.get("attempt")!=n
            or row.get("request_sha256")!=contact.get("request_sha256")
            or row.get("reserved_micro_usd")!=historical.WORST):
            raise Refused("external_history_receipt")
    return total+result["reserved_micro_usd"]

def total_exposure(home):
    total=historical_exposure(home)
    for root in sorted(store(home).glob("run-*")):
        root_check(root)
        if not (root/"claim.json").exists():
            continue
        claim=read_private(root/"claim.json")
        doc=verify_signature(root,active_at=claim["claimed_at"])
        if claim.get("authorization")!=digest(canonical(doc)):
            raise Refused("external_prior_claim")
        ledger=root/"gateway"
        if not ledger.exists():
            continue
        private_dir(ledger)
        rows=sorted(ledger.glob("reservation-*.json"))
        if len(rows)>doc["max_calls"]:
            raise Refused("external_prior_limit")
        for n,p in enumerate(rows,1):
            row=read_private(p)
            if row.get("attempt")!=n or row.get("reserved_micro_usd")!=WORST:
                raise Refused("external_prior_reservation")
            total+=WORST
    return total

def source_binding():
    paths=[HERE/p for p in ("external_agent.py","external_agent.mts","external_workspace.py",
                         "repository_agent.py","repository_live.py","adaptive_policy.py","context_engine.py")]
    paths += [ROOT/"evals/controlled-coding"/p for p in ("execution.py","isolation.py","security_filter.py","sandbox_entry.py","live_authorization.py")]
    paths += [ROOT/"evals/planning-collector/gateway.py"]
    # Source branch may contain ignored build outputs, but no tracked changes.
    if git(ROOT,"status","--porcelain"):
        raise Refused("external_clean_source_required")
    return {"commit":git(ROOT,"rev-parse","HEAD").decode().strip(),
            "files":{str(p.relative_to(ROOT)):digest(p.read_bytes()) for p in paths}}

def runtime_binding(runtime):
    p=Path(runtime).absolute()
    if p.resolve()!=p or not (p/"node_modules/tsx/dist/loader.mjs").is_file():
        raise Refused("external_native_runtime_dependencies")
    entry=p/"packages/engine/src/agents/agent-session-helpers.ts"
    if not entry.is_file():
        raise Refused("external_native_runtime_missing")
    # The operator supplies a trusted installed Fusion checkout. Its revision
    # and native entrypoint are pinned; node_modules is trusted local runtime.
    return {"path":str(p),"commit":git(p,"rev-parse","HEAD").decode().strip(),
            "entry_sha256":digest(entry.read_bytes())}

def amount(value):
    from decimal import Decimal, InvalidOperation
    try:
        d=Decimal(value)*1000000
        if not d.is_finite() or d!=d.to_integral_value() or not 0<d<=10000000:
            raise ValueError
        return int(d)
    except (InvalidOperation,ValueError,TypeError):
        raise Refused("external_budget_amount") from None

def command(value):
    try:
        obj=json.loads(value)
        if (type(obj) is not list or not 1<=len(obj)<=16 or
            any(type(v) is not str or not v or len(v)>500 or "\x00" in v for v in obj)):
            raise ValueError
        # No shell interpolation, host shell or network is available.
        return obj
    except (ValueError,TypeError):
        raise Refused("external_command_argv_required") from None

def verify_signature(root, *, active_at=None):
    root=root_check(root)
    doc=signed_document(root/"authorization.json",private_file(signer(root.parent.parent)/"operator.pub"),active_at=active_at)
    if (doc!=read_private(root/"unsigned-payload.json") or doc.get("kind")!="fusion-external-v1"
            or doc.get("run_id")!=root.name or doc.get("model")!=MODEL or doc.get("destination")!=URL
            or doc.get("reservation_micro_usd")!=WORST or doc.get("max_calls")!=min(MAX_CALLS,doc.get("budget_micro_usd",0)//WORST)
            or doc.get("max_calls",0)<1):
        raise Refused("external_signature_binding")
    return doc

def verify_current(root,doc):
    if (doc!=verify_signature(root) or doc["implementation"]!=source_binding()
        or doc["runtime"]!=runtime_binding(doc["runtime"]["path"])
        or time.time()>doc["expires_at"] or not 0<doc["expires_at"]-doc["issued_at"]<=VALIDITY
        or digest(private_file(root/"objective.txt").read_bytes())!=doc["prompt_sha256"]
        or doc["baseline_manifest"]!=manifest(snapshot(root/"clone",doc["base_commit"]))
        or (doc["acceptance_sha256"] is not None and digest(private_file(root/"acceptance.py").read_bytes())!=doc["acceptance_sha256"])):
        raise Refused("external_signed_inputs_changed")
    return doc

def prepare(args,home):
    url=repository_url(args.repo)
    if not args.prompt.strip() or len(args.prompt.encode())>8000:
        raise Refused("external_objective_limit")
    budget,ceiling=amount(args.budget),amount(args.cumulative_ceiling)
    calls=min(MAX_CALLS,budget//WORST)
    if calls<1 or not reference_ok(args.model_reference) or not reference_ok(args.price_reference):
        raise Refused("external_budget_or_reference")
    prior=total_exposure(home)
    if prior+budget>ceiling:
        raise Refused("external_cumulative_ceiling")
    runtime=runtime_binding(args.runtime)
    implementation=source_binding()
    verifier=command(args.verify) if args.verify else None
    installer=command(args.install) if args.install else None
    if not args.acceptance_file and verifier is None:
        raise Refused("external_verifier_required")
    acceptance=None
    if args.acceptance_file:
        acceptance=Path(args.acceptance_file).read_bytes()
        if not 0<len(acceptance)<=65536:
            raise Refused("external_acceptance_limit")
    root=store(home)/("run-"+secrets.token_hex(8))
    root.mkdir(mode=0o700)
    baseline,files=clone(url,root/"clone")
    private_new(root/"objective.txt",args.prompt.encode())
    if acceptance is not None:
        private_new(root/"acceptance.py",acceptance)
    now=time.time()
    doc={"schema":"fusion-live-v1","kind":"fusion-external-v1","test_double":False,"nonce":secrets.token_hex(16),"run_id":root.name,"url":url,"base_commit":baseline,
         "baseline_manifest":manifest(files),"prompt_sha256":digest(args.prompt.encode()),
         "acceptance_sha256":None if acceptance is None else digest(acceptance),
         "verify_argv":verifier,"install_argv":installer,"model":MODEL,"destination":URL,
         "model_reference":args.model_reference,"price_reference":args.price_reference,
         "budget_micro_usd":budget,"max_calls":calls,"reservation_micro_usd":WORST,
         "prior_reserved_micro_usd":prior,"aggregate_ceiling_micro_usd":ceiling,
         "implementation":implementation,"runtime":runtime,"issued_at":now,"expires_at":now+VALIDITY,
         "review_only":True,"provider_hard_cap_confirmed":False}
    record(root/"unsigned-payload.json",doc)
    return {"state":"UNSIGNED_NO_LIVE_AUTHORITY","root":str(root),"base_commit":baseline,
            "source_files":len(files),"max_calls":calls,"max_reserved_micro_usd":calls*WORST,
            "prior_reserved_micro_usd":prior,"cumulative_ceiling_micro_usd":ceiling}

def sign(root):
    root=root_check(root)
    unsigned=private_file(root/"unsigned-payload.json")
    if (root/"authorization.json").exists():
        raise Refused("external_already_signed")
    key=private_file(signer(root.parent.parent)/"operator-private.pem")
    with tempfile.TemporaryDirectory(prefix="fusion-external-sign-") as tmp:
        signature=Path(tmp)/"signature"
        # Openssl prompts on the terminal; no passphrase argument, clipboard,
        # file, env var, or shell interpolation.
        subprocess.run(["openssl","pkeyutl","-sign","-rawin","-inkey",str(key),
                        "-in",str(unsigned),"-out",str(signature)],check=True)
        record(root/"authorization.json",{"payload":read_private(unsigned),"signature":signature.read_bytes().hex()})
    verify_current(root,verify_signature(root))
    return {"state":"SIGNED_VERIFIED"}

def isolation_preflight(root):
    with tempfile.TemporaryDirectory(prefix="fusion-external-isolation-") as d, socket.socket() as canary:
        canary.bind(("127.0.0.1",0))
        canary.listen()
        port=canary.getsockname()[1]
        report=run_command(None,Path(d),["/usr/bin/python3","-I","-B","-c",
            "import socket,sys;s=socket.socket();s.settimeout(.5);assert s.connect_ex(('127.0.0.1',int(sys.argv[1])))!=0;print('ISOLATED')",str(port)],timeout=15)
    if report["exit_code"]!=0 or b"ISOLATED" not in report["stdout"]:
        raise Refused("external_namespace_unavailable")

def normalize(raw,policy):
    # Inference socket supplies max_tokens. Convert to the exact successful
    # Luna Chat Completions dialect, never widen an allowance or enable storage.
    body=unique_json(raw)
    if (type(body) is not dict or body.get("model")!=MODEL or body.get("store",False) is not False
        or "max_completion_tokens" in body or type(body.get("max_tokens")) is not int
        or not 1<=body["max_tokens"]<=OUTPUT):
        raise Blocked("unsupported_request_shape")
    body["max_completion_tokens"]=body.pop("max_tokens")
    body.pop("temperature",None);body.pop("top_p",None)
    body["reasoning_effort"]="none";body["store"]=False
    if body.get("stream") is True:
        body["stream_options"]={"include_usage":True}
    else:
        body.pop("stream_options",None)
    out=canonical(body)
    if max(len(raw),len(out))>WIRE_BYTES:
        raise Blocked("input_byte_bound_exceeded")
    return out

def policy_for(doc):
    return Policy("OpenAI",MODEL,URL,("api.openai.com",),doc["max_calls"],
                  doc["budget_micro_usd"],INPUT_RATE,OUTPUT_RATE,INPUT_BOUND,OUTPUT,OUTPUT)

class NativeGateway(Gateway):
    def handle(self,raw):
        try:
            if self.budget.failed:
                raise Blocked("run_deadline_or_inactive")
            status,kind,response=super().handle(normalize(raw,self.policy))
            if status!=200 or length_truncated(response,kind):
                raise Blocked("provider_http_error" if status!=200 else "provider_output_truncated")
            usage=validate_response(response,kind,MODEL)
            if len(usage)!=1:
                raise Blocked("provider_usage_missing_or_ambiguous")
            p,o=usage[0].get("prompt_tokens"),usage[0].get("completion_tokens")
            if (type(p) is not int or type(o) is not int or not 0<=p<=INPUT_BOUND or not 0<=o<=OUTPUT):
                raise Blocked("usage_exceeds_reserved_bound")
            return status,kind,response
        except BaseException:
            self.budget.failed=True
            raise

def transport_worker(root,attempt):
    root=root_check(root)
    doc=verify_signature(root)
    claim=read_private(root/"claim.json")
    if (claim.get("authorization")!=digest(canonical(doc)) or time.time()>claim["deadline"]
        or not 1<=attempt<=doc["max_calls"]):
        raise Refused("external_worker_claim")
    raw=sys.stdin.buffer.read(WIRE_BYTES+1)
    if not raw or len(raw)>WIRE_BYTES:
        raise Refused("external_worker_request")
    ledger=private_dir(root/"gateway")
    receipt=read_private(ledger/f"reservation-{attempt:04}.json")
    if (receipt.get("attempt")!=attempt or receipt.get("request_sha256")!=digest(raw)
        or receipt.get("reserved_micro_usd")!=WORST or receipt.get("upstream_host")!="api.openai.com"):
        raise Refused("external_worker_reservation")
    # Atomically burn this attempt BEFORE possible contact: no replay/refund.
    record(ledger/f"contact-{attempt:04}.json",{"attempt":attempt,"request_sha256":digest(raw)})
    credential=private_file(signer(root.parent.parent)/"provider-key").read_text().strip()
    if not credential or credential.encode() in raw:
        raise Refused("external_credential_refused")
    status,kind,body=HTTPSForwarder(policy_for(doc),"Bearer "+credential)(URL,raw)
    if credential.encode() in body:
        raise Refused("external_reflected_credential")
    sys.stdout.buffer.write(canonical({"status":status,"kind":kind,"body":base64.b64encode(body).decode()}))

def launch(root):
    root=root_check(root)
    doc=verify_current(root,verify_signature(root))
    home=root.parent.parent
    lock_path=store(home)/"aggregate.lock"
    with lock_path.open("a+b") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if (root/"claim.json").exists():
            raise Refused("external_one_use_consumed")
        prior=total_exposure(home)
        if prior!=doc["prior_reserved_micro_usd"] or prior+doc["budget_micro_usd"]>doc["aggregate_ceiling_micro_usd"]:
            raise Refused("external_cumulative_ceiling")
        isolation_preflight(root)
        # The agent and the verifier get separate source copies, never .git.
        baseline=snapshot(root/"clone",doc["base_commit"])
        work=root/"workspace"
        materialize(baseline,work)
        runtime=Path(doc["runtime"]["path"])
        if doc["install_argv"]:
            report=run_command(None,work,doc["install_argv"],timeout=60)
            if report["exit_code"]!=0:
                raise Refused("external_offline_dependency_install_failed")
        # Ensure dependency installer did not change the baseline.
        if inventory(work)!=baseline:
            raise Refused("external_dependency_install_changed_source")
        objective=private_file(root/"objective.txt").read_text()
        seed=seed_context(baseline,objective,doc["base_commit"])
        payload={"objective":objective,"repository_files":sorted(baseline),
                 "initial_adaptive_context":seed,"verify_argv":doc["verify_argv"],
                 "requirements":"Plan, implement and test the objective. New files are permitted."}
        if len(canonical(payload))>18000:
            raise Refused("external_initial_context_limit")
        private_new(root/"native-prompt.txt",canonical(payload))
        claimed_at=time.time()
        record(root/"claim.json",{"authorization":digest(canonical(doc)),"claimed_at":claimed_at,"deadline":claimed_at+SECONDS})
        ledger=root/"gateway";ledger.mkdir(mode=0o700)
        token=secrets.token_hex(32)
        private_new(root/"local-token",token.encode())
        gateway=None
        def dispatch(url,raw):
            if url!=URL or time.time()>read_private(root/"claim.json")["deadline"]:
                raise OSError("run_deadline_or_inactive")
            attempt=gateway.budget.calls
            try:
                reply=subprocess.run([sys.executable,"-B",str(Path(__file__).resolve()),"worker",str(root),str(attempt)],
                           input=raw,capture_output=True,timeout=REQUEST_TIMEOUT,check=True)
                response=unique_json(reply.stdout)
                return response["status"],response["kind"],base64.b64decode(response["body"],validate=True)
            except Exception:
                raise OSError("provider_transport_failed") from None
        gateway=NativeGateway(policy_for(doc),PrivateRepositoryArtifacts(ledger,secrets=(token,)),dispatch)
        result={"state":"INCOMPLETE","model":MODEL,"base_commit":doc["base_commit"],"adaptive_context":seed["mode"],
                "provider_hard_cap_confirmed":False,"measured_provider_spend_usd":None,"failure":"agent_execution"}
        try:
            # Unix socket path is short even when an operator home is deeply nested.
            with tempfile.TemporaryDirectory(prefix="fusion-gw-") as tmp:
                socket=Path(tmp)/"sock"
                server=inference_socket(socket,gateway,token)
                thread=threading.Thread(target=server.serve_forever,daemon=True)
                thread.start()
                try:
                    cmd=[*coding_command(runtime,MODEL),str(OUTPUT),str(SECONDS-15)]
                    report=run_command(socket,work,cmd,timeout=SECONDS-5,
                        mounts=[(HERE/"external_agent.mts","/eval/coding-agent.mts"),
                                (root/"native-prompt.txt","/run/objective.txt"),(root/"local-token","/run/local-token"),
                                *runtime_mounts(runtime)])
                finally:
                    server.revoked.set();server.shutdown();server.server_close();thread.join(timeout=2)
            # Only bounded diagnostic metadata, never raw provider messages.
            result["native_exit_code"]=report["exit_code"]
            result["native_result_marker"]=b"EXTERNAL_AGENT_RESULT " in report["stdout"]
            result["native_timed_out"]=report["timed_out"]
            result["gateway_failure"]=gateway.last_failure_code
            # Fixed diagnostic codes only, never provider text or raw logs.
            errors=(("namespace","bwrap:"),("native_import","ERR_MODULE_NOT_FOUND"),
                    ("native_payload","external_payload_hook_unavailable"),
                    ("native_model_error","external_model_failed"),
                    ("native_limits","external_output_limit"),
                    ("native_deadline","external_agent_deadline"),
                    ("native_session_api","is not a function"))
            diagnostics=report["stderr"]+report["stdout"]
            result["native_diagnostic"]=[code for code,marker in errors if marker.encode() in diagnostics]
            if (report["exit_code"]!=0 or not result["native_result_marker"] or gateway.budget.failed
                or gateway.budget.calls<1):
                raise Refused("external_native_session_incomplete")
            result["failure"]="candidate_validation"
            candidate=inventory(work,tokens=(token.encode(),))
            if candidate==baseline:
                raise Refused("external_no_changes")
            result["changed_files"]=sorted(p for p in set(candidate)|set(baseline) if candidate.get(p)!=baseline.get(p))
            # Preserve review artifacts only after candidate validation. Independent
            # run uses no inference socket/token, a fresh source tree and pinned tests.
            verified=root/"verify-tree"
            materialize(candidate,verified)
            result["failure"]="verification"
            if doc["install_argv"]:
                v=run_command(None,verified,doc["install_argv"],timeout=60)
                if v["exit_code"]!=0: raise Refused("external_verifier_install_failed")
            if doc["verify_argv"]:
                v=run_command(None,verified,doc["verify_argv"],timeout=60)
                if v["exit_code"]!=0: raise Refused("external_verification_failed")
                result["declared_verification_passed"]=True
            if doc["acceptance_sha256"]:
                v=run_command(None,verified,["/usr/bin/python3","-I","-B","/eval/acceptance.py"],timeout=60,
                              mounts=[(root/"acceptance.py","/eval/acceptance.py")])
                if v["exit_code"]!=0: raise Refused("external_independent_acceptance_failed")
                result["independent_acceptance_passed"]=True
            # A command that changes the candidate cannot certify the original.
            if inventory(verified)!=candidate:
                raise Refused("external_verification_mutated_candidate")
            commit,patch=review(root/"clone",doc["base_commit"],candidate,root)
            private_new(root/"candidate.patch",patch)
            result.update(state="REVIEW_REQUIRED",failure=None,review_commit=commit,
                          candidate_sha256=digest(canonical(manifest(candidate))))
        except Exception as ex:
            if isinstance(ex,Refused):
                result["failure"]=ex.args[0]
        finally:
            result.update(reservations=gateway.budget.calls,reserved_micro_usd=gateway.budget.reserved,
                          contact_attempts=len(list(ledger.glob("contact-*.json"))),
                          cumulative_reserved_micro_usd=prior+gateway.budget.reserved)
            record(root/"outcome.json",result)
        return result

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="mode",required=True)
    p=sub.add_parser("prepare")
    for k in ("repo","prompt","budget","cumulative-ceiling","runtime","model-reference","price-reference"):
        p.add_argument("--"+k,required=True)
    p.add_argument("--verify");p.add_argument("--install");p.add_argument("--acceptance-file")
    for k in ("sign","run","preflight"):
        sub.add_parser(k).add_argument("root",type=Path)
    w=sub.add_parser("worker");w.add_argument("root",type=Path);w.add_argument("attempt",type=int)
    args=parser.parse_args()
    try:
        if args.mode=="worker":
            transport_worker(args.root,args.attempt);return
        if args.mode=="prepare": result=prepare(args,Path.home())
        elif args.mode=="sign": result=sign(args.root)
        elif args.mode=="preflight":
            verify_current(args.root,verify_signature(args.root));isolation_preflight(args.root)
            result={"state":"NATIVE_NAMESPACE_PREFLIGHT_PASSED","paid_requests":0}
        else: result=launch(args.root)
        print(json.dumps(result,sort_keys=True))
        if result["state"]=="INCOMPLETE": raise SystemExit(1)
    except (Refused,Blocked) as exc:
        print(json.dumps({"state":"REFUSED","code":exc.args[0]}))
        raise SystemExit(1)
    except Exception:
        print('{"state":"REFUSED","code":"external_infrastructure_failure"}')
        raise SystemExit(1)

if __name__=="__main__":
    main()
