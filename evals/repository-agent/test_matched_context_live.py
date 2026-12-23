"""Temporary Ed25519 authority and synthetic provider seam; never real egress."""
import base64
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

import matched_context_live as live
from adaptive_gateway_rehearsal import control_reply
from matched_context_supervisor import Supervisor, trials_for
from repository_agent import Refused, canonical, digest, private_new
from repository_live import record
from test_matched_context_supervisor import observe, request, result


class LocalAuthority(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name)
        self.root=live.authority(self.home)
        signer=self.home/"fusion-first-live-authority"
        signer.mkdir(mode=0o700)
        self.key=signer/"temp-signing"
        subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(self.key)],check=True,capture_output=True)
        pub=subprocess.run(["openssl","pkey","-in",str(self.key),"-pubout"],check=True,capture_output=True).stdout
        private_new(signer/"operator.pub",pub)
        private_new(signer/"provider-key",b"synthetic-placeholder")
        for p in (patch.object(live,"previous_reserved",return_value=1_000_000),
                  patch.object(live,"git",return_value=b""),
                  patch.object(live,"implementation",return_value={"commit":"test-only"})):
            p.start();self.addCleanup(p.stop)
        self.doc=live.prepare(self.root,2_000_000,"synthetic model control","synthetic price control")

    def sign(self,doc):
        msg=self.home/"payload"
        msg.write_bytes(canonical(doc))
        sig=subprocess.run(["openssl","pkeyutl","-sign","-rawin","-inkey",str(self.key),"-in",str(msg)],
                           check=True,capture_output=True).stdout
        record(self.root/"authorization.json",{"payload":doc,"signature":sig.hex()})

    def claim(self):
        record(self.root/"preflight.json",{"authorization":digest(canonical(self.doc)),"pairs":50,
                            "accepted":100,"independent_passed_all":True,"provider_contacts":0})
        start=time.time()
        record(self.root/"claim.json",{"run_id":live.RUN_ID,"authorization":digest(canonical(self.doc)),
                                     "started_at":start,"deadline":start+live.SECONDS})
        (self.root/"run").mkdir(mode=0o700)
        (self.root/"run"/"ledger").mkdir(mode=0o700)

    def test_unsigned_or_wrong_binding_refused(self):
        with self.assertRaises(ValueError):
            live.verify(self.root)
        self.sign({**self.doc,"aggregate_reservation_cap_micro_usd":2_000_001})
        with self.assertRaises(Refused):
            live.verify(self.root)

    def test_valid_signed_plan_but_no_preflight_no_launch(self):
        self.sign(self.doc)
        self.assertEqual(live.verify(self.root),self.doc)
        with self.assertRaises(ValueError):
            live.verify(self.root,preflight=True)
        self.claim()
        self.assertEqual(live.verify(self.root,claimed=True),self.doc)
        with self.assertRaises(Refused):
            live.verify(self.root)

    def test_exposure_change_invalidates_signed_plan(self):
        self.sign(self.doc)
        with patch.object(live,"previous_reserved",return_value=1_000_001):
            with self.assertRaises(Refused):
                live.verify(self.root)

    def test_worker_requires_signed_claim_and_reservation_before_fake_egress(self):
        self.sign(self.doc)
        self.claim()
        trials=trials_for(live.seed_at(self.root),50)
        owner=self
        provider=Mock()
        def provider_call(url,raw):
            return 200,"application/json",control_reply(trials[0].spec,raw)
        provider.return_value=provider_call

        class TestTransport(Supervisor):
            def make_policy(self,max_calls):
                return live.policy()
            def _transport(self,url,raw):
                msg={"parent_pid":os.getpid(),"trial":self.index,"round":self.pending[0],
                     "attempt":self.gateway.budget.calls,"raw":base64.b64encode(raw).decode()}
                target=io.StringIO()
                with (patch.object(Path,"home",return_value=owner.home),
                      patch.object(live.ctypes,"CDLL") as libc,
                      patch.object(os,"getppid",return_value=os.getpid()),
                      patch.object(live.sys,"stdin",io.TextIOWrapper(io.BytesIO(canonical(msg)))),
                      patch.object(live,"HTTPSForwarder",provider),
                      contextlib.redirect_stdout(target)):
                    libc.return_value.prctl.return_value=0
                    live.worker()
                data=json.loads(target.getvalue())
                self.contacts=len(list(self.root.glob("contact-*.json")))
                return data["status"],data["kind"],base64.b64decode(data["body"])
        sup=TestTransport(self.root/"run"/"ledger",trials,None)
        sup.begin(0);observe(sup,trials[0])
        sup.complete(request(sup));sup.finish(result(sup))
        self.assertEqual(sup.contacts,1)
        self.assertEqual(provider.call_count,1)
        # An identical worker replay is refused even under the still-valid claim.
        raw=(sup.root/"request-0001.json").read_bytes()
        msg={"parent_pid":os.getpid(),"trial":0,"round":1,"attempt":1,"raw":base64.b64encode(raw).decode()}
        target=io.StringIO()
        with (patch.object(Path,"home",return_value=self.home),
              patch.object(live.ctypes,"CDLL") as libc,
              patch.object(os,"getppid",return_value=os.getpid()),
              patch.object(live.sys,"stdin",io.TextIOWrapper(io.BytesIO(canonical(msg)))),
              patch.object(live,"HTTPSForwarder",provider),contextlib.redirect_stdout(target)):
            libc.return_value.prctl.return_value=0
            live.worker()
        self.assertEqual(json.loads(target.getvalue()),{"error":"matched_worker_refused"})
        self.assertEqual(provider.call_count,1)


if __name__=="__main__":
    unittest.main()
