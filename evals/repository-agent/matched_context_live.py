"""One-use, separately signed live worker for the matched-context experiment.

FNXC:AdaptiveSupervisor 2026-12-20-19:56:
The operator verifies model access and prices, supplies a cumulative ceiling,
and signs the exact plan outside this program. The worker alone may read the
existing credential, after verifying claim, plan, durable reservation, and
reconstructed wire bytes. No automatic signing, retry, or deployment.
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

import benchmark_luna_fifty as predecessor
from model_adapter import unique_json
from repository_agent import Refused, canonical, digest, git
from repository_live import (private_dir, private_file, read_private, record, implementation,
    signed_document, reference_ok)
from gateway import HTTPSForwarder, Policy
from luna_adaptive_protocol import MODEL, INPUT_BOUND, MAX_OUTPUT
from matched_context_benchmark import EXTRA_PER_ARM, WORST, INPUT_RATE, OUTPUT_RATE, CONTEXT_CAP
from matched_context_supervisor import Supervisor, trials_for, validate_contact, rehearsal, run_trials

RUN_ID="repository-matched-context-luna-v1"
URL="https://api.openai.com/v1/chat/completions"
PAIRS=50
MAX_CALLS=2*PAIRS+2*EXTRA_PER_ARM
CAP=MAX_CALLS*WORST
SECONDS=5400
VALIDITY=86400
ROOT=Path(__file__).resolve().parents[2]


def authority(home):
    return Path(home)/"fusion-repository-matched-context-authority-v1"


def previous_reserved(home):
    # Reuse the historic cumulative-accounting check without modifying old
    # authorizations, then account for every reservation of its successor.
    total=predecessor.prior_exposure(home)
    old=private_dir(predecessor.authority(home)/"run")
    result=read_private(old/"outcome.json")
    rows=sorted(old.glob("reservation-*.json"))
    contacts=sorted(old.glob("contact-*.json"))
    if (not rows or result.get("classification")!=predecessor.CLASSIFICATION
            or result.get("tasks_planned")!=len(predecessor.TASKS)
            or result.get("tasks_attempted")!=len(predecessor.TASKS)
            or result.get("unattempted_tasks")!=[] or result.get("terminal_transport") is not False
            or result.get("reserved_model_requests")!=len(rows)
            or result.get("reserved_micro_usd")!=len(rows)*predecessor.WORST
            or result.get("provider_contacts_recorded")!=len(contacts)
            or len(rows)!=len(contacts) or len(rows)>predecessor.MAX_CALLS):
        raise Refused("matched_predecessor_inconsistent")
    for n,path in enumerate(rows,1):
        r=read_private(path)
        c=read_private(contacts[n-1])
        if (r["attempt"]!=n or c["attempt"]!=n or r["reserved_micro_usd"]!=predecessor.WORST
                or c["request_sha256"]!=r["request_sha256"]):
            raise Refused("matched_predecessor_receipt")
        total+=r["reserved_micro_usd"]
    if total>predecessor.AGGREGATE_CAP:
        raise Refused("matched_predecessor_cap")
    return total


def seed_at(root):
    obj=read_private(root/"cohort.json")
    if type(obj) is not dict or set(obj)!={"seed"} or type(obj["seed"]) is not int or not 0<=obj["seed"]<2**128:
        raise Refused("matched_private_plan")
    return obj["seed"]


def binding(root, ceiling, model_ref, price_ref):
    root=private_dir(root)
    if root!=authority(root.parent) or git(ROOT,"status","--porcelain"):
        raise Refused("matched_clean_fixed_authority_required")
    if not reference_ok(model_ref) or not reference_ok(price_ref):
        raise Refused("matched_verification_references")
    prior=previous_reserved(root.parent)
    if type(ceiling) is not int or ceiling<prior+CAP:
        raise Refused("matched_cumulative_ceiling")
    signer=private_dir(root.parent/"fusion-first-live-authority")
    pub=private_file(signer/"operator.pub")
    credential=private_file(signer/"provider-key")
    seed=seed_at(root)
    manifest=[t.manifest() for t in trials_for(seed,PAIRS)]
    # Only the digest of the private plan is signed; the worker reconstructs the
    # entire ordered manifest from the trusted source and seed on every call.
    return {"schema":"fusion-live-v1","kind":RUN_ID,"test_double":False,"run_id":RUN_ID,
            "authority_path":str(root),"credential_file":str(credential),
            "operator_public_sha256":digest(pub.read_bytes()),
            "implementation_sha256":digest(canonical(implementation())),
            "plan_sha256":digest(canonical(manifest)),"pairs":PAIRS,"model":MODEL,"destination":URL,
            "context_bytes":CONTEXT_CAP,"max_requests":MAX_CALLS,"extra_per_arm":EXTRA_PER_ARM,
            "max_input_tokens_reserved":INPUT_BOUND,"max_output_tokens":MAX_OUTPUT,
            "max_run_seconds":SECONDS,"max_request_seconds":60,
            "input_reservation_rate_micro_per_million":INPUT_RATE,
            "output_reservation_rate_micro_per_million":OUTPUT_RATE,
            "reserved_per_call_micro_usd":WORST,"internal_cap_micro_usd":CAP,
            "prior_reserved_micro_usd":prior,"aggregate_reservation_cap_micro_usd":ceiling,
            "model_verification_reference":model_ref,"price_verification_reference":price_ref,
            "accept_no_provider_hard_cap":True,"no_transport_retry":True,"review_only":True}


def prepare(root,ceiling,model_ref,price_ref):
    # Validate prerequisites before making a new one-use directory.
    if type(ceiling) is not int or ceiling<previous_reserved(root.parent)+CAP:
        raise Refused("matched_cumulative_ceiling")
    if not reference_ok(model_ref) or not reference_ok(price_ref) or git(ROOT,"status","--porcelain"):
        raise Refused("matched_preparation_refused")
    root.mkdir(mode=0o700)
    record(root/"cohort.json",{"seed":secrets.randbits(128)})
    doc=binding(root,ceiling,model_ref,price_ref)
    now=time.time()
    doc.update(issued_at=now,expires_at=now+VALIDITY,nonce=secrets.token_hex(24))
    record(root/"unsigned-payload.json",doc)
    return doc


def verify(root,claimed=False,preflight=False):
    root=private_dir(root)
    pub=private_file(private_dir(root.parent/"fusion-first-live-authority")/"operator.pub")
    doc=signed_document(root/"authorization.json",pub)
    expected=binding(root,doc["aggregate_reservation_cap_micro_usd"],
                     doc["model_verification_reference"],doc["price_verification_reference"])
    expected.update({k:doc[k] for k in ("issued_at","expires_at","nonce")})
    if (doc!=expected or doc!=read_private(root/"unsigned-payload.json")
            or not 0<doc["expires_at"]-doc["issued_at"]<=VALIDITY):
        raise Refused("matched_signed_binding_mismatch")
    if preflight or claimed:
        proof=read_private(root/"preflight.json")
        if proof!={"authorization":digest(canonical(doc)),"pairs":PAIRS,"accepted":2*PAIRS,
                   "independent_passed_all":True,"provider_contacts":0}:
            raise Refused("matched_preflight_required")
    if claimed:
        claim=read_private(root/"claim.json")
        if (claim.get("authorization")!=digest(canonical(doc)) or claim.get("run_id")!=RUN_ID
                or not doc["issued_at"]<=claim["started_at"]<=time.time()<claim["deadline"]<=doc["expires_at"]
                or claim["deadline"]-claim["started_at"]!=SECONDS):
            raise Refused("matched_claim_mismatch")
        private_dir(root/"run"/"ledger")
    elif ((root/"claim.json").exists() or (root/"run").exists()
            or doc["expires_at"]<=time.time()+SECONDS):
        raise Refused("matched_authority_used_or_expiring")
    return doc


def preflight(root,doc):
    # The full paired control exercises the actual isolated tests, with a
    # different seed from live cases. It never contacts the provider.
    with tempfile.TemporaryDirectory(prefix="fusion-matched-preflight-") as tmp:
        result=rehearsal(Path(tmp)/"control",0,PAIRS)
    if (result["planned"]!=2*PAIRS or result["accepted"]!=2*PAIRS or result["terminal"]
            or result["independent_passed"]!=result["independent_tests"] or result["paid_requests"]):
        raise Refused("matched_preflight_controls_failed")
    if verify(root)!=doc:
        raise Refused("matched_preflight_authority_changed")
    record(root/"preflight.json",{"authorization":digest(canonical(doc)),"pairs":PAIRS,
                                "accepted":2*PAIRS,"independent_passed_all":True,"provider_contacts":0})


def policy():
    return Policy("OpenAI",MODEL,URL,("api.openai.com",),MAX_CALLS,CAP,
                  INPUT_RATE,OUTPUT_RATE,INPUT_BOUND,MAX_OUTPUT,MAX_OUTPUT)


def worker():
    try:
        msg=unique_json(sys.stdin.buffer.read(100000))
        if (type(msg) is not dict or set(msg)!={"parent_pid","trial","round","attempt","raw"}
                or ctypes.CDLL(None).prctl(1,signal.SIGKILL)!=0 or os.getppid()!=msg["parent_pid"]):
            raise Refused("matched_worker_parent")
        root=authority(Path.home())
        doc=verify(root,claimed=True)
        trials=trials_for(seed_at(root),PAIRS)
        raw=base64.b64decode(msg["raw"],validate=True)
        ledger=root/"run"/"ledger"
        receipt=validate_contact(ledger,trials,msg["trial"],msg["round"],raw,msg["attempt"],
                                 host="api.openai.com")
        # No credentials until the worker has revalidated the exact paid request.
        key=private_file(doc["credential_file"]).read_text().strip()
        if not key or len(key)>4096 or key.encode() in raw:
            raise Refused("matched_worker_credential")
        record(ledger/f"contact-{msg['attempt']:04}.json",receipt)
        status,kind,body=HTTPSForwarder(policy(),"Bearer "+key)(URL,raw)
        if key.encode() in body:
            raise Refused("matched_worker_credential_reflection")
        print(json.dumps({"status":status,"kind":kind,"body":base64.b64encode(body).decode()}))
    except Exception:
        print('{"error":"matched_worker_refused"}')


class LiveSupervisor(Supervisor):
    live=True

    def __init__(self,root,doc):
        self.authority=root
        self.doc=doc
        if verify(root,claimed=True)!=doc:
            raise Refused("matched_supervisor_binding")
        deadline=read_private(root/"claim.json")["deadline"]
        super().__init__(root/"run"/"ledger",trials_for(seed_at(root),PAIRS),None,
                         seconds=deadline-time.time())

    def make_policy(self,max_calls):
        if max_calls!=MAX_CALLS:
            raise Refused("matched_live_policy")
        return policy()

    def _transport(self,url,raw):
        self.active()
        if url!=URL or self.pending is None or raw!=self.pending[1]:
            raise Refused("matched_live_wire")
        attempt=self.gateway.budget.calls
        msg={"parent_pid":os.getpid(),"trial":self.index,"round":self.pending[0],
             "attempt":attempt,"raw":base64.b64encode(raw).decode()}
        env={"PATH":os.defpath,"HOME":str(self.authority.parent),"PYTHONDONTWRITEBYTECODE":"1"}
        for name in ("HTTPS_PROXY","HTTP_PROXY","NO_PROXY","https_proxy","http_proxy","no_proxy",
                     "SSL_CERT_FILE","SSL_CERT_DIR"):
            if name in os.environ:
                env[name]=os.environ[name]
        try:
            p=subprocess.run([sys.executable,"-B",str(Path(__file__).resolve()),"--worker"],
                 input=canonical(msg),capture_output=True,env=env,timeout=self.timeout,check=True)
            reply=unique_json(p.stdout)
            if set(reply)!={"status","kind","body"}:
                raise Refused("matched_worker_refused")
            return reply["status"],reply["kind"],base64.b64decode(reply["body"],validate=True)
        except Exception:
            raise OSError("provider_transport_failed") from None
        finally:
            # A durable contact is a possible charge, not confirmed billing.
            self.contacts=len(list(self.root.glob("contact-*.json")))


def launch(root,doc):
    if verify(root,preflight=True)!=doc:
        raise Refused("matched_launch_binding")
    start=time.time()
    record(root/"claim.json",{"run_id":RUN_ID,"authorization":digest(canonical(doc)),
                              "started_at":start,"deadline":start+SECONDS})
    # Claim is consumed even if the process fails after this point.
    out=root/"run"
    out.mkdir(mode=0o700)
    (out/"ledger").mkdir(mode=0o700)
    sup=LiveSupervisor(root,doc)
    return run_trials(out,seed_at(root),sup.trials,sup)


def main():
    if sys.argv[1:]==["--worker"]:
        worker()
        return
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command",choices=("prepare","preflight","launch"))
    parser.add_argument("--ceiling-micro-usd",type=int)
    parser.add_argument("--model-reference")
    parser.add_argument("--price-reference")
    args=parser.parse_args()
    root=authority(Path.home())
    os.umask(0o077)
    try:
        if args.command=="prepare":
            doc=prepare(root,args.ceiling_micro_usd,args.model_reference,args.price_reference)
            print(json.dumps({"state":"UNSIGNED_NO_LIVE_AUTHORITY","prior_reserved_micro_usd":doc["prior_reserved_micro_usd"],
                              "new_internal_cap_micro_usd":CAP,"aggregate_ceiling_micro_usd":doc["aggregate_reservation_cap_micro_usd"]}))
        elif args.command=="preflight":
            preflight(root,verify(root))
            print('{"state":"OFFLINE_PREFLIGHT_PASSED"}')
        else:
            doc=verify(root,preflight=True)
            consent=f"LAUNCH {RUN_ID} CAP {CAP} CUMULATIVE {doc['aggregate_reservation_cap_micro_usd']}"
            if not sys.stdin.isatty() or input(f"Type {consent}: ")!=consent:
                raise Refused("matched_launch_not_confirmed")
            print(json.dumps(launch(root,doc),sort_keys=True))
    except Exception:
        print('{"state":"MATCHED_LIVE_REFUSED"}')
        raise SystemExit(1)


if __name__=="__main__":
    main()
