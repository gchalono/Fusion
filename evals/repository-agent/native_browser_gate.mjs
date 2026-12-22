/**
 * FNXC:NativeBrowserGate 2026-12-20-08:29:
 * Verify a synthetic static HTML candidate through the existing native script
 * gate. Serve captured bytes only; never launch a candidate-controlled server
 * or load its modules. The operator owns scenario and browser installation.
 * This is a browser-level control, not an OS isolation boundary.
 */
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync,
  realpathSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { validateScenario, verifyJourney } from "./browser_journey.mjs";

const MAX_HTML = 131072;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function readBounded(path, max, privateFile = false) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.size > max || (privateFile &&
        (s.uid !== process.getuid() || (s.mode & 0o077)))) throw new Error("file_scope");
    const buffer = Buffer.alloc(max+1);
    let offset=0,n;
    while (offset<buffer.length && (n=readSync(fd,buffer,offset,buffer.length-offset,null))>0) offset+=n;
    const bytes=buffer.subarray(0,offset);
    const end = fstatSync(fd);
    if (bytes.length > max || bytes.length !== s.size || end.size !== s.size || end.mtimeMs !== s.mtimeMs ||
        end.ctimeMs !== s.ctimeMs) throw new Error("file_changed");
    return bytes;
  } finally { closeSync(fd); }
}

function privateOutside(root, path, directory = false) {
  if (!isAbsolute(path) || resolve(path)!==path || realpathSync(path)!==path ||
      path===root || !relative(root,path).startsWith("../")) throw new Error("private_path");
  const s = lstatSync(path);
  if (s.uid!==process.getuid() || (s.mode & 0o077) ||
      !(directory ? s.isDirectory() : s.isFile())) throw new Error("private_path");
  return path;
}

export function captureStatic(root) {
  if (realpathSync(root)!==root ||
      readdirSync(root).sort().join(",")!==".git,index.html") throw new Error("candidate_scope");
  const marker = lstatSync(join(root,".git"));
  if (!(marker.isDirectory() || marker.isFile())) throw new Error("candidate_scope");
  return readBounded(join(root,"index.html"),MAX_HTML);
}

export async function gate({ root, scenarioFile, evidenceDir, chromiumPath, playwrightModule }) {
  root=resolve(root);
  privateOutside(root,scenarioFile);
  privateOutside(root,evidenceDir,true);
  if (!isAbsolute(chromiumPath) || !isAbsolute(playwrightModule) ||
      !relative(root,realpathSync(chromiumPath)).startsWith("../") ||
      !relative(root,realpathSync(playwrightModule)).startsWith("../"))
    throw new Error("browser_install_scope");
  const scenarioBytes=readBounded(scenarioFile,16384,true);
  const spec=JSON.parse(scenarioBytes.toString("utf8"));
  if (Object.keys(spec).join(",")!=="steps") throw new Error("scenario_shape");
  validateScenario({baseUrl:"http://127.0.0.1:12345",steps:spec.steps});
  if (spec.steps[0].kind!=="goto" || !["expectText","expectPath"].includes(spec.steps.at(-1).kind))
    throw new Error("assertion_required");
  const html=captureStatic(root);
  const home=mkdtempSync(join(tmpdir(),"fusion-browser-home-"));
  const server=createServer((req,res)=>{
    if (req.method!=="GET" || req.url!=="/") {res.writeHead(404).end();return;}
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8",
      "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
    res.end(html);
  });
  let browser;
  try {
    await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
    const { chromium }=createRequire(import.meta.url)(playwrightModule);
    browser=await chromium.launch({headless:true,executablePath:chromiumPath,
      env:{PATH:"/usr/bin:/bin",HOME:home,TMPDIR:home},timeout:15000});
    const report=await verifyJourney(browser,{baseUrl:"http://127.0.0.1:"+server.address().port,steps:spec.steps});
    if (!captureStatic(root).equals(html) ||
        !readBounded(scenarioFile,16384,true).equals(scenarioBytes)) {
      report.accepted=false; report.failure="candidate_or_scenario_changed";
    }
    const evidence={classification:"SYNTHETIC_STATIC_BROWSER_GATE",candidate:sha(html),
      scenario:sha(scenarioBytes),...report};
    writeFileSync(join(evidenceDir,randomUUID()+".json"),JSON.stringify(evidence)+"\n",
      {flag:"wx",mode:0o600});
    return evidence;
  } finally {
    try { if (browser) await browser.close(); }
    finally {
      await new Promise(ok=>server.close(ok));
      rmSync(home,{recursive:true,force:true});
    }
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  try {
    if (args.length!==8 || args[0]!=="--scenario" || args[2]!=="--evidence-dir" ||
        args[4]!=="--chromium" || args[6]!=="--playwright") throw new Error("arguments");
    const report=await gate({root:process.cwd(),scenarioFile:args[1],evidenceDir:args[3],
      chromiumPath:args[5],playwrightModule:args[7]});
    console.log(JSON.stringify({classification:report.classification,accepted:report.accepted,
      completed:report.completed,planned:report.planned,failure:report.failure}));
    process.exitCode=report.accepted?0:1;
  } catch {
    console.log('{"classification":"SYNTHETIC_STATIC_BROWSER_GATE","accepted":false,"failure":"incomplete"}');
    process.exitCode=2;
  }
}
