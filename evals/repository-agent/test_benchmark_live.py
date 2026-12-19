"""Offline signed-batch wiring checks; no provider transport."""
import base64
import contextlib
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import benchmark_live as live
import benchmark_suite as suite
from benchmark_tasks import TASKS
from repository_agent import canonical, digest, Refused, private_new
from test_benchmark_suite import trusted_check, trusted_probe


def request(spec, round_number=1, change=None):
    files={**spec.baseline,"tests/test_public.py":suite.public_tests(spec)}
    if change:
        files.update(change)
    state={"objective":spec.objective,"files":files,"editable":sorted(spec.baseline),
           "test_feedback":{},"remaining_rounds":live.batch_repair.ROUNDS-round_number+1}
    return canonical({"model":live.MODEL,"messages":[{"role":"system","content":live.batch_repair.SYSTEM},
                      {"role":"user","content":canonical(state).decode()}],"tools":live.batch_repair.TOOLS,
                      "tool_choice":"required","parallel_tool_calls":False,"stream":False,"store":False,
                      "max_tokens":live.batch_repair.MAX_OUTPUT})


class LiveWiringTests(unittest.TestCase):
    def test_all_initial_requests_match_signed_scope(self):
        for spec in TASKS:
            manifest=live.task_manifest(spec,2)
            self.assertEqual(live.validate_request(request(spec),manifest,spec.id,1)["model"],live.MODEL)
        self.assertEqual(live.MAX_CALLS,30)
        self.assertEqual(live.CAP,789510)
        self.assertEqual(live.policy().ceiling_micro_usd,live.CAP)

    def test_cross_task_readonly_and_first_edit_refused(self):
        a,b=TASKS[:2]
        manifest=live.task_manifest(a,123)
        for raw,round_number in ((request(b),1),(request(a,1,{"solution.py":"def solve(x): return x"}),1),
                          (request(a,2,{"tests/test_public.py":"pass"}),2),(request(a,2),1)):
            with self.assertRaises(Refused):
                live.validate_request(raw,manifest,a.id,round_number)
        live.validate_request(request(a,2,{"solution.py":"def solve(x): return x"}),manifest,a.id,2)

    def test_frozen_manifest_mismatch_no_dispatch(self):
        calls=[]
        with tempfile.TemporaryDirectory() as tmp:
            manifest=live.task_manifest(TASKS[0],99)
            summary=suite.attempt(TASKS[0],root=Path(tmp)/"run",seed=100,model=suite.MODEL,
                    dispatch=lambda *args:calls.append(args),checker=trusted_check,probe=trusted_probe,
                    expected=manifest)
            self.assertEqual(summary["state"],"INCOMPLETE")
            self.assertFalse(calls)

    def test_preparation_signs_full_suite_and_refuses_reuse(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp)
            home.chmod(0o700)
            signer=home/"fusion-first-live-authority"
            signer.mkdir(mode=0o700)
            private_new(signer/"provider-key",b"SYNTHETIC_NOT_A_REAL_CREDENTIAL")
            subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(signer/"operator-private.pem")],check=True,capture_output=True)
            subprocess.run(["openssl","pkey","-in",str(signer/"operator-private.pem"),"-pubout","-out",str(signer/"operator.pub")],check=True,capture_output=True)
            for p in signer.iterdir():
                p.chmod(0o600)
            db=signer/"experiment.db"
            with sqlite3.connect(db) as con:
                con.execute("CREATE TABLE reservations (upper_micro INTEGER)")
                con.execute("INSERT INTO reservations VALUES (2000)")
                con.execute("CREATE TABLE run_controls (status TEXT)")
            db.chmod(0o600)
            for name,cost in (("fusion-repository-live-authority-v1",1000),("fusion-repository-batch-authority-v2",live.WORST)):
                run=home/name/"run"
                run.mkdir(parents=True,mode=0o700)
                private_new(run/"reservation-0001.json",canonical({"attempt":1,"reserved_micro_usd":cost}))
                private_new(run/"outcome.json",canonical({"state":"REVIEW_REQUIRED"}))
            root=live.authority(home)
            with patch.object(live,"git",return_value=b""), patch.object(live.legacy,"implementation",return_value={"commit":"synthetic-fixture"}):
                self.assertEqual(live.prior_exposure(home),3000+live.WORST)
                doc=live.prepare(root,"synthetic verified model reference","synthetic rate reference")
                self.assertEqual(len(doc["tasks"]),10)
                self.assertEqual(live.verify(root),doc)
                with self.assertRaises(Refused):
                    live.prepare(root,"synthetic verified model reference","synthetic rate reference")
                private_new(root/"claim.json",canonical({}))
                with self.assertRaises(Refused):
                    live.verify(root)


    def test_preflight_requires_all_positive_controls(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            seeds={spec.id:1 for spec in TASKS}
            private_new(root/"plan.json",canonical(seeds))
            doc={"tasks":[live.task_manifest(spec,seeds[spec.id]) for spec in TASKS]}
            with patch.object(live,"run_tests_feedback",trusted_check), patch.object(live,"run_benchmark_probe",trusted_probe):
                live.preflight(root,doc)
                with patch.object(suite,"run_offline",return_value={"tasks":10,"local_passed":10,
                           "independent_accepted":9,"independent_passed":119,
                           "independent_cases":120,"paid_model_requests":0}):
                    with self.assertRaisesRegex(Refused,"benchmark_positive_control_failed"):
                        live.preflight(root,doc)

    def test_gateway_refusal_before_reservation_stops_suite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            root.chmod(0o700)
            seeds={spec.id:1 for spec in TASKS}
            private_new(root/"plan.json",canonical(seeds))
            doc={"tasks":[live.task_manifest(spec,seeds[spec.id]) for spec in TASKS]}
            with patch.object(live,"verify",return_value=doc), patch.object(live,"run_tests_feedback",trusted_check), \
                 patch.object(live.legacy.Gateway,"handle",side_effect=live.legacy.Blocked("call_cap")), \
                 patch.object(live,"invoke_worker") as worker, contextlib.redirect_stdout(io.StringIO()):
                summary=live.execute(root,doc)
            worker.assert_not_called()
            self.assertTrue(summary["terminal_transport"])
            self.assertEqual(summary["reserved_model_requests"],0)
            self.assertEqual(summary["tasks_attempted"],1)
            self.assertEqual(summary["results"][0]["failure"],"benchmark_gateway_blocked")

    def test_execute_reserves_before_contact_and_preserves_terminal_failure(self):
        for fail in (False,True):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                root.chmod(0o700)
                seeds={spec.id:1 for spec in TASKS}
                private_new(root/"plan.json",canonical(seeds))
                doc={"tasks":[live.task_manifest(spec,seeds[spec.id]) for spec in TASKS]}
                contacts=[]
                def worker(authority,msg,timeout):
                    n=msg["attempt"]
                    raw=base64.b64decode(msg["raw"])
                    out=authority/"run"
                    reservation=live.legacy.read_private(out/f"reservation-{n:04}.json")
                    self.assertEqual(reservation["request_sha256"],digest(raw))
                    self.assertEqual(reservation["reserved_micro_usd"],live.WORST)
                    self.assertEqual(n,len(contacts)+1)
                    task=live.TASK_BY_ID[msg["task_id"]]
                    contacts.append(task.id)
                    live.legacy.record(out/f"contact-{n:04}.json",{"attempt":n})
                    _,kind,body=suite.scripted_dispatch(task)(raw,timeout)
                    response=json.loads(body)
                    response["model"]="wrong-model" if fail and n==2 else live.MODEL
                    return {"status":200,"kind":kind,"body":base64.b64encode(canonical(response)).decode()}
                with patch.object(live,"verify",return_value=doc), patch.object(live,"run_tests_feedback",trusted_check), \
                     patch.object(live,"run_benchmark_probe",trusted_probe), patch.object(live,"invoke_worker",worker), \
                     contextlib.redirect_stdout(io.StringIO()):
                    summary=live.execute(root,doc)
                count=2 if fail else 10
                self.assertEqual(contacts,[spec.id for spec in TASKS[:count]])
                self.assertEqual(summary["tasks_attempted"],count)
                self.assertEqual(summary["independent_accepted"],1 if fail else 10)
                self.assertEqual(summary["reserved_model_requests"],count)
                self.assertEqual(summary["provider_contacts_recorded"],count)
                self.assertEqual(summary["reserved_micro_usd"],count*live.WORST)
                self.assertEqual(summary["unattempted_tasks"],[spec.id for spec in TASKS[count:]])
                self.assertEqual(summary["terminal_transport"],fail)
                self.assertEqual(live.legacy.read_private(root/"run/outcome.json"),summary)
                if fail:
                    self.assertEqual(summary["results"][-1]["state"],"INCOMPLETE")
                    self.assertEqual(summary["results"][-1]["failure"],"benchmark_gateway_blocked")
                    self.assertTrue((root/"run"/TASKS[1].id/"result.json").exists())


if __name__=="__main__":
    unittest.main()
