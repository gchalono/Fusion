"""No provider requests; real gateway reservation and exact-edit controls."""
from pathlib import Path
import json
import tempfile
import unittest

from adaptive_gateway_rehearsal import run, dispatch_control, snapshot, TASKS, control_reply
from architecture_controller import ScriptedRuntime, Limits, run as run_controller
from benchmark_suite import compare
from benchmark_tasks import cases
from multifile_benchmark import TASKS as MULTI, fixture
from luna_adaptive_protocol import encode, decode, MODEL
from repository_agent import Refused, canonical, digest
from test_architecture_upgrade import trusted_check, trusted_probe


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        self.spec=TASKS[0]
        snap=snapshot(self.spec)
        self.request={"objective":self.spec.objective,"arm":"adaptive",
            "context":{"files":{p:v.decode() for p,v in snap.files.items()},"map":{}},
            "editable":sorted(snap.editable),"feedback":{},"remaining_requests":1,
            "edit_format":"surgical"}
        self.raw=encode(self.request)
        self.reply=control_reply(self.spec,self.raw)

    def test_luna_envelope_and_exact_edit_binding(self):
        body=json.loads(self.raw)
        self.assertEqual(body["model"],MODEL)
        self.assertEqual(body["reasoning_effort"],"none")
        self.assertFalse(body["stream"] or body["store"] or body["parallel_tool_calls"])
        self.assertNotIn("max_tokens",body)
        edits=decode(self.reply,self.raw)["edits"]
        for edit in edits:
            self.assertEqual(edit["sha256"],digest(self.request["context"]["files"][edit["path"]].encode()))
        self.assertNotIn("sha256",body["tools"][0]["function"]["parameters"]["properties"]["edits"]["items"]["properties"])

    def test_reject_bad_replies(self):
        def wrong_tool(d):
            d["choices"][0]["message"]["tool_calls"][0]["function"]["name"]="replace_files"
        def bad_edit(d):
            d["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]=canonical(
                {"edits":[{"path":"tests/test_public.py","old":"x","new":"y"}]}).decode()
        def duplicate(d):
            args=json.loads(d["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"])
            args["edits"].append(args["edits"][0])
            d["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]=canonical(args).decode()
        for mutate in (lambda d:d.update(model="other"), lambda d:d["choices"][0].update(finish_reason="length"),
                       lambda d:d["usage"].update(completion_tokens=999999), wrong_tool,bad_edit,duplicate):
            data=json.loads(self.reply)
            mutate(data)
            with self.assertRaises(Refused): decode(canonical(data),self.raw)

    def test_request_refuses_missing_scope_and_overflow(self):
        with self.assertRaises(Refused): encode({**self.request,"editable":["tests/test_public.py"]})
        with self.assertRaises(Refused): encode({**self.request,"objective":"x"*17000})
        with self.assertRaises(Refused): encode({**self.request,"edit_format":"shell"})

    def test_fifty_matched_pairs_real_gateway_no_provider(self):
        with tempfile.TemporaryDirectory() as tmp:
            result=run(Path(tmp)/"run",10)
            rows=json.loads((Path(tmp)/"run"/"summary.json").read_bytes())["rows"]
            self.assertEqual(result["pairs"],50)
            self.assertEqual(result["paid_provider_requests"],0)
            self.assertEqual(result["tests_executed"],0)
            self.assertEqual(len(rows),100)
            for left,right in zip(rows[::2],rows[1::2]):
                for field in ("task","baseline","case_hash","candidate"):
                    self.assertEqual(left[field],right[field])
                self.assertEqual(left["reservations"],right["reservations"])

    def test_adaptive_runtime_controller_through_gateway(self):
        # Authored multi-file repair, real controller and gateway. The checker
        # rejects anything outside the known authored fixture before host code.
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            spec=MULTI[0]
            repo=root/"repo"
            snap=fixture(spec,repo)
            calls=[]
            def complete(req):
                raw=encode(req)
                result, metrics=dispatch_control(spec,raw,root/f"wire-{len(calls)}")
                calls.append(metrics)
                return result
            row=run_controller(repo,snap,spec.objective,cases(spec,7),root/"result",
                arm="adaptive",runtime=ScriptedRuntime(complete),checker=trusted_check,probe=trusted_probe,
                compare=lambda v,a:compare(spec,v,a),limits=Limits(context_bytes=8192))
            self.assertEqual(row["state"],"REVIEW_REQUIRED")
            self.assertEqual(row["independent_passed"],12)
            self.assertEqual(len(calls),1)
            self.assertEqual(calls[0]["reservations"],1)

if __name__=="__main__":
    unittest.main()
