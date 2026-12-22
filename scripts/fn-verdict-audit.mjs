// FNXC:AutonomousRunReview 2026-12-21-22:05: replay independent malformed verdicts without an installed test runner.
import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
const {parseReview}=await import(new URL("prompts.ts",src));
const criterion={id:1,met:true,evidence:"observed"};
const control={verdict:"approve",summary:"ok",criteria:[criterion],findings:[]};
const verdict=(changes={},files=[])=>parseReview(JSON.stringify({...control,...changes}),["observed"],1,files).verdict;
assert.equal(verdict(),"approve");
for(const findings of [["broken"],[{}],{},[null]]) assert.equal(verdict({findings}),"revise");
for(const criteria of [[{...criterion,evidence:""}],[criterion,{...criterion,met:false}],[{...criterion,met:"true"}],[]])
  assert.equal(verdict({criteria}),"revise");
assert.equal(verdict({},["omitted"]),"revise");
assert.equal(verdict({inspected:["omitted"]},["omitted"]),"approve");
assert.equal(parseReview(JSON.stringify(control)+"\n"+JSON.stringify({verdict:"revise"}),["observed"]).verdict,"revise");
console.log("PASS control and omitted file attestation, malformed findings, empty evidence, duplicate criteria, contradictory verdicts");
