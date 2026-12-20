"""Atomic, exact-match edits for a candidate snapshot, without filesystem writes.

FNXC:RepositoryRepair 2026-12-20-07:39:
Reject stale or ambiguous replacements and partial batches before changing any
source. Keep the original full-file live protocol and authorization untouched.
"""
from repository_agent import (Refused, MAX_EDITS, MAX_TOTAL_BYTES, digest,
                              safe_path, valid_text)


def apply_edits(snapshot, files, edits, *, remaining=MAX_EDITS):
    if set(files) != set(snapshot.paths) or any(files[p] != snapshot.files[p]
                                               for p in files if p not in snapshot.editable):
        raise Refused("candidate_scope")
    if type(edits) is not list or not 1 <= len(edits) <= remaining <= MAX_EDITS:
        raise Refused("surgical_edit_count")
    candidate = dict(files)
    for edit in edits:
        if type(edit) is not dict or set(edit) != {"path", "sha256", "old", "new"}:
            raise Refused("surgical_shape")
        path = safe_path(edit["path"])
        if path not in snapshot.editable:
            raise Refused("surgical_scope")
        raw = candidate[path]
        if edit["sha256"] != digest(raw):
            raise Refused("stale_edit")
        old,new = edit["old"],edit["new"]
        if type(old) is not str or type(new) is not str or not old or old == new:
            raise Refused("surgical_shape")
        text = valid_text(raw)
        # str.count ignores overlapping occurrences; find twice explicitly.
        at = text.find(old)
        if at < 0 or text.find(old, at+1) >= 0:
            raise Refused("ambiguous_or_missing_edit")
        try:
            candidate[path] = (text[:at]+new+text[at+len(old):]).encode("utf-8")
            valid_text(candidate[path])
        except UnicodeError:
            raise Refused("surgical_encoding") from None
    for p in snapshot.editable:
        try:
            compile(valid_text(candidate[p]), "<candidate>", "exec")
        except (SyntaxError, ValueError):
            raise Refused("invalid_python_edit") from None
    if sum(map(len,candidate.values())) > MAX_TOTAL_BYTES:
        raise Refused("snapshot_total_size_exceeded")
    return candidate
