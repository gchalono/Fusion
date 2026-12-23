// FNXC:AutonomousRunSandbox 2026-12-22-01:33: independent processes, distinct temp roots and interrupted owners.
import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import {fork, spawnSync} from "node:child_process";
import {once} from "node:events";
import {mkdtempSync,mkdirSync,rmSync,readdirSync,writeFileSync,utimesSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const {admitRun,withAdmissionLock,RUN_LIMITS,withRunScope,bindRunGroup,createWorkerGroup,retireRunGroup}=await import(new URL("worker-limits.ts",src));
const [mode,root]=process.argv.slice(2);
if(mode){
  const start=once(process,"message");
  process.send("ready");
  await start;
  await withAdmissionLock(root,async()=>{
    if(mode==="crash")process.exit(43);
    const sentinel=join(root,"occupied");
    mkdirSync(sentinel);
    try{await delay(40);}finally{rmSync(sentinel,{recursive:true});}
  });
  process.disconnect();
}else{
  const dir=mkdtempSync(join(tmpdir(),"admission-"));
  try {
    const delegation={version:2,roots:{unified:dir}};
    for(const change of [{pids:513},{memoryBytes:3*2**30+1},{cpuPeriodUs:99999},{cpuQuotaUs:400001},
      {cpuQuotaUs:Infinity},{pids:NaN},{memoryBytes:0}]){
      await assert.rejects(admitRun(delegation,{limits:{...RUN_LIMITS,...change}}),/invalid aggregate/);
    }
    await assert.rejects(admitRun(delegation,{maxRuns:5}),/invalid run capacity/);
    assert.deepEqual(readdirSync(dir),[]);
    console.log("PASS run ceiling enforced before any group writes including quota/period and invalid numbers");
    const {readThrottleCount}=await import(new URL("sandbox.ts",src));
    await assert.rejects(readThrottleCount(dir),/ENOENT/);
    for(const data of ["nr_periods 1","nr_throttled 1.2","nr_throttled -1","nr_throttled 1\nnr_throttled 2"]){
      writeFileSync(join(dir,"cpu.stat"),data);
      await assert.rejects(readThrottleCount(dir),/invalid CPU/);
    }
    writeFileSync(join(dir,"cpu.stat"),"usage_usec 123\nnr_throttled 9007199254740993\nthrottled_usec 20\n");
    assert.equal(await readThrottleCount(dir),9007199254740993n);
    console.log("PASS CPU counter rejects missing, ambiguous and invalid values and preserves large counts");
    await withRunScope(async()=>{
      let attempts=0;
      const run={delegation,dirs:[],async dispose(){if(++attempts===1) throw Error("cannot remove group");}};
      bindRunGroup(run);
      assert.throws(()=>bindRunGroup(run),/already admitted/);
      await assert.rejects(retireRunGroup({...run,delegation:{...delegation}}),/wrong run/);
      await assert.rejects(retireRunGroup(run),/cannot remove/);
      await assert.rejects(createWorkerGroup(delegation),/no longer accepts/);
      await retireRunGroup(run);
      await assert.rejects(createWorkerGroup(delegation),/no longer accepts/);
      assert.equal(attempts,2);
    });
    console.log("PASS cleanup failure propagates, remains retryable and seals scope against late commands");
    const gone=spawnSync("/bin/true").pid;
    const orphan="r-"+gone+"-aaaaaaaaaaaa";
    const roots={};
    for(const key of ["memory","pids","cpu"]){
      const path=roots[key]=join(dir,key);
      mkdirSync(join(path,orphan),{recursive:true});
      writeFileSync(join(path,orphan,"cgroup.procs"),"");
      writeFileSync(join(path,orphan,"cannot-remove"),"synthetic");
    }
    // The numeric PID is invisible, but a controller in another PID namespace
    // may still hold the run directory. Reclamation must not even be attempted.
    await withAdmissionLock(join(roots.memory,orphan),async()=>{
      await assert.rejects(admitRun({version:1,roots},{maxRuns:1,waitMs:0}),/already hold worker capacity/);
    });
    console.log("PASS contested run directory prevents reclamation even when owner PID is invisible");
    // Regular directories deliberately simulate a failed rmdir. They do not prove kernel limits.
    await assert.rejects(admitRun({version:1,roots},{waitMs:0}),/cleanup|ENOTEMPTY/);
    for(const root of Object.values(roots))assert.deepEqual(readdirSync(root),[orphan]);
    const missing={...roots,memory:join(dir,"absent")};
    await assert.rejects(admitRun({version:1,roots:missing},{waitMs:0}),/ENOENT/);
    console.log("PASS unreadable root and failed stale group cleanup block admission");
    let serial=0;
    const launch=mode=>{
      const tmp=join(dir,"private-"+serial++);
      mkdirSync(tmp);
      const child=fork(process.argv[1],[mode,dir],{env:{PATH:"/usr/bin:/bin",TMPDIR:tmp},timeout:15000});
      return {child,ready:once(child,"message"),exit:once(child,"exit")};
    };
    const crashed=launch("crash");
    await crashed.ready;
    crashed.child.send("go");
    assert.equal((await crashed.exit)[0],43);
    const workers=Array.from({length:8},()=>launch("contend"));
    await Promise.all(workers.map(w=>w.ready));
    await withAdmissionLock(dir,async()=>{
      utimesSync(dir,new Date(0),new Date(0));
      mkdirSync(join(dir,"occupied"));
      for(const w of workers)w.child.send("go");
      await delay(150);
      rmSync(join(dir,"occupied"),{recursive:true});
    });
    const exits=await Promise.all(workers.map(w=>w.exit));
    assert.ok(exits.every(([code])=>code===0),JSON.stringify(exits));
    console.log("PASS 8 independent contenders serialized across TMPDIRs, dead owner released, old mtime ignored");
  }finally{rmSync(dir,{recursive:true,force:true});}
}
