"""Private, immutable evidence-backed observations (not automatic prompt memory).

FNXC:ProjectMemory 2026-12-20-07:39:
Preserve verified execution metrics tied to a baseline, specification and
candidate. No freeform model claims are stored. Retrieve only compatible
records; a changed baseline or specification invalidates reuse.
The verifier and record writer are trusted host-side code.
"""
import json
import os
from pathlib import Path
import re

from repository_agent import Refused, canonical, digest, private_new

SHA=re.compile(r"[0-9a-f]{64}")


class ObservationStore:
    def __init__(self, path):
        self.path=Path(path)
        self.path.mkdir(mode=0o700,exist_ok=True)
        s=self.path.lstat()
        if self.path.is_symlink() or not self.path.is_dir() or s.st_uid!=os.getuid() or s.st_mode&0o077:
            raise Refused("observation_directory_not_private")

    def record(self, baseline, verification, *, arm, requests, context_bytes, edit_bytes):
        gate=verification["gate"]
        grade=verification["grade"]
        if (type(baseline) is not str or not SHA.fullmatch(baseline) or
            arm not in ("standalone","fusion","adaptive","parallel") or
            gate.get("accepted") is not True or grade.get("independent_acceptance") is not True or
            type(grade.get("tests")) is not int or not 0<grade["tests"]<=64 or
            grade.get("passed")!=grade["tests"] or
            gate.get("candidate")!=digest(canonical(grade["candidate_manifest"])) or
            not all(type(n) is int and 0<=n<=10**7 for n in (requests,context_bytes,edit_bytes))):
            raise Refused("unverified_observation")
        record={"schema":1,"baseline":baseline,"specification":gate["specification"],
                "candidate":gate["candidate"],"verification_sha256":digest(canonical(verification)),
                "arm":arm,"tests":grade["tests"],"requests":requests,"context_bytes":context_bytes,
                "edit_bytes":edit_bytes}
        if not all(type(record[k]) is str and SHA.fullmatch(record[k]) for k in
                   ("specification","candidate","verification_sha256")):
            raise Refused("observation_fingerprint")
        raw=canonical(record)
        key=digest(raw)
        path=self.path/(key+".json")
        try:
            private_new(path,raw)
        except FileExistsError:
            if path.is_symlink() or path.read_bytes()!=raw or path.stat().st_mode&0o077:
                raise Refused("observation_integrity") from None
        return key

    def retrieve(self, baseline, specification):
        result=[]
        paths=sorted(self.path.glob("*.json"))
        if len(paths)>10000:
            raise Refused("observation_limit")
        for path in paths:
            if (path.is_symlink() or path.stat().st_size>4096 or
                path.stat().st_uid!=os.getuid() or path.stat().st_mode&0o077):
                raise Refused("observation_integrity")
            raw=path.read_bytes()
            if path.stem!=digest(raw):
                raise Refused("observation_integrity")
            record=json.loads(raw)
            if record.get("baseline")==baseline and record.get("specification")==specification:
                result.append(record)
        return result
