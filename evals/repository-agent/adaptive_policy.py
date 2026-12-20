"""Offline context/edit-format allocation, not model or spending authority.

FNXC:AdaptiveExecution 2026-12-20-07:39:
Small snapshots do not benefit from map metadata or hash-heavy edits. Use full
context when it fits comfortably, otherwise use bounded ranked retrieval.
Select replace-file for short editable files and surgical edits for long ones.
The thresholds are tunable conservative heuristics, not learned cost estimates.
"""
from dataclasses import dataclass

from repository_agent import canonical, valid_text


@dataclass(frozen=True)
class Route:
    context: dict
    edit_format: str
    mode: str


def choose(snapshot, files, index, objective, byte_budget, focus=()):
    # Leave headroom for task prompt, feedback, and further context.
    full = {"files": {p:valid_text(files[p]) for p in snapshot.paths},"map":{}}
    if len(canonical(full)) <= byte_budget * 0.75:
        bundle,mode = full,"full"
    else:
        bundle,mode = index.retrieve(files,objective,byte_budget,focus=focus),"ranked"
    # A response containing the whole file is generally simpler when the
    # aggregate editable source is tiny; never escalate requests or models.
    size = sum(len(files[p]) for p in snapshot.editable)
    edit_format = "replace_files" if size <= 1024 else "surgical"
    return Route(bundle,edit_format,mode)
