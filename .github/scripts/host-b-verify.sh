#!/usr/bin/env bash
# R-12: fresh Host B runner; independently verify Host A's sealed artifacts and
# execute the installed CLI with no network interface. No models or secrets.
set -euo pipefail
: "$IN_SHA" "$IN_TREE" "$PURPOSE" "$ART_ROOT" "$OUT" "$FUSION_REPO"
[[ "$IN_SHA" =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ -z "$IN_TREE" || "$IN_TREE" =~ ^[0-9a-f]{40}$ ]] || exit 2
case "$PURPOSE" in dry-run|official) ;; *) exit 2;; esac
if [[ "$PURPOSE" == official && -z "$IN_TREE" ]]; then exit 2; fi
command -v git-lfs
command -v strace
command -v sha256sum
command -v unshare
umask 077
mkdir -p "$OUT"
RECEIPT="$ART_ROOT/receipt"
PNPM="$ART_ROOT/pnpm"
NPM="$ART_ROOT/npm"
(cd "$RECEIPT" && sha256sum -c SHA256SUMS)
python3 - "$RECEIPT" <<'PY'
import json,os,pathlib,sys
p=pathlib.Path(sys.argv[1])
r=json.loads((p/"host-a-receipt.json").read_text())
i=json.loads((p/"inputs.json").read_text())
e=os.environ
expected={"head":e["IN_SHA"],"node":e["NODE_VERSION"],"corepack":e["COREPACK_VERSION"],
          "manager":"pnpm@"+e["PNPM_VERSION"],"arch":"x64"}
for k,v in expected.items():
 if i.get(k)!=v:raise SystemExit("Host A cache identity mismatch: "+k)
if r.get("head")!=e["IN_SHA"] or r.get("purpose")!=e["PURPOSE"]:raise SystemExit("Host A identity mismatch")
if e["IN_TREE"] and r.get("tree")!=e["IN_TREE"]:raise SystemExit("Host A tree mismatch")
if e["PURPOSE"]=="official" and (r.get("official") is not True or not r.get("tree_pinned")):
 raise SystemExit("Dry-run or unpinned artifacts cannot become official")
if r.get("node")!=e["NODE_VERSION"] or r.get("pnpm")!=e["PNPM_VERSION"]:
 raise SystemExit("Host A toolchain identity mismatch")
if r.get("workflow",{}).get("repository")!="gchalono/Fusion":raise SystemExit("Foreign receipt")
if str(r.get("workflow",{}).get("run_id"))!=e.get("GITHUB_RUN_ID"):
 raise SystemExit("Host A receipt was not produced by this exact workflow run")
print("PASS Host A receipt, toolchain, exact source and purpose identity")
PY
NODE_TAR="node-$NODE_VERSION-linux-x64.tar.xz"
(cd "$RECEIPT" && sha256sum -c node-tarball.sha256)
sudo mkdir -p /opt/fusion-node
sudo tar -C /opt/fusion-node --strip-components=1 -xJf "$RECEIPT/$NODE_TAR"
NODE_BIN=/opt/fusion-node/bin
test "$("$NODE_BIN/node" --version)" = "$NODE_VERSION"
sudo mkdir -p /srv
sudo chown "$(id -u):$(id -g)" /srv
CACHE="/srv/fusion-cache-$IN_SHA"
cp "$PNPM/fusion-cache-$IN_SHA.tar" "/srv/fusion-cache-$IN_SHA.tar"
cp "$NPM/fusion-cache-$IN_SHA.npm.tar" "/srv/fusion-cache-$IN_SHA.npm.tar"
(cd /srv && sha256sum -c "$PNPM/fusion-cache-$IN_SHA.tar.sha256")
(cd /srv && sha256sum -c "$NPM/fusion-cache-$IN_SHA.npm.tar.sha256")
python3 - "$RECEIPT/host-a-receipt.json" "/srv/fusion-cache-$IN_SHA.tar" "/srv/fusion-cache-$IN_SHA.npm.tar" <<'PY'
import hashlib,json,pathlib,sys
r=json.loads(pathlib.Path(sys.argv[1]).read_text())
for k,path in zip(("cache_tar_sha256","npm_cache_tar_sha256"),sys.argv[2:]):
 h=hashlib.sha256()
 with open(path,"rb") as f:
  for p in iter(lambda:f.read(1048576),b""):h.update(p)
 if h.hexdigest()!=r.get(k):raise SystemExit("Host A archive digest mismatch: "+k)
print("PASS all cache archives verified against sealed receipt")
PY
tar -C /srv -xf "/srv/fusion-cache-$IN_SHA.tar"
tar -C "$CACHE" -xf "/srv/fusion-cache-$IN_SHA.npm.tar"
cmp "$CACHE/inputs.json" "$RECEIPT/inputs.json"
mkdir -p "$CACHE/home/tmp" "$OUT/install"
# Match Host A build checkout path byte-for-byte: source provenance stamps
# otherwise embed different absolute paths despite identical Git commits.
SOURCE="/srv/fusion-pack-$IN_SHA"
git clone --quiet "$FUSION_REPO" "$SOURCE"
git -C "$SOURCE" checkout --quiet --detach "$IN_SHA"
git -C "$SOURCE" lfs install --local
test "$(git -C "$SOURCE" rev-parse HEAD)" = "$IN_SHA"
TREE="$(git -C "$SOURCE" rev-parse 'HEAD^{tree}')"
export TREE
test -z "$IN_TREE" || test "$TREE" = "$IN_TREE"
source_status="$(cd "$SOURCE" && GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git status --porcelain)"
test -z "$source_status"
# The exact commit's Git author/committer-independent epoch is stable across runners.
export SOURCE_DATE_EPOCH="$(git -C "$SOURCE" show -s --format=%ct "$IN_SHA")"
[[ "$SOURCE_DATE_EPOCH" =~ ^[0-9]+$ ]] || exit 1
# Host B's package managers and installed CLI are run ONLY under unshare -n.
# Neither a missing namespace nor missing strace has a host-network fallback.
offline() {
 local label="$1"; shift
 sudo unshare -n runuser -u "$(id -un)" -- env -i \
   HOME="$CACHE/home" TMPDIR="$CACHE/home/tmp" PATH="$CACHE/bin:$NODE_BIN:/usr/bin:/bin" \
   COREPACK_HOME="$CACHE/corepack" COREPACK_ENABLE_NETWORK=0 COREPACK_DEFAULT_TO_LATEST=0 \
   CI=true LANG=C.UTF-8 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
   GIT_TERMINAL_PROMPT=0 npm_config_userconfig=/dev/null npm_config_offline=true \
   ELECTRON_SKIP_BINARY_DOWNLOAD=1 PI_OFFLINE=1 NODE_OPTIONS=--max-old-space-size=8192 \
   FUSION_CLI_FULL_PACKAGE=1 SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
   strace -ff -e trace=network,execve -o "$OUT/strace-$label" "$@"
}
# FNXC:ReleaseReproducibility 2026-12-22-18:57:
# Claude sessions cannot download Actions artifacts (blob storage is refused by the session proxy), so every
# failure diagnostic needed to find a root cause must also reach the job log: differing archive members, the
# embedded engine build stamp, and which stage/program attempted which network destination. execve is traced
# only to attribute a connect() to a program; the fail-closed attempt count is unchanged.
cd "$SOURCE"
offline install "$NODE_BIN/node" scripts/fn-reproduce.mjs offline "$CACHE" 2>&1 | tee "$OUT/offline.log"
grep -qx "PASS offline $IN_SHA" "$OUT/offline.log"
offline build "$CACHE/bin/pnpm" build 2>&1 | tee "$OUT/build.log"
offline pack "$CACHE/bin/pnpm" --filter @runfusion/fusion pack 2>&1 | tee "$OUT/pack.log"
test "$(find "$SOURCE" -name 'runfusion-fusion-*.tgz' -type f | wc -l)" -eq 1
HOSTB_TGZ="$(find "$SOURCE" -name 'runfusion-fusion-*.tgz' -type f | head -n 1)"
package_status="$(GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git status --porcelain --untracked-files=no)"
test -z "$package_status"
# Preserve failure-path identity before the strict byte comparison. This is
# diagnostic evidence only, never an alternative acceptance criterion.
sha256sum "$HOSTB_TGZ" > "$OUT/host-b-tgz.sha256"
cp "$HOSTB_TGZ" "$OUT/host-b-package.tgz"
python3 - "$RECEIPT" "$HOSTB_TGZ" "$OUT/package-comparison.json" <<'PY'
import hashlib,json,pathlib,sys,tarfile
receipt,host_b,out=map(pathlib.Path,sys.argv[1:])
host_a=next(receipt.glob("runfusion-fusion-*.tgz"),None)
def sha(path):
 h=hashlib.sha256()
 with path.open("rb") as f:
  for chunk in iter(lambda:f.read(1048576),b""):h.update(chunk)
 return h.hexdigest()
def inspect(path):
 with path.open("rb") as f: gzip_header=f.read(10).hex()
 members=[]
 with tarfile.open(path,"r:gz") as archive:
  for m in archive:
   item={"name":m.name,"size":m.size,"mode":m.mode,"uid":m.uid,
         "gid":m.gid,"mtime":m.mtime,"type":str(m.type),"linkname":m.linkname,
         "pax_headers":m.pax_headers}
   if m.isfile():
    h=hashlib.sha256()
    with archive.extractfile(m) as f:
     for chunk in iter(lambda:f.read(1048576),b""):h.update(chunk)
    item["content_sha256"]=h.hexdigest()
   members.append(item)
 return gzip_header,members
expected=(receipt/"host-a-tgz.sha256").read_text().split()[0]
result={"schema":"fusion-r12-package-diagnostic-v1","expected_host_a_sha256":expected,
        "host_b_sha256":sha(host_b),"host_a_archive_available":host_a is not None,
        "byte_identical":sha(host_b)==expected}
if host_a:
 result["host_a_archive_sha256"]=sha(host_a)
 headers=[];manifests=[]
 for p in (host_a,host_b):
  header,manifest=inspect(p);headers.append(header);manifests.append(manifest)
 result["gzip_headers"]=headers
 result["same_member_order"]=[m["name"] for m in manifests[0]]==[m["name"] for m in manifests[1]]
 left={m["name"]:m for m in manifests[0]}
 right={m["name"]:m for m in manifests[1]}
 result["changed_members"]=[{"name":n,"fields":sorted(k for k in set(left.get(n,{}))|set(right.get(n,{})) if left.get(n,{}).get(k)!=right.get(n,{}).get(k))}
   for n in sorted(set(left)|set(right)) if left.get(n)!=right.get(n)]
 result["changed_member_count"]=len(result["changed_members"])
out.write_text(json.dumps(result,sort_keys=True,indent=2)+"\n")
print("Host B tarball SHA256:",result["host_b_sha256"])
print("Package diagnostic saved; byte identical:",result["byte_identical"])
import re
def stamps(path):
 found={}
 with tarfile.open(path,"r:gz") as archive:
  for name in ("package/dist/bin.js","package/dist/extension.js"):
   try: text=archive.extractfile(name).read().decode("utf-8")
   except KeyError: continue
   # Escape-aware literal match: esbuild may emit the stamp in ', " or ` quotes.
   m=re.search(r"ENGINE_BUILD_STAMP_TEXT = (['\"`])((?:\\.|(?!\1).)*)\1",text)
   try:
    raw=m.group(2)
    found[name]=json.loads(json.loads('"'+raw+'"') if m.group(1)=='"' else raw)
   except Exception as error:
    # Unparseable or absent stamp: recorded as None, which the dirty gate treats as not clean.
    found[name]=None; print("stamp unreadable in",name,type(error).__name__)
 return found
result["host_b_engine_build_stamps"]=stamps(host_b)
if host_a: result["host_a_engine_build_stamps"]=stamps(host_a)
out.write_text(json.dumps(result,sort_keys=True,indent=2)+"\n")
print("Host B engine build stamps:",json.dumps(result["host_b_engine_build_stamps"],sort_keys=True))
if result["host_b_sha256"]!=expected:
 print("::group::Host A/B package difference (diagnostic only)")
 print("Host A engine build stamps:",json.dumps(result.get("host_a_engine_build_stamps"),sort_keys=True))
 print("gzip headers:",result.get("gzip_headers"),"same member order:",result.get("same_member_order"))
 print("changed member count:",result.get("changed_member_count"))
 for c in result.get("changed_members",[])[:200]: print("changed:",c["name"],",".join(c["fields"]))
 print("::endgroup::")
 raise SystemExit("Host B package differs from Host A")
print("PASS Host A and B byte-identical CLI packages")
PY
# M3 acceptance also requires a clean-source attestation in the reproduced bytes. Checked after the
# installed-CLI and network stages so one run reports every failure; enforced before the receipt.
engine_dirty="$(python3 - "$OUT/package-comparison.json" <<'PY'
import json,sys
s=json.load(open(sys.argv[1]))["host_b_engine_build_stamps"]
vals={k:(v or {}).get("engineDirty") for k,v in s.items()}
print("false" if vals and all(v is False for v in vals.values()) else "not-false:"+json.dumps(vals,sort_keys=True))
PY
)"
# FNXC:ReleaseReproducibility 2026-12-22-19:20:
# Optional native dependencies run node-gyp during the global install. Without local headers node-gyp fetches them
# from nodejs.org: 8 refused DNS attempts in run 51071019863, and the failed builds left 390 packages against
# Host A's 393. Headers come from the sha256-verified Node tarball already extracted here, never from the network.
test -f /opt/fusion-node/include/node/node.h
offline npm "$NODE_BIN/npm" install --offline --nodedir=/opt/fusion-node -g --prefix "$OUT/install" --cache "$CACHE/npm" "$HOSTB_TGZ" 2>&1 | tee "$OUT/npm-install.log"
offline help "$OUT/install/bin/fn" run --help > "$OUT/fn-help.txt" 2>&1
grep -qi resume "$OUT/fn-help.txt"
sha256sum "$HOSTB_TGZ" > "$OUT/host-b-tgz.sha256"
# strace proves no sandboxed package manager attempted an outbound TCP
# connection even though the empty network namespace would have blocked it.
# Emit only the number of attempts; never upload raw process traces.
# Parse syscall receipts with a fixed fail-closed parser. An absent or unreadable trace is not zero attempts.
trace_files=("$OUT"/strace-*)
test -f "${trace_files[0]}" || { echo "::error::Host B network syscall traces are absent"; exit 1; }
# Each of the five offline stages must produce at least one trace. A partial
# strace upload must not be interpreted as a complete network-negative proof.
for stage in install build pack npm help; do
  stage_traces=("$OUT"/"strace-$stage".*)
  test -f "${stage_traces[0]}" || { echo "::error::Missing $stage network trace"; exit 1; }
done
attempts="$(python3 - "${trace_files[@]}" <<'PY'
import pathlib,re,sys
attempts=0
for raw in sys.argv[1:]:
    trace=pathlib.Path(raw)
    if not trace.is_file() or trace.is_symlink(): raise SystemExit("unsafe or missing network trace")
    program="(inherited)"
    for line in trace.read_text(encoding="utf-8").splitlines():
        exe=re.match(r'execve\("([^"]*)"', line)
        if exe and not line.rstrip().endswith("ENOENT (No such file or directory)"): program=exe.group(1)
        if not re.search(r"\bconnect\(", line) or not re.search(r"\bAF_INET(?:6)?\b", line): continue
        if 'sin_addr=inet_addr("127.0.0.1")' in line or 'sin6_addr=inet_pton(AF_INET6, "::1")' in line: continue
        attempts+=1
        # Diagnostic attribution goes to stderr; stdout remains exactly the count.
        dest=re.search(r"\{sa_family=[^}]*\}", line)
        print("network attempt:", trace.name, program, dest.group(0) if dest else line[:200], line.rsplit("=",1)[-1].strip(), file=sys.stderr)
print(attempts)
PY
)"
test "$attempts" -eq 0 || { echo "::error::offline command attempted $attempts non-loopback network connections"; exit 1; }
printf 'outbound_network_connect_attempts=%s\n' "$attempts" > "$OUT/network-audit.txt"
test "$engine_dirty" = false || { echo "::error::reproduced package does not attest a clean source: $engine_dirty"; exit 1; }
python3 - "$OUT" <<'PY'
import datetime,json,os,pathlib,sys
p=pathlib.Path(sys.argv[1])
r={"schema":"fusion-host-b-v1","sha":os.environ["IN_SHA"],"tree":os.environ["TREE"],
   "purpose":os.environ["PURPOSE"],"official":os.environ["PURPOSE"]=="official",
   "networkIsolation":"sudo unshare -n; strace -ff network syscalls",
   "separateRunner":True,"sourceClean":True,"byteIdenticalTarball":True,
   "offlinePackageInstall":True,"installedCliHelp":True,
   "outboundNetworkConnectAttempts":int((p/"network-audit.txt").read_text().split("=")[1].strip()),
   "tarballSha256":(p/"host-b-tgz.sha256").read_text().split()[0],
   "at":datetime.datetime.now(datetime.timezone.utc).isoformat()}
(p/"host-b-receipt.json").write_text(json.dumps(r,indent=2,sort_keys=True)+"\n")
print(json.dumps(r,sort_keys=True))
PY
(cd "$OUT" && sha256sum host-b-receipt.json host-b-tgz.sha256 network-audit.txt > SHA256SUMS)
echo "PASS Host B purpose=$PURPOSE source=$IN_SHA tree=$TREE"
