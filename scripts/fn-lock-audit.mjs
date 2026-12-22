import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { hostname, tmpdir } from "node:os";
const { BudgetGuard, recoverAbandonedBudgetBreakLock:recover, withLedgerLock }=await import(new URL("budget.ts",src));
const opts={maxCostUsd:1,pricing:{inputPer1M:1,outputPer1M:1,cacheWritePer1M:1},maxOutputTokensPerCall:1,ledgerCeilingUsd:1};
if(process.argv[2]==="worker"){
  const g=new BudgetGuard({...opts,ledgerPath:process.argv[3]},String(process.pid));
  process.send("ready");
  process.once("message",()=>{
    let outcome;
    try { outcome=g.reserve(750000,1).usd; } catch(e){outcome=e.name;}
    g.close();
    process.send({pid:process.pid,outcome},()=>process.disconnect());
  });
}else{
  const dir=mkdtempSync(join(tmpdir(),"fn-lock-"));
  const ledger=join(dir,"ledger"), breaker=ledger+".lock.break";
  try {
    const yes="all-budget-writers-stopped";
    const live={host:hostname(),pid:process.pid,token:"a".repeat(32),start:"incorrect"};
    writeFileSync(breaker,JSON.stringify(live));
    assert.throws(()=>recover(ledger,yes),/live/);
    assert(existsSync(breaker));
    for(const owner of ["",{...live,host:"other"},{...live,pid:-1},{...live,pid:4294967297}]){
      writeFileSync(breaker,owner===""?"":JSON.stringify(owner));
      assert.throws(()=>recover(ledger,yes));
      assert(existsSync(breaker));
    }
    const dead=spawnSync(process.execPath,["-e","process.stdout.write(String(process.pid))"],{encoding:"utf8"});
    assert.equal(dead.status,0);
    const old=JSON.stringify({...live,pid:Number(dead.stdout)});
    writeFileSync(breaker,old);
    assert.throws(()=>recover(ledger,"no"));
    assert.throws(()=>withLedgerLock(ledger,()=>assert.fail("admitted"),1),/break/);
    rmSync(breaker);
    writeFileSync(join(dir,"other"),old);
    symlinkSync(join(dir,"other"),breaker);
    assert.throws(()=>recover(ledger,yes));
    rmSync(breaker);writeFileSync(breaker,old);
    recover(ledger,yes);
    assert(!existsSync(breaker));
    console.log("PASS dead child recovery and refusal of live, malformed, remote, symlink, orphan and unconfirmed recovery");
    const workers=Array.from({length:6},()=>fork(process.argv[1],["worker",ledger],{timeout:20000}));
    await Promise.all(workers.map(w=>once(w,"message").then(([m])=>assert.equal(m,"ready"))));
    const results=await Promise.all(workers.map(w=>{const received=once(w,"message");w.send("reserve");return received.then(([m])=>m)}));
    assert.equal(new Set(results.map(r=>r.pid)).size,workers.length);
    assert.equal(results.filter(r=>r.outcome===0.750001).length,1);
    assert.equal(results.filter(r=>r.outcome==="BudgetExceededError").length,workers.length-1);
    const spent=Object.values(JSON.parse(readFileSync(ledger)).runs).reduce((v,r)=>v+r.pendingUsd+r.committedUsd,0);
    assert.equal(spent,0.750001);
    console.log("PASS independent processes synchronized before reservation",results,{spent});
  }finally{rmSync(dir,{recursive:true,force:true});}
}
