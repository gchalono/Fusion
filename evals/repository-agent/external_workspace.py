"""External repository snapshot and review artifacts; no model or provider.

FNXC:ExternalAgent 2026-12-20-12:24:
Freeze a public GitHub checkout without executing repository code. Strip Git
metadata from the model workspace, and only export a bounded reviewed snapshot.
Never push to the target repository.
"""
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
from repository_agent import Refused, Snapshot, canonical, digest, fingerprint
from context_engine import RepositoryContext
from adaptive_policy import choose

MAX_FILES = 1500
MAX_FILE = 2 * 1024 * 1024
MAX_TREE = 24 * 1024 * 1024
CACHE_DIRS = {"node_modules", ".venv", "__pycache__", ".pytest_cache", ".cache", ".next"}
URL_RE = re.compile(r"https://github\.com/([A-Za-z0-9-]{1,39})/([A-Za-z0-9_.-]{1,100})(?:\.git)?/?\Z")
SECRET_PATH = re.compile(r"(?i)(?:^\.env(?:\.|$)|^auth\.json$|^credentials$|^id_(?:rsa|ed25519)$|\.(?:pem|key|p12|pfx)$)")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "persistence"))
from scan import PATTERNS

def repository_url(value):
    match = URL_RE.fullmatch(value) if isinstance(value, str) else None
    if not match:
        raise Refused("public_github_https_url_required")
    owner, name = match.groups()
    name = name.removesuffix(".git")
    if name in ("", ".", "..") or name.startswith("-"):
        raise Refused("invalid_repository_name")
    return f"https://github.com/{owner}/{name}.git"

def path_allowed(name):
    if not isinstance(name, str) or len(name) > 240:
        raise Refused("external_path")
    parts = name.split("/")
    if any(p in ("", ".", "..", ".git") or not re.fullmatch(r"[A-Za-z0-9_.-]+", p)
           or SECRET_PATH.search(p) or p in CACHE_DIRS for p in parts):
        raise Refused("external_path")
    return name

def shell_git(repo, *args, network=False, timeout=60):
    env = {"PATH":os.defpath,"HOME":"/nonexistent","GIT_CONFIG_NOSYSTEM":"1",
           "GIT_CONFIG_GLOBAL":"/dev/null","GIT_TERMINAL_PROMPT":"0",
           "GIT_NO_REPLACE_OBJECTS":"1","GIT_NO_LAZY_FETCH":"1",
           "GIT_ALLOW_PROTOCOL":"https" if network else "",
           "GIT_OPTIONAL_LOCKS":"0"}
    if network:
        for key in ("HTTPS_PROXY","HTTP_PROXY","NO_PROXY","https_proxy","http_proxy","no_proxy",
                    "SSL_CERT_FILE","SSL_CERT_DIR"):
            if key in os.environ:
                env[key] = os.environ[key]
    command=["git","-C",str(repo),"-c","core.hooksPath=/dev/null","-c","credential.helper=",*args]
    try:
        res=subprocess.run(command,env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                           timeout=timeout,check=True)
    except (OSError,subprocess.SubprocessError):
        raise Refused("external_git_failed") from None
    return res.stdout

def checked_bytes(name, raw, tokens=()):
    path_allowed(name)
    if len(raw)>MAX_FILE or any(t and t in raw for t in tokens):
        raise Refused("external_file_limit_or_secret")
    if any(re.search(pattern,raw) for pattern in PATTERNS):
        raise Refused("external_secret_pattern")
    return raw

def manifest(files):
    return {p:digest(b) for p,b in sorted(files.items())}

def bounded(files):
    if len(files)>MAX_FILES or sum(map(len,files.values()))>MAX_TREE:
        raise Refused("external_workspace_limit")
    return files

def clone(url, root):
    url=repository_url(url)
    root=Path(root)
    # No checkout, filters, submodules, hooks or user credential helpers.
    shell_git(root.parent,"clone","--no-checkout","--depth=1","--no-recurse-submodules",
              "--",url,str(root),network=True,timeout=120)
    try:
        head=shell_git(root,"rev-parse","--verify","HEAD^{commit}").decode().strip()
    except Refused:
        # A genuine empty remote, not a branch resolution failure.
        refs=shell_git(root,"ls-remote","--heads",url,network=True)
        if refs.strip():
            raise Refused("repository_head_unavailable")
        head=None
    return head, snapshot(root,head)

def snapshot(repo, head):
    if head is None:
        return {}
    if re.fullmatch(r"[0-9a-f]{40}",head) is None:
        raise Refused("external_invalid_commit")
    data=shell_git(repo,"ls-tree","-r","-z","--full-tree",head)
    files={}
    for row in data.split(b"\0"):
        if not row: continue
        try:
            entry,name=row.split(b"\t",1)
            mode,kind,oid=entry.decode().split()
            p=path_allowed(name.decode())
        except (UnicodeError,ValueError):
            raise Refused("external_tree_entry") from None
        if mode!="100644" or kind!="blob":
            raise Refused("external_nonregular_or_executable_tree_entry")
        if int(shell_git(repo,"cat-file","-s",oid))>MAX_FILE:
            raise Refused("external_file_limit_or_secret")
        files[p]=checked_bytes(p,shell_git(repo,"cat-file","blob",oid))
        bounded(files)
    return files

def materialize(files, root):
    root=Path(root)
    root.mkdir(mode=0o700)
    for p,raw in bounded(files).items():
        path=root/path_allowed(p)
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(raw)

def inventory(root, *, tokens=()):
    root=Path(root)
    if root.is_symlink() or not root.is_dir():
        raise Refused("external_workspace_invalid")
    files={}
    for folder,dirs,names in os.walk(root,followlinks=False):
        for d in list(dirs):
            p=Path(folder)/d
            rel=p.relative_to(root).as_posix()
            if p.is_symlink() or not p.is_dir() or d==".git":
                raise Refused("external_symlink_or_git_metadata")
            if d in CACHE_DIRS:
                dirs.remove(d)
            else:
                path_allowed(rel)
        for n in names:
            path=Path(folder)/n
            rel=path.relative_to(root).as_posix()
            info=path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_mode&0o111 or info.st_nlink!=1 or info.st_size>MAX_FILE:
                raise Refused("external_nonregular_or_large")
            files[rel]=checked_bytes(rel,path.read_bytes(),tokens)
            bounded(files)
    return files

def seed_context(files, objective, commit):
    # Reuse the existing adaptive allocation for bounded text context. The
    # native Pi read/edit tools (not this seed) own the rest of the tree.
    selected={}
    for p,b in sorted(files.items()):
        if len(b)<=8192 and len(selected)<48 and b"\x00" not in b and b"\r" not in b:
            try: b.decode("utf-8")
            except UnicodeError: continue
            selected[p]=b
    if not selected:
        return {"mode":"native_discovery","edit_format":"native_tools","context":{"files":{},"map":{}}}
    snap=Snapshot(commit or "empty",selected,tuple(selected),frozenset())
    try:
        route=choose(snap,selected,RepositoryContext(snap),objective,8192)
        return {"mode":route.mode,"edit_format":route.edit_format,"context":route.context}
    except Refused:
        return {"mode":"native_discovery","edit_format":"native_tools","context":{"files":{},"map":{}}}

def review(repo, base, candidate, root):
    # A plain source bundle, no target mutation or remote push. A new local Git
    # commit is created with plumbing using a separate private index/worktree.
    root=Path(root)
    materialize(candidate,root/"review-tree")
    checkout=root/"review-tree"
    # Build the index directly from bytes, so attributes/filters and ignore
    # settings cannot alter the certifying source tree.
    shell_git(repo,"read-tree","--empty")
    for name,raw in sorted(candidate.items()):
        oid=shell_git(repo,"hash-object","-w","--no-filters",str(checkout/name)).decode().strip()
        shell_git(repo,"update-index","--add","--cacheinfo","100644",oid,name)
    tree=shell_git(repo,"write-tree").decode().strip()
    command=["-c","user.name=Fusion External Agent","-c","user.email=fusion-agent@example.invalid",
             "commit-tree",tree,"-m","Fusion candidate (verification only)"]
    if base: command+=["-p",base]
    commit=shell_git(repo,*command).decode().strip()
    if snapshot(repo,commit)!=candidate:
        raise Refused("external_review_tree_mismatch")
    shell_git(repo,"update-ref","refs/heads/fusion-review",commit)
    previous=base or shell_git(repo,"hash-object","-w","-t","tree","/dev/null").decode().strip()
    raw=shell_git(repo,"diff","--binary","--no-ext-diff","--no-textconv",previous,commit,"--")
    return commit,raw
