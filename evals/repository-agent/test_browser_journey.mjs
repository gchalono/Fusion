import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { EventEmitter } from "node:events";
import { validateScenario, verifyJourney } from "./browser_journey.mjs";
const require = createRequire(import.meta.url);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"></head>
<body><label for="item">Item</label><input id="item"><button id="add">Add item</button>
<div id="out"></div><script>
  document.querySelector('#add').addEventListener('click',()=>{
    document.querySelector('#out').textContent='Saved: '+document.querySelector('#item').value;
  });
</script></body></html>`;

test("scenario validation refuses external hosts and unrecognized instructions", () => {
  assert.throws(() => validateScenario({baseUrl:"https://example.com",steps:[{kind:"goto",path:"/"}]}));
  assert.throws(() => validateScenario({baseUrl:"http://127.0.0.1:8080",steps:[{kind:"goto",path:"//example.com"}]}));
  assert.throws(() => validateScenario({baseUrl:"http://127.0.0.1:8080",steps:[{kind:"eval",code:"1"}]}));
});

test("trusted loopback app: form success, missing expectation and console failure", async (t) => {
  let chromium;
  try { ({ chromium } = require("playwright-core")); }
  catch { t.skip("Playwright core not installed"); return; }
  const browserPath=process.env.FUSION_TEST_CHROMIUM || chromium.executablePath();
  if (!existsSync(browserPath)) { t.skip("Chromium executable not installed"); return; }
  const server=createServer((req,res)=>{
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
    res.end(req.url==="/error" ? html.replace("</body>","<script>console.error('fixture')</script></body>") : html);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({headless:true,executablePath:browserPath});
  t.after(()=>browser.close());
  const baseUrl="http://127.0.0.1:"+server.address().port;
  const steps=[{kind:"goto",path:"/"},{kind:"fill",label:"Item",value:"note"},
          {kind:"click",name:"Add item"},{kind:"expectText",text:"Saved: note"}];
  const correct=await verifyJourney(browser,{baseUrl,steps});
  assert.equal(correct.accepted,true);
  assert.equal(correct.completed,4);
  const wrong=await verifyJourney(browser,{baseUrl,steps:[...steps.slice(0,3),{kind:"expectText",text:"Incorrect"}]});
  assert.equal(wrong.accepted,false);
  const consoleFailure=await verifyJourney(browser,{baseUrl,steps:[{kind:"goto",path:"/error"}]});
  assert.equal(consoleFailure.accepted,false);
  assert.ok(consoleFailure.consoleErrors>0);
});

test("browser adapter control rejects redirect and external subresource, saves no raw page evidence", async () => {
  class Page extends EventEmitter {
    setDefaultTimeout() {}
    setDefaultNavigationTimeout() {}
    async goto(url) { this.address=url; await this.requestHandler(); }
    url() { return this.address; }
    async screenshot() { return Buffer.from("fixture-screen"); }
  }
  const page=new Page();
  const context=new EventEmitter();
  let intercepted;
  context.route=async (_pattern,fn)=>{ intercepted=fn; };
  context.routeWebSocket=async ()=>{};
  context.newPage=async ()=>page;
  context.close=async ()=>{};
  const browser={newContext:async ()=>context};
  let fetches=0,aborts=0,fulfills=0;
  const baseUrl="http://127.0.0.1:8765";
  const route=(url,status)=>({
    request:()=>({url:()=>url}),
    fetch:async options=>{assert.equal(options.maxRedirects,0); fetches++;return {status:()=>status};},
    abort:async ()=>{aborts++;},
    fulfill:async ()=>{fulfills++;},
  });
  const steps=[{kind:"goto",path:"/"}];
  page.requestHandler=async ()=>intercepted(route(baseUrl+"/",200));
  let screenshot;
  const ok=await verifyJourney(browser,{baseUrl,steps},{captureScreenshot:bytes=>{screenshot=bytes;}});
  assert.equal(ok.accepted,true);
  assert.equal(screenshot.toString(),"fixture-screen");
  assert.equal(fulfills,1);
  page.requestHandler=async ()=>intercepted(route("http://127.0.0.1:8766/",200));
  const external=await verifyJourney(browser,{baseUrl,steps});
  assert.equal(external.accepted,false);
  assert.equal(external.blockedRequests,1);
  page.requestHandler=async ()=>intercepted(route(baseUrl+"/",302));
  const redirect=await verifyJourney(browser,{baseUrl,steps});
  assert.equal(redirect.accepted,false);
  assert.equal(redirect.blockedRequests,1);
  assert.equal(fetches,2);
  assert.equal(aborts,2);
});
