// FNXC:AutonomousRunDelivery 2026-12-21-22:02: Require a fresh, exact PR identity even when branch metadata matches.
import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const {fetchPullRequest,pullRequestMismatch}=await import(new URL("github.ts",src));
const expected={owner:"test",repo:"app",head:"run",base:"main",commit:"a".repeat(40),draft:false};
const url="https://github.com/test/app/pull/7";
const good={url,headRepo:"test/app",baseRepo:"test/app",headSha:expected.commit,headRef:"run",baseRef:"main",state:"open",merged:false,draft:false};
const dir=mkdtempSync(join(tmpdir(),"pr-audit-"));
const old=process.env.PATH;
try{
  writeFileSync(join(dir,"gh"),'#!/bin/sh\n[ "$2" = repos/test/app/pulls/7 ] || exit 8\n/bin/cat response\n',{mode:0o700});
  process.env.PATH=dir;
  const respond=data=>writeFileSync(join(dir,"response"),JSON.stringify(data));
  respond(good);
  assert.deepEqual(pullRequestMismatch(await fetchPullRequest(url,dir),expected),[]);
  for (const change of [{baseRepo:"other/app"},{baseRepo:null},{state:"closed"},{merged:true},{merged:null},{draft:true},{headRef:"replacement"},{baseRef:"dev"},{headSha:"b".repeat(40)},{headRepo:"fork/app"}]) {
    respond({...good,...change});
    assert.ok(pullRequestMismatch(await fetchPullRequest(url,dir),expected).length);
  }
  respond({...good,url:"https://github.com/test/app/pull/8"});
  await assert.rejects(fetchPullRequest(url,dir),/identity/);
  assert.ok(pullRequestMismatch({...good,url:"https://github.com/other/app/pull/7"},expected).length);
  respond({...good,url:"https://api.github.com/repos/test/app/pulls/7",html_url:url});
  assert.equal((await fetchPullRequest(url,dir)).url,url);
  console.log("PASS saved PR drift, canonical browser URL, exact repository and returned number");
}finally{process.env.PATH=old;rmSync(dir,{recursive:true,force:true});}
