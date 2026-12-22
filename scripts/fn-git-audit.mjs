import { src } from "./fn-audit-loader.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const {prepareWorkspace, diffAgainstBase}=await import(new URL("workspace.ts",src));
const root=mkdtempSync(join(tmpdir(),"fn-git-"));
try {
  const base=join(root,"base"), mark=join(root,"marker"), config=join(root,"config");
  mkdirSync(base);
  const git=(...args)=>execFileSync("git",args,{cwd:base});
  git("init","-q","-b","main");
  writeFileSync(join(base,"app.txt"),"ok\n");
  writeFileSync(join(base,".gitattributes"),"*.txt filter=fixture\n");
  git("add",".");
  git("-c","user.name=f","-c","user.email=f@example.com","commit","-qm","base");
  mkdirSync(join(root,"hooks"));
  writeFileSync(join(root,"hooks","post-checkout"),'#!/bin/sh\necho checkout >> "' +mark+'"\n',{mode:0o700});
  writeFileSync(config,'[filter "fixture"]\n smudge = echo smudge >> '+mark+' && cat\n[core]\n hooksPath = '+root+'/hooks\n');
  process.env.GIT_CONFIG_GLOBAL=config;
  const prepare=dir=>prepareWorkspace({repo:base,dir:join(root,dir),branch:"test"});
  let err;
  try {await prepare("bad")} catch(e){err=e}
  console.log({controllerHookOrFilterExecuted:existsSync(mark),error:err?.message});
  assert(!existsSync(mark));
  assert.match(err?.message??"",/filter/);
  delete process.env.GIT_CONFIG_GLOBAL;
  git("rm","-q",".gitattributes");
  git("-c","user.name=f","-c","user.email=f@example.com","commit","-qm","regular");
  process.env.GIT_CONFIG_GLOBAL=config;
  const ws=await prepare("good");
  for(const path of ["test.tsbuildinfo",".next/out",".nuxt/build",".eslintcache","app.txt"]) {
    mkdirSync(join(ws.dir,path,".."),{recursive:true});writeFileSync(join(ws.dir,path),"new\n");
  }
  const diff=await diffAgainstBase(ws);
  assert.match(diff,/app.txt/);
  assert.doesNotMatch(diff,/tsbuildinfo|\.next|\.nuxt|eslintcache/);
  assert(!existsSync(mark));
  console.log("PASS clean checkout, hook/filter canaries and actual Git staging");
} finally {rmSync(root,{recursive:true,force:true});}
