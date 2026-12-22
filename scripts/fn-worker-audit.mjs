import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { commandSandbox, runSandboxed, sandboxInvocation } = await import(new URL("sandbox.ts",src));
const root = mkdtempSync(join(tmpdir(), "fn-worker-"));
try {
  const cwd=join(root,"repo");
  mkdirSync(cwd);
  mkdirSync(join(cwd,".git"));
  writeFileSync(join(cwd,".git","config"),"private");
  writeFileSync(join(root,"ledger"),"reserved");
  symlinkSync(join(root,"ledger"), join(cwd,"link"));
  symlinkSync(root,join(cwd,"badmount"));
  const spec={cwd,writable:[cwd]};
  const no={kind:"none"};
  await assert.rejects(runSandboxed(no,"touch escaped",spec,{}),/no OS sandbox/);
  assert(!existsSync(join(cwd,"escaped")));
  for (const kind of ["bwrap","unshare"]) {
    const cap={kind,executable:"/usr/bin/"+kind};
    assert.throws(()=>sandboxInvocation(cap,"true",{...spec,writable:[cwd,join(cwd,"badmount")]},root),/unsafe/);
    const {args}=sandboxInvocation(cap,"true",spec,root);
    assert(!args.join(" ").includes("--ro-bind / /"));
    assert(!args.join(" ").includes("--rbind -o ro=recursive / "));
  }
  console.log("PASS absent sandbox refused, symlink mounts refused, no host root bind");
  const cap=await commandSandbox();
  console.log(cap);
  if (cap.kind==="none") throw Error("isolation tests UNEXECUTED");
  const filters = Number(readFileSync("/proc/self/status","utf8").match(/Seccomp_filters:\s+(\d+)/)?.[1] ?? 0);
  const child = `import os, socket, subprocess, pathlib, re
from pathlib import Path
assert all(k not in os.environ for k in ['OPENAI_API_KEY','GH_TOKEN','AWS_SECRET_ACCESS_KEY','LD_PRELOAD','PYTHONPATH','HTTPS_PROXY'])
for path in ['link','../ledger','.git/config','/etc/passwd','/proc/1/root/etc/passwd','/run/docker.sock']:
    assert not Path(path).exists(),path
for path in ['link','../ledger','.git/config']:
    try: Path(path).write_text('changed')
    except OSError: pass
    else: raise RuntimeError(path)
status=Path('/proc/self/status').read_text()
assert int(re.search(r'Seccomp_filters:\\s+(\\d+)',status)[1]) > ${filters}
assert int(re.search(r'CapEff:\\s+(\\w+)',status)[1],16)==0
assert int(re.search(r'NoNewPrivs:\\s+(\\d+)',status)[1])==1
for family in [socket.AF_INET,socket.AF_INET6,socket.AF_UNIX]:
    try: socket.socket(family)
    except PermissionError: pass
    else: raise RuntimeError('socket allowed')
subprocess.run(['/bin/sh','-c','test ! -r ../ledger && test -z "$GH_TOKEN" && echo ok > marker'],check=True)
print("PASS subprocess, seccomp, credentials, parent, symlink, git, controller ledger, sockets")`;
  writeFileSync(join(cwd,"child.py"),child);
  const result=await runSandboxed(cap,"sh -c 'python3 child.py'",spec,{timeoutMs:10000,env:{GH_TOKEN:"fake",OPENAI_API_KEY:"fake",AWS_SECRET_ACCESS_KEY:"fake",PYTHONPATH:"fake",HTTPS_PROXY:"fake",LD_PRELOAD:"fake"}});
  console.log(result.output);
  assert.equal(result.exitCode,0);
  assert.equal(readFileSync(join(cwd,"marker"),"utf8"),"ok\n");
  assert.equal(readFileSync(join(root,"ledger"),"utf8"),"reserved");
  assert.equal(readFileSync(join(cwd,".git","config"),"utf8"),"private");
} finally { rmSync(root,{recursive:true,force:true}); }
