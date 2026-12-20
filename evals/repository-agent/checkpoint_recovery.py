"""Reconstruct unverified intermediate source from an integrity-bound checkpoint.

FNXC:RepositoryRecovery 2026-12-20-07:39:
Recover checkpoint changes only against the exact base commit and expected
candidate fingerprint. No live resume, source checkout writes, model requests,
or test approval are implicit. The caller must re-run verification.
"""
import json
from pathlib import Path
import tempfile

from repository_agent import Refused, digest, fingerprint, git, materialize, valid_text, MAX_TOTAL_BYTES


def recover(snapshot, record_path):
    record_path=Path(record_path)
    patch_path=record_path.with_suffix(".patch")
    if record_path.is_symlink() or patch_path.is_symlink():
        raise Refused("checkpoint_link")
    if record_path.stat().st_size>8192 or patch_path.stat().st_size>524288:
        raise Refused("checkpoint_size")
    record=json.loads(record_path.read_text())
    patch=patch_path.read_bytes()
    if record.get("base")!=snapshot.commit or record.get("state")!="UNVERIFIED" or record.get("patch_sha256")!=digest(patch):
        raise Refused("checkpoint_integrity")
    expected=record.get("changed")
    if type(expected) is not list or not expected or len(set(expected))!=len(expected) or not set(expected)<=snapshot.editable:
        raise Refused("checkpoint_scope")
    with tempfile.TemporaryDirectory(prefix="fusion-recovery-") as tmp:
        root=Path(tmp)
        workspace=root/"workspace"
        workspace.mkdir()
        materialize(snapshot.files,workspace)
        git(workspace,"init","-q","--initial-branch=wip/checkpoint")
        git(workspace,"add","--",*snapshot.paths)
        source=root/"saved.patch"
        source.write_bytes(patch)
        git(workspace,"apply","--check",str(source))
        git(workspace,"apply",str(source))
        changed=set(git(workspace,"diff","--name-only","-z").decode().strip("\0").split("\0"))
        if changed!=set(expected) or git(workspace,"ls-files","--others","--exclude-standard"):
            raise Refused("checkpoint_scope")
        files={}
        for p in snapshot.paths:
            f=workspace/p
            if f.is_symlink() or not f.is_file():
                raise Refused("checkpoint_file_shape")
            raw=f.read_bytes()
            valid_text(raw)
            if p not in snapshot.editable and raw!=snapshot.files[p]:
                raise Refused("checkpoint_scope")
            if p in snapshot.editable:
                try:
                    compile(valid_text(raw),"<candidate>","exec")
                except (SyntaxError,ValueError):
                    raise Refused("checkpoint_invalid_source") from None
            files[p]=raw
        if sum(map(len,files.values()))>MAX_TOTAL_BYTES or fingerprint(files)!=record.get("fingerprint"):
            raise Refused("checkpoint_integrity")
        return files
