import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,symlinkSync,chmodSync,renameSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
const {assertScope,checkSourceTree}=await import(new URL("source-scope.ts",src));
const {stagedCandidate}=await import(new URL("workspace.ts",src));
const dir=mkdtempSync(join(tmpdir(),"fn-scope-"));
const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8"}).trim();
const write=(path,content)=>writeFileSync(join(dir,path),content);
try {
  git("init","-q");write("source.py","old\n");write("support.txt","other\n");
  git("add",".");git("-c","user.name=t","-c","user.email=t@example.org","commit","-qm","base");
  const baseCommit=git("rev-parse","HEAD");
  const scope={task:"synthetic",baseCommit,baseFiles:["source.py","support.txt"],changes:{"source.py":"M","extra.py":"A"}};
  const ws={dir,baseCommit};
  assertScope(scope,ws,scope.task);
  assert.throws(()=>assertScope(scope,ws,"other"));
  await assert.rejects(checkSourceTree(ws,{...scope,baseFiles:["source.py"]}));
  await checkSourceTree(ws,scope);
  write("source.py","ok\n");
  const {tree}=await stagedCandidate(ws);
  assert.equal(await checkSourceTree(ws,scope,tree),tree);
  const bad=[
    ()=>write("support.txt","new"),()=>write("extra.py","other\n"),
    ()=>renameSync(join(dir,"support.txt"),join(dir,"extra.py")),
    ()=>write("src\tfile","x"),()=>write("src\nfile","x"),
    ()=>symlinkSync("support.txt",join(dir,"extra.py")),
    ()=>chmodSync(join(dir,"source.py"),0o755),()=>write("source.py",Buffer.from([0,1,2])),
    ()=>{mkdirSync(join(dir,".github/workflows"),{recursive:true});write(".github/workflows/new.yml","x");},
    ()=>write("other.ts","x")
  ];
  for(const change of bad){
    git("reset","--hard","-q","HEAD");git("clean","-fdq");change();
    await assert.rejects(checkSourceTree(ws,scope,(await stagedCandidate(ws)).tree));
  }
  git("reset","--hard","-q","HEAD");git("clean","-fdq");
  git("update-index","--add","--cacheinfo","160000",baseCommit,"extra.py");
  await assert.rejects(checkSourceTree(ws,scope,git("write-tree")));
  for(const path of [".github/workflows/new.yml",".nuxt/build",".eslintcache","foo.tsbuildinfo","../x"])assert.throws(()=>assertScope({...scope,changes:{[path]:"A"}},ws,"synthetic"));
  console.log("PASS exact original-base scope and regular edit, refused missing access, wrong task, copy, rename, tabs, LF, symlink, modes, binary, CI, gitlink, generated and unrelated edits");
}finally{rmSync(dir,{recursive:true,force:true});}
