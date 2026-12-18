"""Synthetic protocol tests; no paid model or real authority."""
import json
from pathlib import Path
import tempfile
import unittest

import demo
from model_adapter import ModelDriver, MAX_REQUESTS, MAX_INPUT, MAX_OUTPUT, parse_action
from model_demo import execute, MODEL, WORST
from repository_agent import canonical, Refused
from test_repository_agent import trusted_fixture_check


def reply(name='list_files',args=None,finish='stop'):
    return {'model':MODEL,'choices':[{'finish_reason':finish,
           'message':{'role':'assistant','content':None,'tool_calls':[{'id':'fixture',
           'type':'function','function':{'name':name,'arguments':json.dumps(args or {})}}]}}],
           'usage':{'prompt_tokens':10,'completion_tokens':10,'total_tokens':20}}


def context(tool=None,result=None,remaining=90):
    return {'objective':demo.OBJECTIVE,'last_tool':tool,'last_result':result,
            'remaining_actions':24,'remaining_seconds':remaining}


class ModelTests(unittest.TestCase):
    def test_one_complete_action_with_both_finish_reasons(self):
        for finish in ('stop','tool_calls'):
            self.assertEqual(parse_action(canonical(reply('read_file',{'path':'pkg/x.py'},finish)),MODEL,100),
                             {'tool':'read_file','path':'pkg/x.py'})

    def test_refuses_bad_finish_wrong_model_extra_choice_prose_and_refusal(self):
        cases=[]
        for finish in ('length','content_filter','unknown',None):
            cases.append(reply(finish=finish))
        wrong=reply();wrong['model']='other';cases.append(wrong)
        multi=reply();multi['choices']*=2;cases.append(multi)
        prose=reply();prose['choices'][0]['message']['content']='not a tool';cases.append(prose)
        refusal=reply();refusal['choices'][0]['message']['refusal']='decline';cases.append(refusal)
        calls=reply();calls['choices'][0]['message']['tool_calls']*=2;cases.append(calls)
        for body in cases:
            with self.subTest(body=body),self.assertRaisesRegex(Refused,'invalid_model_action'):
                parse_action(canonical(body),MODEL,100)

    def test_refuses_unknown_tools_unsafe_paths_extra_args_and_duplicate_keys(self):
        cases=[reply('shell',{'command':'true'}),reply('read_file',{'path':'../outside.py'}),
               reply('read_file',{'path':42}),reply('submit',{'extra':True}),
               reply('replace_file',{'path':'pkg/x.py','content':'x'*(MAX_INPUT*3)})]
        duplicate=reply('read_file',{'path':'pkg/x.py'})
        duplicate['choices'][0]['message']['tool_calls'][0]['function']['arguments']='{"path":"pkg/x.py","path":"pkg/y.py"}'
        for value in [*cases,duplicate]:
            with self.assertRaises(Refused):
                parse_action(canonical(value),MODEL,100)

    def test_refuses_missing_excess_and_inconsistent_usage(self):
        for usage in (None,{}, {'prompt_tokens':101,'completion_tokens':10,'total_tokens':111},
                      {'prompt_tokens':10,'completion_tokens':MAX_OUTPUT+1,'total_tokens':MAX_OUTPUT+11},
                      {'prompt_tokens':True,'completion_tokens':10,'total_tokens':11},
                      {'prompt_tokens':10,'completion_tokens':10,'total_tokens':999}):
            value=reply();value['usage']=usage
            with self.assertRaises(Refused):
                parse_action(canonical(value),MODEL,100)

    def test_compact_context_does_not_replay_previous_tool_arguments(self):
        actions=[reply('read_file',{'path':'pkg/x.py'}),
                 reply('replace_file',{'path':'pkg/x.py','content':'# changed\n'}),
                 reply('run_tests'),reply('submit')]
        seen=[]
        def dispatch(raw,timeout):
            self.assertGreater(timeout,0)
            self.assertLessEqual(timeout,15)
            body=json.loads(raw)
            self.assertEqual([m['role'] for m in body['messages']],['system','user'])
            seen.append(json.loads(body['messages'][1]['content']))
            return 200,'application/json',canonical(actions.pop(0))
        d=ModelDriver(MODEL,dispatch)
        d(context())
        d(context('read_file',{'path':'pkg/x.py','content':'# original\n'}))
        self.assertEqual(seen[-1]['known_files'],{'pkg/x.py':'# original\n'})
        self.assertEqual(seen[-1]['last_result'],{'path':'pkg/x.py'})
        d(context('replace_file',{'path':'pkg/x.py','updated':True}))
        self.assertEqual(seen[-1]['known_files'],{'pkg/x.py':'# changed\n'})
        self.assertNotIn('# original',json.dumps(seen[-1]))
        self.assertEqual(d(context('run_tests',{'tests':4,'passed':True})),{'tool':'submit'})
        with self.assertRaises(Refused): d(context())
        self.assertEqual(len(seen),4)

    def test_guided_protocol_excludes_submit_and_sends_feedback_once(self):
        from model_adapter import FEEDBACK_SYSTEM
        calls=[]
        actions=[reply('run_tests'),reply('list_files'),reply('submit')]
        def dispatch(raw,timeout):
            body=json.loads(raw)
            self.assertEqual(body['messages'][0]['content'],FEEDBACK_SYSTEM)
            self.assertNotIn('submit',[tool['function']['name'] for tool in body['tools']])
            calls.append(json.loads(body['messages'][1]['content']))
            return 200,'application/json',canonical(actions.pop(0))
        driver=ModelDriver(MODEL,dispatch,guided=True)
        driver({**context(),'repair_feedback':None})
        feedback={'failures':[{'test_id':'fixture.Case.test_unique_failure'}]}
        driver({**context('run_tests',{'tests':4,'passed':False,'public_test_feedback':feedback}),
                'repair_feedback':feedback})
        self.assertEqual(calls[-1]['last_tests'],{'tests':4,'passed':False})
        self.assertEqual(calls[-1]['repair_feedback'],feedback)
        self.assertEqual(json.dumps(calls[-1]).count('test_unique_failure'),1)
        with self.assertRaisesRegex(Refused,'model_driver_refused'):
            driver({**context('list_files',[]),'repair_feedback':feedback})
        with self.assertRaisesRegex(Refused,'model_driver_terminal'):
            driver({**context(),'repair_feedback':None})
        self.assertEqual(len(calls),3)

    def test_bad_response_is_terminal_no_retry(self):
        calls=[]
        def dispatch(raw,timeout):
            calls.append(raw)
            return 200,'application/json',canonical(reply(finish='length'))
        d=ModelDriver(MODEL,dispatch)
        for _ in range(2):
            with self.assertRaises(Refused): d(context())
        self.assertEqual(len(calls),1)

    def test_caps_stop_before_dispatch(self):
        calls=[]
        def dispatch(raw,timeout):
            calls.append(raw)
            return 200,'application/json',canonical(reply())
        driver=ModelDriver(MODEL,dispatch)
        driver(context())
        for _ in range(MAX_REQUESTS-1):
            driver(context('list_files',[]))
        with self.assertRaises(Refused): driver(context('list_files',[]))
        self.assertEqual(len(calls),MAX_REQUESTS)
        for ctx in (context(remaining=0),{**context(),'objective':'x'*(MAX_INPUT+1)}):
            with self.assertRaises(Refused): ModelDriver(MODEL,dispatch)(ctx)
        self.assertEqual(len(calls),MAX_REQUESTS)

    def test_missing_observation_stops_instead_of_retrying(self):
        calls=[]
        def dispatch(raw,timeout):
            calls.append(raw)
            return 200,'application/json',canonical(reply())
        d=ModelDriver(MODEL,dispatch)
        d(context())
        with self.assertRaises(Refused): d(context())
        self.assertEqual(len(calls),1)

    def test_real_local_tls_gateway_and_reservation_before_all_fixture_actions(self):
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)/'review'
            result=execute(out,checker=trusted_fixture_check)
            self.assertEqual(result['state'],'REVIEW_REQUIRED')
            self.assertEqual(result['synthetic_requests'],10)
            self.assertEqual(result['reserved_before_contact'],10)
            self.assertEqual(result['synthetic_reservation_micro_usd'],10*WORST)
            self.assertEqual(result['paid_model_requests'],0)
            self.assertEqual(result['actual_provider_spend_usd'],'0.00')
            self.assertEqual(result['test_runs'],3)
            self.assertTrue(result['local_tests']['passed'])
            self.assertTrue((out/'candidate.patch').is_file())
            self.assertEqual(json.loads((out/'synthetic-model-observation.json').read_bytes()),result)


if __name__=='__main__':
    unittest.main()
