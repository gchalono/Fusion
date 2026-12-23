"""Offline-only structured repository agent through the existing HTTPS gateway.

Uses a synthetic loopback server and known handwritten fixture, never an API
key, historical authority, paid model, or caller-supplied provider destination.
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from pathlib import Path
import secrets
import ssl
import subprocess
import sys
import tempfile
import threading

import demo
from model_adapter import ModelDriver, MAX_INPUT, MAX_OUTPUT, MAX_REQUESTS, TOOLS, GUIDED_TOOLS, SYSTEM, FEEDBACK_SYSTEM, unique_json
from repository_agent import Refused, git, canonical, private_new

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'controlled-coding'))
from contract import Contract
from real_transport import RealTransport
from gateway import Gateway, Artifacts, Policy

MODEL='synthetic-repository-test-model'
# Illustrative internal reservation rate, not a current provider quote.
RESERVATION_CAP=150000
WORST=(MAX_INPUT*400000+MAX_OUTPUT*1600000+999999)//1000000


def contract_file(root):
    path=root/'synthetic-contract.json'
    private_new(path,canonical({'model':MODEL,'provider':'Synthetic local TLS only',
        'pricing_source':'illustrative_offline_test','pricing_verification_date':'not_applicable',
        'input_usd_per_million':'0.40','cached_input_usd_per_million':'0.10',
        'output_usd_per_million':'1.60','max_input_tokens':MAX_INPUT,
        'max_output_tokens':MAX_OUTPUT,'request_seconds':15,
        'per_run_coding_cap_usd':'0.15','provider_spend_authorized_usd':'0.00'}))
    return path


def start_stub(root, artifacts, *, choose_action=None, system=SYSTEM):
    server_root=root/'stub'
    server_root.mkdir(mode=0o700)
    (server_root/'.offline-test').touch()
    key=secrets.token_hex(32)
    private_new(server_root/'upstream-key',key.encode())
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes',
        '-keyout',str(server_root/'tls.key'),'-out',str(server_root/'tls.crt'),
        '-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'],
        check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)
    choose=demo.adaptive_fixture_driver() if choose_action is None else choose_action
    expected_tools=GUIDED_TOOLS if system==FEEDBACK_SYSTEM else TOOLS
    contacts=[]
    class Stub(BaseHTTPRequestHandler):
        def log_message(self,*_): pass

        def do_POST(self):
            try:
                if (self.path!='/v1/chat/completions' or not hmac.compare_digest(
                    self.headers.get('Authorization',''),'Bearer '+key)):
                    raise ValueError
                n=int(self.headers['Content-Length'])
                if not 0<n<=MAX_INPUT:
                    raise ValueError
                raw=self.rfile.read(n)
                body=unique_json(raw)
                attempt=len(contacts)+1
                reservation=unique_json((artifacts/f'reservation-{attempt:04}.json').read_bytes())
                # A successful local TLS contact requires a previously persisted reservation.
                if (reservation['attempt']!=attempt or reservation['reserved_micro_usd']!=WORST
                    or body['model']!=MODEL or body['max_tokens']!=MAX_OUTPUT
                    or body['stream'] is not False or body['store'] is not False
                    or body['parallel_tool_calls'] is not False or body['tool_choice']!='required'
                    or body['tools']!=expected_tools or body['messages'][0]!={'role':'system','content':system}
                    or len(body['messages'])!=2 or body['messages'][1]['role']!='user'):
                    raise ValueError
                observation=unique_json(body['messages'][1]['content'])
                if observation['remaining_requests']!=MAX_REQUESTS-attempt+1:
                    raise ValueError
                contacts.append({'sequence':attempt,'reservation_before_contact':True})
                action=choose(observation)
                name=action['tool']
                response=canonical({'model':MODEL,'choices':[{'finish_reason':'stop' if attempt%2 else 'tool_calls',
                    'message':{'role':'assistant','content':None,'tool_calls':[{'id':f'synthetic-{attempt}',
                    'type':'function','function':{'name':name,'arguments':json.dumps(
                        {k:v for k,v in action.items() if k!='tool'})}}]}}],
                    'usage':{'prompt_tokens':100,'completion_tokens':40,'total_tokens':140}})
                self.send_response(200)
                self.send_header('Content-Type','application/json')
                self.send_header('Content-Length',str(len(response)))
                self.end_headers()
                self.wfile.write(response)
            except Exception:
                self.send_error(400)
    server=ThreadingHTTPServer(('127.0.0.1',0),Stub)
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(server_root/'tls.crt',server_root/'tls.key')
    server.socket=ctx.wrap_socket(server.socket,server_side=True)
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        url=f'https://localhost:{server.server_port}/v1/chat/completions'
        path=contract_file(root)
        transport=RealTransport(test_mode=True,test_root=server_root,test_url=url,
                                test_ca=server_root/'tls.crt',test_key_file=server_root/'upstream-key',
                                contract_path=path)
        return server,thread,transport,contacts,url,key,Contract(path)
    except BaseException:
        server.shutdown()
        server.server_close()
        thread.join()
        raise


def execute(output,*,checker):
    with tempfile.TemporaryDirectory(prefix='fusion-repository-model-offline-') as tmp:
        root=Path(tmp)
        repo=demo.fixture_repo(root)
        artifacts=root/'artifacts'
        artifacts.mkdir(mode=0o700)
        (artifacts/'.offline-test').touch()
        server,thread,transport,contacts,url,key,contract=start_stub(root,artifacts)
        try:
            policy=Policy('Synthetic',MODEL,url,('localhost',),MAX_REQUESTS,RESERVATION_CAP,
                          400000,1600000,MAX_INPUT,MAX_OUTPUT,MAX_OUTPUT)
            gateway=Gateway(policy,Artifacts(artifacts,offline=True,secrets=(key,)),transport)
            def dispatch(raw,timeout):
                normalized,bounds=contract.prepare(raw)
                if normalized!=raw or bounds['output_token_upper_bound']!=MAX_OUTPUT or timeout<=0:
                    raise Refused('synthetic_request_refused')
                transport.timeout=min(15,timeout)
                return gateway.handle(normalized)
            driver=ModelDriver(MODEL,dispatch)
            record=demo.run_controller(repo,list(demo.INCLUDES),list(demo.EDIT),output,
                checker=checker,objective=demo.OBJECTIVE,choose_action=driver)
            git(repo,'apply','--check',str(Path(output).resolve()/'candidate.patch'))
            if (git(repo,'status','--porcelain') or record['changed_files']!=demo.EDIT
                or [a['counts']['failed'] for a in record['actions'] if a['tool']=='run_tests']!=[2,1,0]
                or not record['local_tests']['passed'] or driver.requests!=len(contacts)
                or gateway.budget.calls!=len(contacts) or gateway.budget.reserved!=WORST*len(contacts)
                or not all(c['reservation_before_contact'] for c in contacts)):
                raise Refused('synthetic_integration_mismatch')
            result={'classification':'SYNTHETIC_TLS_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE',
                    'state':record['state'],'changed_files':record['changed_files'],
                    'local_tests':record['local_tests'],'test_runs':record['test_runs'],
                    'synthetic_requests':len(contacts),'reserved_before_contact':len(contacts),
                    'synthetic_reservation_micro_usd':gateway.budget.reserved,
                    'paid_model_requests':0,'actual_provider_spend_usd':'0.00'}
            private_new(Path(output)/'synthetic-model-observation.json',canonical(result))
            return result
        finally:
            transport.abort()
            server.shutdown()
            server.server_close()
            thread.join()


def main():
    from sandbox import run_tests
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output',type=Path,required=True)
    args=p.parse_args()
    os.umask(0o077)
    try:
        print(json.dumps(execute(args.output,checker=run_tests)))
    except Exception:
        p.exit(1,'SYNTHETIC_REPOSITORY_MODEL_INCOMPLETE; no paid calls\n')


if __name__=='__main__':
    main()
