/** FNXC:OfflineFinal 2026-11-09-05:40:
 * Genuine Fusion shared Pi session, not TaskExecutor/mission/autopilot. Existing
 * merger-purpose policy suppresses host extensions that could open a TaskStore.
 * Builtin file/bash tools only, no MCP, no fallback, in-memory session/fresh HOME.
 * This entry is model-driven but the offline upstream is a labeled test double.
 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {SELF_TEST_PROMPT, runSelfTestSession} from './self-test-session.mjs';
const [runtime,model,objectivePath]=process.argv.slice(2);
const token=fs.readFileSync('/run/local-token','utf8').trim();
const home=process.env.HOME!;
fs.mkdirSync(path.join(home,'.fusion','agent'),{recursive:true});
fs.writeFileSync(path.join(home,'.fusion','agent','auth.json'),'{}',{flag:'wx',mode:0o600});
fs.writeFileSync(path.join(home,'.fusion','settings.json'),JSON.stringify({mcpServers:{enabled:false,servers:[]},customProviders:[{id:'phase2n-offline',name:'phase2n-offline',apiType:'openai-compatible',baseUrl:'http://127.0.0.1:39777/v1',apiKey:token,models:[{id:model,name:'OFFLINE WIRE TEST DOUBLE',contextWindow:32000,maxTokens:512}]}]}),{flag:'wx',mode:0o600});
const {createResolvedAgentSession}=await import(pathToFileURL(runtime+'/packages/engine/src/agents/agent-session-helpers.ts').href);
const events:unknown[]=[];
const created=await createResolvedAgentSession({cwd:'/work',sessionPurpose:'merger',tools:'coding',toolsAllowlist:['read','write','bash'],mcpServers:[],customTools:[],builtinToolsAllowlist:[],defaultProvider:'phase2n-offline',defaultModelId:model,defaultThinkingLevel:'off',systemPrompt:SELF_TEST_PROMPT,skillSelection:{projectRootDir:'/work',requestedSkillNames:[],sessionPurpose:'merger'}});
if(created.runtimeId!=='pi')throw new Error('unexpected_runtime');
const unsubscribe=created.session.subscribe((event:{type:string;toolName?:string;isError?:boolean;result?:unknown;message?:{role?:string;stopReason?:string}})=>{
 if(event.type==='tool_execution_start'||event.type==='tool_execution_end')events.push({type:event.type,tool:event.toolName,isError:event.isError,result:event.result});
});
try {
 const localCheck = await runSelfTestSession({session:created.session, objective:fs.readFileSync(objectivePath,'utf8'), redact:(value:string)=>value.split(token).join('[redacted]')});
 const audit=JSON.stringify({test_double:true,runtime:created.runtimeId,model,events,localCheck});
 if(audit.includes(token))throw new Error('gateway_token_in_audit');
 console.log('OFFLINE_AUDIT_ONLY '+audit);
} finally {unsubscribe?.();await created.session.dispose?.();}
