"""Offline infrastructure checks; no provider contact or target coding."""
import tempfile
import unittest
from pathlib import Path
from external_workspace import (repository_url, materialize, inventory, shell_git,
                                review, snapshot, seed_context)
from external_agent import amount, command, normalize, policy_for, WORST
from repository_agent import Refused, canonical
from gateway import Blocked

class ExternalTests(unittest.TestCase):
    def test_url(self):
        self.assertEqual(repository_url("https://github.com/owner/repo"),"https://github.com/owner/repo.git")
        for url in ["file:///tmp/foo","https://user@github.com/owner/repo","https://github.com/owner/repo?x=1","https://github.com.evil/owner/repo","https://github.com/owner/.."]:
            with self.assertRaises(Refused):repository_url(url)
    def test_git_review_empty_and_nonempty(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            repo=p/"clone";repo.mkdir()
            shell_git(repo,"init")
            self.assertEqual(snapshot(repo,None),{})
            files={"nested/a.txt":b"alpha\n",".gitattributes":b"*.txt text eol=crlf\n"}
            root=p/"first";root.mkdir()
            commit,patch=review(repo,None,files,root)
            self.assertEqual(snapshot(repo,commit),files)
            self.assertIn(b"alpha",patch)
            root=p/"second";root.mkdir()
            candidate={"nested/a.txt":b"beta\n","new.txt":b"new\n"}
            second,patch=review(repo,commit,candidate,root)
            self.assertEqual(snapshot(repo,second),candidate)
            self.assertIn(b"-alpha",patch)
            self.assertIn(b"+beta",patch)
            self.assertEqual(shell_git(repo,"rev-parse",second+"^").decode().strip(),commit)
    def test_inventory(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"source"
            materialize({"a.txt":b"ok"},p)
            self.assertEqual(inventory(p),{"a.txt":b"ok"})
            (p/"a.txt").chmod(0o700)
            with self.assertRaises(Refused):inventory(p)
            (p/"a.txt").chmod(0o600)
            (p/"link").symlink_to("a.txt")
            with self.assertRaises(Refused):inventory(p)
            (p/"link").unlink()
            (p/".env").write_text("example")
            with self.assertRaises(Refused):inventory(p)
    def test_bounds(self):
        self.assertEqual(amount("0.10"),100000)
        self.assertEqual(100000//WORST,11)
        for val in ["0","nan","0.0000001","-1"]:
            with self.assertRaises(Refused):amount(val)
        self.assertEqual(command('["python3","-m","unittest"]'),["python3","-m","unittest"])
        with self.assertRaises(Refused):command('"python3"')
    def test_wire(self):
        policy=policy_for({"budget_micro_usd":100000,"max_calls":11})
        out=normalize(canonical({"model":"gpt-6-luna","messages":[{"role":"user","content":"hi"}],"max_tokens":1024,"stream":True,"temperature":0.2}),policy)
        self.assertIn(b'"max_completion_tokens":1024',out)
        self.assertIn(b'"include_usage":true',out)
        self.assertNotIn(b'"temperature"',out)
        with self.assertRaises(Blocked):normalize(canonical({"model":"gpt-6-luna","max_tokens":4096}),policy)
    def test_empty_context(self):
        self.assertEqual(seed_context({},"task",None)["mode"],"native_discovery")

if __name__=="__main__":unittest.main()
