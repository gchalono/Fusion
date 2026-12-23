// FNXC:AutonomousRunProvenance 2026-12-22-01:35: exercise Git's parser and a real linked worktree with no global identity.
import {src} from "./fn-audit-loader.mjs";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
const {collectProvenance,commitTrailers,checkStaleBuild}=await import(new URL("provenance.ts",src));
const {engineBuildStampText}=await import("../packages/cli/build/engine-build-stamp.ts");
const task="Do Z.\n---\nNotes: more\nOwner: someone";
const base={runId:"run-4",attempt:1,task,repo:"r",models:{},config:{},stamp:null};
const manifest=await collectProvenance(base);
const sourceRoot=fileURLToPath(new URL("../",import.meta.url));
const sourceRevision=existsSync(join(sourceRoot,".git"))
  ? execFileSync("git",["rev-parse","--verify","HEAD^{commit}"],{cwd:sourceRoot,encoding:"utf8",env:{PATH:"/usr/bin:/bin"}}).trim()
  : "unknown";
const trailer=commitTrailers(manifest);
assert.equal(trailer.split("Fusion-Engine-Commit: ")[1].split("\n")[0].replace(/-dirty$/,""),sourceRevision);
console.log("actual source revision",sourceRevision);
const msg="Title\n\nAssignment:\n"+task+"\n\n"+trailer+"\n";
const errors=[];
const binaries=["/usr/bin/git","/usr/local/bin/git"].filter(existsSync);
assert(binaries.length>0,"no system Git for parser checks");
for(const bin of binaries){
  const dir=mkdtempSync(join(tmpdir(),"fn-trailer-"));
  try {
    const git=(args,cwd=dir,input)=>execFileSync(bin,["-c","user.name=fixture","-c","user.email=fixture@example.invalid",...args],{cwd,input,env:{PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    git(["init","--template=","-q","-b","main"]);
    git(["commit","--allow-empty","-qm",msg]);
    const parsed=git(["log","-1","--format=%(trailers:only,unfold)"]);
    const simple=git(["interpret-trailers","--parse"],dir,"Title\n\n"+trailer+"\n");
    console.log(git(["--version"]),{parsed,simple});
    try{
      for(const result of [parsed,simple]){
        assert(result.includes("Fusion-Engine-Commit: "+sourceRevision));
        assert.equal(result,trailer);
        assert(!result.includes("Owner: someone"));
      }
    }catch(e){errors.push(e.message)}
    const wt=join(dir,"feature");
    git(["worktree","add","-q","-b","feature",wt]);
    const head=git(["rev-parse","HEAD"],wt);
    process.env.GIT_DIR="/invalid";
    process.env.GIT_WORK_TREE="/invalid";
    const stamp=JSON.parse(engineBuildStampText(join(wt,"engine.ts")));
    if(stamp.engineCommit!==head || stamp.engineDirty!==false)errors.push("build lost HEAD under inherited environment");
    const m=await collectProvenance({...base,invoker:{name:"fixture",packageDir:wt}});
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
    const parsedFixture=git(["interpret-trailers","--parse"],wt,"Title\n\n"+commitTrailers(m)+"\n");
    assert.match(parsedFixture,/Fusion-Engine-Commit: [a-f0-9]{40}(-dirty)?/);
    assert(parsedFixture.split("\n").includes("Fusion-Engine-Commit: "+head));
    assert.equal(m.fusion.checkout.head,head);
    assert.equal(m.fusion.checkout.branch,"feature");
    assert.equal(m.fusion.checkout.worktree,true);
    assert.equal(m.fusion.checkout.dirty,false);
    writeFileSync(join(wt,"new"),"1");
    const dirty=await collectProvenance({...base,invoker:{name:"fixture",packageDir:wt}});
    assert.equal(dirty.fusion.checkout.dirty,true);
    const absent=await checkStaleBuild(join(dir,"missing"),{engineCommit:head,engineSourceFile:"x",builtAt:"x"});
    if(!absent.length)errors.push("missing checkout accepted");
  }finally{rmSync(dir,{recursive:true,force:true});}
}
assert.deepEqual(errors,[]);
console.log("PASS Git trailer parsing, source HEAD, linked dirty worktree, missing checkout refused");
