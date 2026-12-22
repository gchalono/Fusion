"""Versioned requirements and evidence for use at an opt-in workflow gate.

FNXC:SpecificationEvidence 2026-12-20-07:39:
Only independently produced, passing evidence tied to the current specification
and candidate may satisfy a requirement. Dependency changes invalidate evidence.
No scheduler, merge, or provider authority is introduced here.
"""
from dataclasses import dataclass
import re
from repository_agent import Refused, canonical, digest

SHA = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class Requirement:
    id: str
    description: str
    criteria: tuple
    dependencies: tuple = ()


class Specification:
    def __init__(self, requirements):
        self.items = {r.id:r for r in requirements}
        if not self.items or len(self.items)!=len(requirements):
            raise Refused("invalid_requirement_ids")
        for k,r in self.items.items():
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}",k) or not r.description or not r.criteria or len(set(r.criteria))!=len(r.criteria):
                raise Refused("invalid_requirement")
            if not set(r.dependencies)<=self.items.keys() or len(set(r.dependencies))!=len(r.dependencies):
                raise Refused("invalid_requirement_dependencies")
        visiting = set()
        self.versions = {}
        def version(k):
            if k in visiting:
                raise Refused("cyclic_requirements")
            if k not in self.versions:
                visiting.add(k)
                r = self.items[k]
                self.versions[k] = digest(canonical({"id":k,"description":r.description,
                    "criteria":r.criteria,"dependencies":{d:version(d) for d in r.dependencies}}))
                visiting.remove(k)
            return self.versions[k]
        for k in self.items:
            version(k)
        self.sha = digest(canonical(self.versions))

    def gate(self, candidate, evidence, approved_verifiers):
        if type(candidate) is not str or not SHA.fullmatch(candidate):
            raise Refused("invalid_candidate_fingerprint")
        statuses = {}
        def verified(k):
            if k in statuses:
                return statuses[k]
            r = self.items[k]
            deps = all(verified(d) for d in r.dependencies)
            current = [e for e in evidence if e.get("requirement") == k
                       and e.get("version") == self.versions[k]
                       and e.get("candidate") == candidate and e.get("verifier") in approved_verifiers
                       and e.get("passed") is True and type(e.get("artifact")) is str
                       and SHA.fullmatch(e["artifact"])]
            statuses[k] = deps and all(any(e.get("criterion")==c for e in current) for c in r.criteria)
            return statuses[k]
        for k in self.items:
            verified(k)
        return {"specification":self.sha,"candidate":candidate,
                "requirements":statuses,"accepted":all(statuses.values())}
