"""Offline wiring tests for the GPT-6 Luna fifty-task benchmark. No network."""
import base64
import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

import benchmark_luna_fifty as live
import benchmark_suite as suite
from feedback_controller import normalize_feedback, public_catalog
from repository_agent import canonical, digest, private_new, Refused
import test_benchmark_suite as trusted
from test_benchmark_v2 import allowlist

BAD = "def solve(data):\n    return None\n"
BAD2 = "def solve(data):\n    return None  # still broken\n"


def request(spec, *, limit=3, round_number=1, changes=None):
    files={**spec.baseline,"tests/test_public.py":suite.public_tests(spec)}
    if changes:
        files.update(changes)
    snap=SimpleNamespace(files={k:v.encode() for k,v in files.items()},editable=set(spec.baseline))
    catalog=public_catalog(snap)
    counts,details=normalize_feedback({"tests":len(spec.public_inputs),"failed":1,"errors":0,
        "skipped":0,"expected_failures":0,"unexpected_successes":0,
        "failure_ids":[next(iter(catalog))],"error_ids":[]},catalog)
    counts["passed"]=False
    session=SimpleNamespace(objective=spec.objective,files=snap.files,
        snapshot=SimpleNamespace(paths=sorted(files),editable=snap.editable))
    return live.to_luna_request(live.batch_repair.request(live.MODEL,session,{"counts":counts,**details},
        round_number,system=live.batch_repair.EDGE_CASE_SYSTEM,round_limit=limit))


def reply(spec, raw, timeout, *, bad=False, bad_source=BAD):
    _,kind,body=suite.scripted_dispatch(spec)(raw,timeout)
    data=json.loads(body)
    data["model"]=live.MODEL
    if bad:
        data["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]=canonical(
            {"edits":[{"path":"solution.py","content":bad_source}]}).decode()
    return kind,canonical(data)


class LiveSuccessorTests(unittest.TestCase):
    def test_exact_new_cohort_protocol_and_budget(self):
        self.assertEqual(len(live.TASKS),50)
        self.assertEqual(tuple(live.TASK_BY_ID),tuple(live.previous.previous.TASK_BY_ID))
        self.assertEqual(live.MAX_CALLS,54)
        self.assertEqual(live.CAP,399546)
        self.assertEqual(live.policy().ceiling_micro_usd,live.CAP)
        self.assertEqual([live.permitted_round_limit(i) for i in range(5)],[3,3,3,2,1])
        for spec in live.TASKS:
            raw=request(spec)
            req=live.validate_request(raw,live.task_manifest(spec,3),spec.id,1,3)
            self.assertEqual(req["model"],"gpt-6-luna")
            self.assertEqual(req["reasoning_effort"],"none")
            self.assertEqual(req["max_completion_tokens"],4096)
            self.assertNotIn("max_tokens",req)
            self.assertFalse(req["store"])
            for key,value in (("model","gpt-4.1-mini"),("reasoning_effort","low"),("max_tokens",4096),("max_completion_tokens",4097)):
                with self.assertRaises(Refused):
                    live.validate_request(canonical({**req,key:value}),live.task_manifest(spec,3),spec.id,1,3)

    def test_adaptation_changes_only_wire_fields_and_rejects_ambiguity(self):
        final=json.loads(request(live.TASKS[0]))
        raw=dict(final)
        raw["max_tokens"]=raw.pop("max_completion_tokens")
        raw.pop("reasoning_effort")
        self.assertEqual(live.to_luna_request(canonical(raw)),canonical(final))
        for extra in ({"model":live.previous.previous.MODEL},{"max_tokens":4097},{"reasoning_effort":"none"},{"max_completion_tokens":4096}):
            with self.assertRaises(Refused):
                live.to_luna_request(canonical({**raw,**extra}))


    def test_adversarial_request_scope_and_feedback(self):
        spec,other=live.TASKS[:2]
        manifest=live.task_manifest(spec,1)
        for raw,n,limit in [(request(other),1,3),(request(spec,changes={"solution.py":BAD}),1,3),
            (request(spec,limit=1),1,3),(request(spec,limit=2,round_number=2,changes={"tests/test_public.py": "import unittest\nclass Bad(unittest.TestCase):\n    def test_fail(self): self.fail()\n"}),2,2)]:
            with self.assertRaises(Refused):
                live.validate_request(raw,manifest,spec.id,n,limit)
        for mutate in (
            lambda state:state["test_feedback"].update({"heldout":["secret"]}),
            lambda state:state["test_feedback"]["failures"][0].update({"expression":"injected"}),
            lambda state:state["test_feedback"]["counts"].update({"passed":True}),
        ):
            req=json.loads(request(spec))
            state=json.loads(req["messages"][1]["content"]); mutate(state)
            req["messages"][1]["content"]=canonical(state).decode()
            with self.assertRaises(Refused):
                live.validate_request(canonical(req),manifest,spec.id,1,3)

    def test_retry_cannot_send_arbitrary_source_or_reuse_contact(self):
        spec=live.TASKS[0]
        first=request(spec)
        _,response=reply(spec,first,60,bad=True)
        for tampered in (False,True):
            with self.subTest(tampered=tampered),tempfile.TemporaryDirectory() as tmp:
                out=Path(tmp)
                second=request(spec,round_number=2,changes={"solution.py":BAD if not tampered else "def solve(data): return 42\n"})
                for n,raw in enumerate((first,second),1):
                    private_new(out/f"reservation-{n:04}.json",canonical({"attempt":n,
                        "reserved_micro_usd":live.WORST,"request_sha256":digest(raw)}))
                private_new(out/"contact-0001.json",canonical({"attempt":1,"task_id":spec.id,
                    "round":1,"request_sha256":digest(first)}))
                private_new(out/"request-0001.json",first)
                private_new(out/"response-0001.raw",response)
                private_new(out/"result-0001.json",canonical({"response":{"sha256":digest(response)}}))
                if tampered:
                    with self.assertRaisesRegex(Refused,"benchmark_retry_source_mismatch"):
                        live.validate_sequence(out,2,spec.id,2,3,second)
                else:
                    live.validate_sequence(out,2,spec.id,2,3,second)
                    private_new(out/"contact-0002.json",canonical({"attempt":2,"task_id":spec.id,
                        "round":2,"request_sha256":digest(second)}))
                    with self.assertRaisesRegex(Refused,"benchmark_contact_sequence"):
                        live.validate_sequence(out,2,spec.id,2,3,second)

    def test_prior_ledger_is_counted_and_never_rewritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp)
            parent=live.previous.authority(home); parent.mkdir(mode=0o700)
            out=parent/"run"; out.mkdir(mode=0o700)
            for n in range(1,3):
                private_new(out/f"reservation-{n:04}.json",canonical({"attempt":n,"reserved_micro_usd":live.previous.WORST}))
                private_new(out/f"contact-{n:04}.json",canonical({"attempt":n}))
            private_new(out/"outcome.json",canonical({"classification":live.previous.CLASSIFICATION,
                "tasks_planned":2,"tasks_attempted":2,"unattempted_tasks":[],"terminal_transport":False,
                "reserved_model_requests":2,"reserved_micro_usd":2*live.previous.WORST,
                "provider_contacts_recorded":2}))
            before={p.name:p.read_bytes() for p in out.iterdir()}
            with patch.object(live.previous,"prior_exposure",return_value=1952893):
                self.assertEqual(live.prior_exposure(home),1967691)
                self.assertEqual(live.prior_exposure(home)+live.CAP,2367237)
            with patch.object(live.previous,"prior_exposure",return_value=2000000):
                with self.assertRaisesRegex(Refused,"aggregate_spend_cap"):
                    live.prior_exposure(home)
            self.assertEqual(before,{p.name:p.read_bytes() for p in out.iterdir()})

    def test_distinct_signed_authority_and_replay_refusal(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp); home.chmod(0o700)
            signer=home/"fusion-first-live-authority"; signer.mkdir(mode=0o700)
            private_new(signer/"provider-key",b"SYNTHETIC_NOT_A_REAL_CREDENTIAL")
            subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(signer/"operator-private.pem")],check=True,capture_output=True)
            subprocess.run(["openssl","pkey","-in",str(signer/"operator-private.pem"),"-pubout","-out",str(signer/"operator.pub")],check=True,capture_output=True)
            for p in signer.iterdir(): p.chmod(0o600)
            root=live.authority(home)
            with patch.object(live,"prior_exposure",return_value=1967691),patch.object(live,"git",return_value=b""),patch.object(live.legacy,"implementation",return_value={"commit":"synthetic-fixture"}):
                doc=live.prepare(root,"synthetic verified access","synthetic verified pricing")
                self.assertEqual(doc["run_id"],live.RUN_ID)
                self.assertEqual(doc["extra_repair_rounds"],4)
                self.assertEqual(len(doc["tasks"]),50)
                self.assertEqual(doc["model"],"gpt-6-luna")
                self.assertEqual(doc["reasoning_effort"],"none")
                self.assertEqual(live.verify(root),doc)
                with self.assertRaises(Refused):
                    live.prepare(root,"synthetic verified access","synthetic verified pricing")
                private_new(root/"claim.json",canonical({}))
                with self.assertRaises(Refused):
                    live.verify(root)

    def test_preflight_and_manifest_refusal(self):
        permitted=allowlist()
        with tempfile.TemporaryDirectory() as tmp,patch.object(trusted,"ALLOWED",permitted):
            root=Path(tmp); seeds={s.id:1 for s in live.TASKS}
            private_new(root/"plan.json",canonical(seeds))
            doc={"tasks":[live.task_manifest(s,seeds[s.id]) for s in live.TASKS]}
            with patch.object(live,"run_tests_feedback",trusted.trusted_check),patch.object(live,"run_benchmark_probe",trusted.trusted_probe):
                live.preflight(root,doc)
                with self.assertRaisesRegex(Refused,"benchmark_manifest_changed"):
                    live.preflight(root,{"tasks":[]})
                with patch.object(live.v2,"run",return_value={"tasks":50,"local_passed":50,
                    "independent_accepted":49,"independent_passed":599,"independent_cases":600,"paid_model_requests":0}):
                    with self.assertRaisesRegex(Refused,"benchmark_positive_control_failed"):
                        live.preflight(root,doc)

    def test_execute_full_cohort_with_four_shared_retries_and_terminal_refusal(self):
        for fail in (False,True):
            with self.subTest(fail=fail),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp); root.chmod(0o700)
                seeds={s.id:1 for s in live.TASKS}
                private_new(root/"plan.json",canonical(seeds))
                manifests={s.id:live.task_manifest(s,seeds[s.id]) for s in live.TASKS}
                doc={"tasks":list(manifests.values())}
                permitted=allowlist();permitted["solution.py"].update({BAD,BAD2})
                calls=[]
                first_two={s.id for s in live.TASKS[:2]}
                def worker(authority,msg,timeout):
                    n=msg["attempt"]; task=msg["task_id"]; rnd=msg["round"]; lim=msg["round_limit"]
                    out=authority/"run"
                    raw=base64.b64decode(msg["raw"])
                    live.validate_request(raw,manifests[task],task,rnd,lim)
                    live.validate_sequence(out,n,task,rnd,lim,raw)
                    live.legacy.record(out/f"contact-{n:04}.json",{"attempt":n,"task_id":task,
                        "round":rnd,"request_sha256":digest(raw)})
                    calls.append((task,rnd,lim))
                    kind,body=reply(live.TASK_BY_ID[task],raw,timeout,bad=task in first_two and rnd<3,bad_source=BAD if rnd==1 else BAD2)
                    if fail and n==4:
                        return {"status":503,"kind":kind,"body":base64.b64encode(b"{}").decode()}
                    return {"status":200,"kind":kind,"body":base64.b64encode(body).decode()}
                with patch.object(trusted,"ALLOWED",permitted),patch.object(live,"verify",return_value=doc), \
                    patch.object(live,"run_tests_feedback",trusted.trusted_check),patch.object(live,"run_benchmark_probe",trusted.trusted_probe), \
                    patch.object(live,"invoke_worker",worker),contextlib.redirect_stdout(io.StringIO()):
                    summary=live.execute(root,doc)
                self.assertEqual(summary["terminal_transport"],fail)
                self.assertEqual(summary["reserved_model_requests"],4 if fail else 54)
                self.assertEqual(summary["independent_accepted"],1 if fail else 50)
                self.assertEqual(summary["reserved_micro_usd"],(4 if fail else 54)*live.WORST)
                self.assertEqual(summary["provider_contacts_recorded"],len(calls))
                self.assertEqual(len(summary["unattempted_tasks"]),48 if fail else 0)
                if not fail:
                    self.assertEqual(summary["extra_repair_requests"],4)
                    self.assertEqual(summary["independent_passed"],600)
                    self.assertEqual([s for s,r,l in calls if r==1],list(live.TASK_BY_ID))
                    self.assertTrue(all(l==1 for s,r,l in calls[6:]))
                self.assertEqual(live.legacy.read_private(root/"run/outcome.json"),summary)

if __name__=="__main__":
    unittest.main()
