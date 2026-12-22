"""Independent acceptance for a native Fusion script gate on a synthetic task.

FNXC:NativeIndependentGate 2026-12-20-08:08:
Run from the leased candidate worktree, but load the oracle and seed only from
operator-owned locations outside that worktree. Verify the exact source bytes,
not a patch supplied by the coding runtime. Exit nonzero on stale input, test
failure or missing evidence. Never modify a workflow, launch a model or merge.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import stat
import tempfile

from benchmark_suite import compare
from benchmark_tasks import cases
from multifile_benchmark import TASKS, fixture
from repository_agent import (Refused, canonical, digest, fingerprint, private_new,
                              unified, valid_text, MAX_FILE_BYTES, MAX_TOTAL_BYTES)
from sandbox import run_benchmark_probe
from workflow_verifier import verify


def read_regular(parent_fd, name, max_size, *, private=False):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent_fd)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or not 0 <= info.st_size <= max_size
                or (private and (info.st_uid != os.getuid() or info.st_mode & 0o077))
                or (not private and info.st_mode & 0o111)):
            raise Refused("invalid_file_shape")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            raw = handle.read(max_size + 1)
        after = os.fstat(fd)
        if len(raw) != info.st_size or (info.st_size, info.st_mtime_ns, info.st_ctime_ns) != (
                after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise Refused("unstable_file")
        return raw
    finally:
        os.close(fd)


def candidate_files(root, snapshot):
    """Reject additions (including ignored files), removals, links and executable-bit drift."""
    allowed = set(snapshot.paths)
    directories = {str(parent) for p in allowed for parent in Path(p).parents
                   if str(parent) != "."}
    files = {}
    total = 0
    git_marker = False

    def visit(fd, prefix=""):
        nonlocal total, git_marker
        with os.scandir(fd) as entries:
            for entry in entries:
                rel = prefix + entry.name
                if not prefix and entry.name == ".git":
                    # Linked worktree marker or its fixture's git metadata; never read it.
                    if not (entry.is_dir(follow_symlinks=False)
                            or entry.is_file(follow_symlinks=False)):
                        raise Refused("invalid_git_marker")
                    git_marker = True
                    continue
                if rel in directories:
                    child = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                                    dir_fd=fd)
                    try:
                        visit(child, rel + "/")
                    finally:
                        os.close(child)
                elif rel in allowed:
                    raw = read_regular(fd, entry.name, MAX_FILE_BYTES)
                    valid_text(raw)
                    total += len(raw)
                    if total > MAX_TOTAL_BYTES:
                        raise Refused("candidate_size")
                    if rel not in snapshot.editable and raw != snapshot.files[rel]:
                        raise Refused("readonly_changed")
                    files[rel] = raw
                else:
                    raise Refused("unexpected_candidate_entry")

    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        visit(fd)
    finally:
        os.close(fd)
    if not git_marker:
        raise Refused("missing_git_marker")
    if set(files) != allowed:
        raise Refused("missing_candidate_entry")
    return files


def disjoint(root, path):
    return not (root == path or root.is_relative_to(path) or path.is_relative_to(root))


def private_directory(path, root):
    resolved = path.resolve(strict=True)
    info = resolved.stat()
    if (resolved != path.absolute() or not disjoint(root, resolved)
            or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or info.st_mode & 0o077):
        raise Refused("private_external_directory_required")
    return resolved


def read_seed(path, root):
    parent = private_directory(path.parent, root)
    fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        raw = read_regular(fd, path.name, 128, private=True)
    finally:
        os.close(fd)
    if not raw.strip().isdigit():
        raise Refused("invalid_seed")
    seed = int(raw)
    if not 0 <= seed < 2**128:
        raise Refused("invalid_seed")
    return seed


def check_worktree(root, spec, seed, *, probe=run_benchmark_probe):
    with tempfile.TemporaryDirectory(prefix="fusion-native-gate-") as tmp:
        snapshot = fixture(spec, Path(tmp) / "baseline")
        current = candidate_files(root, snapshot)
        patch = "".join(unified(p, snapshot.files[p], current[p])
                        for p in snapshot.paths if current[p] != snapshot.files[p]).encode()
        if not patch:
            raise Refused("unchanged_candidate")
        vectors = cases(spec, seed)
        result = verify(snapshot, patch, vectors, spec.objective,
                        probe=probe, compare_answers=lambda v, a: compare(spec, v, a))
        if (result["grade"]["candidate_manifest"] != {p: digest(v) for p, v in current.items()}
                or result["gate"]["candidate"] != fingerprint(current)
                or result["grade"]["case_manifest_sha256"] != digest(canonical(vectors))
                or candidate_files(root, snapshot) != current):
            raise Refused("candidate_provenance_mismatch")
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", choices=[spec.id for spec in TASKS], required=True)
    parser.add_argument("--seed-file", type=Path, required=True)
    parser.add_argument("--evidence-dir", type=Path, required=True)
    args = parser.parse_args()
    root = Path.cwd().resolve()
    source = Path(__file__).resolve().parents[2]
    try:
        if not disjoint(root, source):
            raise Refused("trusted_source_must_be_external")
        evidence_dir = private_directory(args.evidence_dir, root)
        seed = read_seed(args.seed_file, root)
        spec = next(s for s in TASKS if s.id == args.task)
        result = check_worktree(root, spec, seed)
        # Persist only the bounded verdict, counts and content/requirement proofs.
        record = {"classification": "NATIVE_SYNTHETIC_INDEPENDENT_ACCEPTANCE",
                  "task": spec.id, "accepted": result["gate"]["accepted"],
                  "passed": result["grade"]["passed"], "tests": result["grade"]["tests"],
                  "candidate": result["gate"]["candidate"],
                  "specification": result["gate"]["specification"],
                  "evidence": result["evidence"]}
        private_new(evidence_dir / ("verification-" + secrets.token_hex(16) + ".json"), canonical(record))
        print(json.dumps({k: record[k] for k in ("accepted", "passed", "tests", "candidate", "specification")},
                         sort_keys=True))
        return 0 if record["accepted"] else 1
    except (Refused, OSError, ValueError):
        print(json.dumps({"accepted": False, "state": "INCOMPLETE"}, sort_keys=True))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
