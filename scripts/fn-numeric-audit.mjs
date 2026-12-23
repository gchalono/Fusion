import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
const {measureFailure, detectRepairStagnation, failureSignature}=await import(new URL("stagnation.ts",src));
for (const token of ["1e999","-1e-999","-Infinity","NaN","1E309","2e-324","1e-500"]) {
  assert.equal(measureFailure("expected 1 actual "+token,1,false),"invalid",token);
}
assert.equal(measureFailure("assert "+"1 ".repeat(70)+"1e900",1,false),"invalid");
assert.equal(measureFailure("expected -1e308 actual 1e308",1,false),"invalid");
assert.equal(measureFailure("expected 0 actual 0e-999",1,false).distance,0);
assert.equal(measureFailure("expected 0 actual 5e-324",1,false).distance,Number.MIN_VALUE);
const attempts=xs=>xs.map((x,i)=>{
 const text="expected 0.0001 actual "+x;
 const m=measureFailure(text,1,false);
 return {outcome:"tests",signature:failureSignature(text,1,false),diffSha256:String(i),...(m==="invalid"?{invalidMeasurement:true}:{measurement:m})};
});
assert.equal(detectRepairStagnation(attempts(["1e999","1e-900","1e777"])).kind,"no_progress");
assert.equal(detectRepairStagnation(attempts(["1e999","1e999","1e999"])).kind,"repeated_test_failure");
assert.equal(detectRepairStagnation(attempts(["9e-3","1e-3","5e-4"])),undefined);
console.log("PASS overflow, arithmetic overflow, underflow, true zero, subnormal, measurement cap, nonfinite literals, three-attempt stop and scientific progress");
