// FNXC:AutonomousRunSandbox 2026-12-22-01:37: independent host controls and real namespace worker process trees.
import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer,connect} from "node:net";
import {tmpdir} from "node:os";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {registerHooks} from "node:module";
const {commandSandbox,runSandboxed}=await import(new URL("sandbox.ts",src));
const cap=await commandSandbox();
console.log("actual sandbox",cap);
assert.notEqual(cap.kind,"none","no working namespace backend");
const root=mkdtempSync(join(tmpdir(),"runtime-audit-"));
const server=createServer(socket=>socket.end("loopback-ok"));
try {
  server.listen({host:"::1",port:0,ipv6Only:true});
  await once(server,"listening");
  const socket=connect({host:"::1",port:server.address().port,family:6});
  let data="";
  for await (const chunk of socket) data+=chunk;
  assert.equal(data,"loopback-ok");
  console.log("PASS host IPv6 positive control on ::1");
  const dirs=["worker-a","worker-b"].map(name=>join(root,name));
  writeFileSync(join(root,"ledger"),"reserved");
  for (const dir of dirs) {
    mkdirSync(dir);
    writeFileSync(join(dir,"token"),dir);
    writeFileSync(join(dir,"probe.py"),[
      "import os,sys,socket,subprocess,time,pathlib",
      "P=pathlib.Path",
      "assert P('token').read_text()==os.getcwd()",
      "assert not P(sys.argv[1]).exists() and not P('../ledger').exists()",
      "assert not any(os.getenv(k) for k in ['OPENAI_API_KEY','GH_TOKEN','AWS_SESSION_TOKEN'])",
      "try: socket.socket(socket.AF_INET6,socket.SOCK_STREAM)",
      "except PermissionError: pass",
      "else: raise RuntimeError('IPv6 socket allowed')",
      "subprocess.run(['/bin/sh','-c','test ! -r ../ledger && test ! -r /proc/1/root/etc/passwd'],check=True)",
      "print('worker-ready',flush=True)",
      "time.sleep(.15)"
    ].join("\n"));
  }
  const run=(cwd,cmd,timeoutMs=10000)=>runSandboxed(cap,cmd,{cwd,writable:[cwd]},{timeoutMs});
  Object.assign(process.env,{GH_TOKEN:"synthetic",OPENAI_API_KEY:"synthetic",AWS_SESSION_TOKEN:"synthetic"});
  const result=await Promise.all(dirs.map((dir,i)=>run(dir,"python3 -I -S probe.py ../worker-"+(i?"a":"b")+"/token")));
  for(const r of result){assert.equal(r.exitCode,0,r.output);assert.equal(r.output.trim(),"worker-ready");}
  assert.equal(readFileSync(join(root,"ledger"),"utf8"),"reserved");
  console.log("PASS concurrent worker separation, IPv6 EPERM, child processes, credentials and controller ledger");
  const cwd=dirs[0];
  writeFileSync(join(cwd,"orphan.py"),`import os,sys,time,pathlib,subprocess
if len(sys.argv)>2:
    pathlib.Path(sys.argv[1]+'-ready').touch()
    time.sleep(.05 if sys.argv[1]=="control" else 3.0)
    pathlib.Path(sys.argv[1]+'-late').touch()
else:
    child=subprocess.Popen([sys.executable,'-I','-S',__file__,sys.argv[1],'child'],start_new_session=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    while not pathlib.Path(sys.argv[1]+'-ready').exists():
        assert child.poll() is None
        time.sleep(.01)
    if sys.argv[1]=="control": assert child.wait()==0
    if sys.argv[1]=='timed': time.sleep(20)
`);
  const control=await run(cwd,"python3 -I -S orphan.py control");
  assert.equal(control.exitCode,0,control.output);
  assert(existsSync(join(cwd,"control-late")));
  const normal=await run(cwd,"python3 -I -S orphan.py early");
  assert.equal(normal.exitCode,0,normal.output);
  assert(existsSync(join(cwd,"early-ready")));
  const timed=await run(cwd,"python3 -I -S orphan.py timed",1800);
  assert.equal(timed.timedOut,true,timed.output);
  assert(existsSync(join(cwd,"timed-ready")));
  await delay(2400);
  for(const label of ["early","timed"])assert(!existsSync(join(cwd,label+"-late")),label+" escaped launcher lifetime");
  console.log("PASS detached descendants started and left no delayed writes after normal exit and timeout");
  if(!cap.limits){
    // Substitute only missing build imports. The registry, transport and command paths may not be reached.
    registerHooks({resolve(name,context,next){
      if(name==="typescript" || name==="@fusion/core")return {shortCircuit:true,url:"data:text/javascript,export default {};export function resolveGlobalDirForHome(h){return h+'/.fusion'}"};
      if(name.endsWith("/auth/custom-providers.js"))return {shortCircuit:true,url:"data:text/javascript,export function readCustomProviders(){return []}"};
      return next(name,context);
    }});
    const {runAutonomousTask}=await import(new URL("pipeline.ts",src));
    let calls=0;
    const {state}=await runAutonomousTask({repo:cwd,task:"synthetic",runsRoot:join(root,"runs"),agentFactory:async()=>{calls++;throw Error("model started")}});
    assert.match(state.failureReason,/without enforced worker resource limits/);
    assert.equal(state.workspace,undefined);
    assert.equal(calls,0);
    console.log("PASS absent resource delegation blocks pipeline before checkout and sessions");
    console.log("UNEXECUTED kernel quota enforcement");
  }
}finally{server.close();rmSync(root,{recursive:true,force:true});}
