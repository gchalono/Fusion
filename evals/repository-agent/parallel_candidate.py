"""Combine disjoint worker candidates without adding another scheduler.

FNXC:ParallelIntegration 2026-12-20-07:39:
Bind every worker to the same base and explicit editable ownership. Refuse
overlapping allocations and unauthorized files even if contents agree. The
combined patch is unverified and must pass an independent integration gate.
"""
from dataclasses import dataclass
from repository_agent import Refused, fingerprint, unified, valid_text, MAX_TOTAL_BYTES


@dataclass(frozen=True)
class WorkerCandidate:
    base: str
    ownership: frozenset
    changes: dict


def combine(snapshot, workers):
    base=fingerprint(snapshot.files)
    files=dict(snapshot.files)
    claimed=set()
    if not workers:
        raise Refused("no_worker_candidates")
    for worker in workers:
        if worker.base!=base:
            raise Refused("stale_worker_base")
        if (not worker.ownership or not worker.ownership<=snapshot.editable or
            not worker.changes or not set(worker.changes)<=worker.ownership):
            raise Refused("worker_scope")
        if claimed & worker.ownership:
            raise Refused("overlapping_worker_scope")
        claimed.update(worker.ownership)
        for p,raw in worker.changes.items():
            if type(raw) is not bytes or raw==snapshot.files[p]:
                raise Refused("invalid_worker_change")
            try:
                compile(valid_text(raw),"<candidate>","exec")
            except (ValueError,SyntaxError):
                raise Refused("invalid_python_edit") from None
            files[p]=raw
    if sum(map(len,files.values()))>MAX_TOTAL_BYTES:
        raise Refused("snapshot_total_size_exceeded")
    patch="".join(unified(p,snapshot.files[p],files[p]) for p in snapshot.paths if files[p]!=snapshot.files[p]).encode()
    return {"state":"UNVERIFIED","base":base,"candidate":fingerprint(files),"patch":patch}
