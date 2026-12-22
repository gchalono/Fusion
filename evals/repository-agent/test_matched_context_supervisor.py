"""Transport-independent controls for persisted request provenance and budget."""
import json
from pathlib import Path
import tempfile
import unittest

from adaptive_gateway_rehearsal import control_reply
from architecture_controller import Limits
from feedback_controller import public_catalog
from matched_context_supervisor import (Supervisor, trials_for, expected_request,
    validate_contact, checked_workspace, CLASSIFICATION, arm_metrics)
from repository_agent import Refused, canonical, digest, fingerprint, materialize
from luna_adaptive_protocol import encode, MODEL
from model_adapter import unique_json
from matched_context_benchmark import EXTRA_PER_ARM,WORST


def report(trial):
    ids=list(public_catalog(trial.snapshot))
    return {"tests":len(ids),"failed":1,"errors":0,"skipped":0,
            "expected_failures":0,"unexpected_successes":0,
            "failure_ids":ids[:1],"error_ids":[]}


def setup(test,pairs=2,forward=None,clock=None):
    temp=tempfile.TemporaryDirectory()
    test.addCleanup(temp.cleanup)
    root=Path(temp.name)/"run"
    root.mkdir(mode=0o700)
    trials=trials_for(21,pairs)
    contacts=[]
    def fake(spec,raw):
        contacts.append(raw)
        return forward(spec,raw) if forward else (200,"application/json",control_reply(spec,raw))
    sup=Supervisor(root,trials,fake,**({"clock":clock} if clock is not None else {}))
    return root,trials,sup,contacts


def observe(sup,trial):
    with tempfile.TemporaryDirectory() as tmp:
        workspace=Path(tmp)
        materialize(sup.files,workspace)
        sup.checker(workspace,12,lambda *_:report(trial))


def request(sup):
    raw,fmt=expected_request(sup.current,sup.files,sup.report,sup.calls+1,sup.limit)
    user=unique_json(unique_json(raw)["messages"][1]["content"])
    req={**user,"arm":sup.current.arm}
    if sup.current.arm=="adaptive":
        req["edit_format"]=fmt
    return req


def result(sup,state="INCOMPLETE"):
    return {"state":state,"candidate_sha256":fingerprint(sup.files),
            "case_sha256":sup.current.case_sha256}


class SupervisorTests(unittest.TestCase):
    def test_shared_ledger_and_alternating_trials(self):
        root,trials,sup,contacts=setup(self)
        for i,trial in enumerate(trials):
            self.assertEqual(sup.begin(i),3)
            observe(sup,trial)
            self.assertEqual(sup.complete(request(sup))["finish"],"complete")
            self.assertEqual(sup.finish(result(sup,"REVIEW_REQUIRED")),1)
        self.assertEqual(len(contacts),4)
        self.assertEqual(sup.gateway.budget.reserved,4*WORST)
        self.assertEqual(sup.extra,{"standalone":0,"adaptive":0})
        self.assertEqual(len(list(root.glob("contact-*.json"))),4)
        self.assertEqual(len(list(root.glob("reservation-*.json"))),4)
        self.assertFalse(sup.terminal)
        metrics=arm_metrics(root,[],trials)
        for m in metrics.values():
            self.assertEqual(m["contacts"],2)
            self.assertEqual(m["provider_reported_usage_records"],2)
            self.assertEqual(m["reported_prompt_tokens"],2)
        with self.assertRaises(Refused):
            Supervisor(root,trials,lambda *_:None)

    def test_reject_tampered_feedback_before_reserve(self):
        root,trials,sup,contacts=setup(self)
        sup.begin(0);observe(sup,trials[0])
        req=request(sup)
        req["feedback"]["assertion_details"]="untrusted runtime value"
        with self.assertRaises(Refused): sup.complete(req)
        self.assertTrue(sup.terminal)
        self.assertEqual(contacts,[])
        self.assertFalse(list(root.glob("reservation-*.json")))

    def test_reject_altered_readonly_source_before_test(self):
        _,trials,sup,contacts=setup(self)
        sup.begin(0)
        with tempfile.TemporaryDirectory() as tmp:
            materialize(sup.files,tmp)
            (Path(tmp)/"tests/test_public.py").write_text("pass\n")
            with self.assertRaises(Refused):
                sup.checker(Path(tmp),12,lambda *_:self.fail("checker called"))
        self.assertEqual(contacts,[])

    def test_unknown_feedback_ids_not_persisted(self):
        root,trials,sup,_=setup(self)
        sup.begin(0)
        with tempfile.TemporaryDirectory() as tmp:
            materialize(sup.files,tmp)
            data=report(trials[0]);data["failure_ids"]=["untrusted.runtime.payload"]
            self.assertEqual(sup.checker(Path(tmp),12,lambda *_:data)["failure_ids"],[])
        sup.complete(request(sup))
        self.assertNotIn(b"untrusted.runtime.payload",(root/"feedback-000-01.json").read_bytes())

    def test_provider_failure_consumes_reservation_and_is_terminal(self):
        root,trials,sup,contacts=setup(self,forward=lambda *_:(429,"application/json",b"{}"))
        sup.begin(0);observe(sup,trials[0])
        req=request(sup)
        for _ in range(2):
            with self.assertRaises(Refused): sup.complete(req)
        self.assertEqual(len(contacts),1)
        self.assertEqual(sup.gateway.budget.calls,1)
        self.assertTrue(sup.terminal)
        self.assertEqual(len(list(root.glob("contact-*.json"))),1)
        self.assertEqual(sup.finish(result(sup)),1)
        with self.assertRaises(Refused): sup.begin(1)

    def test_malformed_response_consumes_reservation_no_retry(self):
        def malformed(spec,raw):
            data=json.loads(control_reply(spec,raw))
            data["choices"][0]["finish_reason"]="length"
            return 200,"application/json",canonical(data)
        _,trials,sup,contacts=setup(self,forward=malformed)
        sup.begin(0);observe(sup,trials[0])
        with self.assertRaises(Refused): sup.complete(request(sup))
        self.assertEqual(len(contacts),1)
        self.assertTrue(sup.terminal)

    def test_retry_reconstructs_candidate_from_prior_bound_response(self):
        def partial(spec,raw):
            data=json.loads(control_reply(spec,raw))
            state=unique_json(unique_json(raw)["messages"][1]["content"])
            if not any("# interim" in v for v in state["context"]["files"].values()):
                call=data["choices"][0]["message"]["tool_calls"][0]["function"]
                path=state["editable"][0]
                text=state["context"]["files"][path]
                edit={"path":path,"content":text+"\n# interim\n"} if call["name"]=="replace_files" else {
                    "path":path,"old":text,"new":text+"\n# interim\n"}
                call["arguments"]=canonical({"edits":[edit]}).decode()
            return 200,"application/json",canonical(data)
        root,trials,sup,contacts=setup(self,forward=partial)
        sup.begin(0);observe(sup,trials[0]);sup.complete(request(sup))
        observe(sup,trials[0]);sup.complete(request(sup))
        self.assertEqual(sup.finish(result(sup)),2)
        self.assertEqual(sup.extra["standalone"],1)
        self.assertEqual(len(contacts),2)
        sup.begin(1)
        self.assertEqual(sup.limit,3)

    def test_prior_response_byte_tamper_stops_before_contact(self):
        def partial(spec,raw):
            data=json.loads(control_reply(spec,raw))
            state=unique_json(unique_json(raw)["messages"][1]["content"])
            path=state["editable"][0]
            data["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]=canonical(
                {"edits":[{"path":path,"content":state["context"]["files"][path]+"\n# interim\n"}]}).decode()
            return 200,"application/json",canonical(data)
        root,trials,sup,contacts=setup(self,forward=partial)
        sup.begin(0);observe(sup,trials[0]);sup.complete(request(sup))
        (root/"response-0001.raw").write_bytes(b"{}")
        observe(sup,trials[0])
        with self.assertRaises(Refused):sup.complete(request(sup))
        self.assertEqual(len(contacts),1)
        self.assertEqual(sup.gateway.budget.calls,2)
        self.assertTrue(sup.terminal)

    def test_separate_arm_repair_allowances(self):
        def partial(spec,raw):
            state=unique_json(unique_json(raw)["messages"][1]["content"])
            name=unique_json(raw)["tools"][0]["function"]["name"]
            p=state["editable"][0];text=state["context"]["files"][p]
            edit={"path":p,"content":text+"\n# interim\n"} if name=="replace_files" else {"path":p,"old":text,"new":text+"\n# interim\n"}
            return 200,"application/json",canonical({"model":MODEL,"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2},
                "choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":None,"tool_calls":[
                {"type":"function","function":{"name":name,"arguments":canonical({"edits":[edit]}).decode()}}]}}]})
        _,trials,sup,contacts=setup(self,pairs=3,forward=partial)
        for i,trial in enumerate(trials):
            limit=sup.begin(i)
            self.assertEqual(limit,3 if i<4 else 1)
            for _ in range(limit):
                observe(sup,trial);sup.complete(request(sup))
            sup.finish(result(sup))
        self.assertEqual(sup.extra,{"standalone":EXTRA_PER_ARM,"adaptive":EXTRA_PER_ARM})
        self.assertEqual(len(contacts),len(trials)+2*EXTRA_PER_ARM)

    def test_deadline_and_finished_result_provenance(self):
        clock=[0]
        _,trials,sup,contacts=setup(self,clock=lambda:clock[0])
        sup.begin(0);observe(sup,trials[0])
        clock[0]=5400
        with self.assertRaises(Refused):sup.complete(request(sup))
        self.assertEqual(len(contacts),0)
        _,trials,sup,_=setup(self)
        sup.begin(0);observe(sup,trials[0]);sup.complete(request(sup))
        invalid=result(sup,"REVIEW_REQUIRED");invalid["candidate_sha256"]="0"*64
        with self.assertRaises(Refused):sup.finish(invalid)
        self.assertTrue(sup.terminal)


if __name__=="__main__":
    unittest.main()
