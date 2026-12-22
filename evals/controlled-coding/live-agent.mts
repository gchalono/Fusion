/** Dedicated live adapter; same Pi tools and isolation contract as the offline adapter. */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {LIVE_SELF_TEST_PROMPT, liveOutputPayload, runSelfTestSession} from './self-test-session.mjs';
import {nextModelError} from './live-agent-outcome.mjs';
const [runtime,model,objectivePath,outputLimit]=process.argv.slice(2);
const maxTokens=Number(outputLimit);
if(!Number.isSafeInteger(maxTokens)||maxTokens<1||maxTokens>4096)throw new Error('invalid_live_output_limit');
const token=fs.readFileSync('/run/local-token','utf8').trim();
const home=process.env.HOME!;
fs.mkdirSync(path.join(home,'.fusion','agent'),{recursive:true});
fs.writeFileSync(path.join(home,'.fusion','agent','auth.json'),'{}',{flag:'wx',mode:0o600});
fs.writeFileSync(path.join(home,'.fusion','settings.json'),JSON.stringify({mcpServers:{enabled:false,servers:[]},customProviders:[{id:'controlled-live',name:'controlled-live',apiType:'openai-compatible',baseUrl:'http://127.0.0.1:39777/v1',apiKey:token,models:[{id:model,name:'Operator-authorized live model',contextWindow:32000,maxTokens}]}]}),{flag:'wx',mode:0o600});
const {createResolvedAgentSession}=await import(pathToFileURL(runtime+'/packages/engine/src/agents/agent-session-helpers.ts').href);
const events:unknown[]=[];
let modelError:string|undefined;
const created=await createResolvedAgentSession({cwd:'/work',sessionPurpose:'merger',tools:'coding',toolsAllowlist:['read','write','bash'],mcpServers:[],customTools:[],builtinToolsAllowlist:[],defaultProvider:'controlled-live',defaultModelId:model,defaultThinkingLevel:'off',systemPrompt:LIVE_SELF_TEST_PROMPT,skillSelection:{projectRootDir:'/work',requestedSkillNames:[],sessionPurpose:'merger'}});
if(created.runtimeId!=='pi')throw new Error('unexpected_runtime');
const agent=created.session.agent;
if(!agent)throw new Error('live_payload_hook_unavailable');
const previousPayload=agent.onPayload;
agent.onPayload=async (payload:unknown, selectedModel:unknown) => {
 const adjusted = previousPayload ? (await previousPayload.call(agent,payload,selectedModel)) ?? payload : payload;
 const ready = ['/work/solution.py','/work/local_self_test.py'].every(p=>fs.lstatSync(p,{throwIfNoEntry:false})?.isFile());
 return liveOutputPayload(adjusted,model,maxTokens,ready);
};

const unsubscribe=created.session.subscribe((event:{type:string;toolName?:string;isError?:boolean;result?:unknown;message?:{role?:string;stopReason?:string}})=>{
 modelError=nextModelError(modelError,event,token);
 if(event.type==='tool_execution_start'||event.type==='tool_execution_end')events.push({type:event.type,tool:event.toolName,isError:event.isError,result:event.result});
});
try {
 const localCheck = await runSelfTestSession({session:created.session, objective:fs.readFileSync(objectivePath,'utf8'), redact:(value:string)=>value.split(token).join('[redacted]')});
 if(modelError)throw new Error(modelError);
 const audit=JSON.stringify({test_double:false,runtime:created.runtimeId,model,events,localCheck});
 if(audit.includes(token))throw new Error('gateway_token_in_audit');
 console.log('LIVE_AGENT_AUDIT '+audit);
} finally {unsubscribe?.();await created.session.dispose?.();}
