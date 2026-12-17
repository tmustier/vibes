"""Regression tests for execution evidence. No real session content."""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(_Path(__file__).resolve().parents[2] / "lib"))
import unittest
import test_reader as fixtures
from test_reader import code, message, stamp, rollout
from work_shape.reader import read_inputs, _amp_turns


class Evidence(unittest.TestCase):
    setUp = fixtures.ReaderTest.setUp
    write = fixtures.ReaderTest.write

    def test_pi_calls(self):
        rows = [message(0,'user','start')]
        for t,name,args in [(1,'bash',dict(command='sleep 240; echo done')),
                            (301,'bash',dict(command='while true; do sleep 3; done')),
                            (601,'contact_supervisor',dict(reason='need_decision')),
                            (901,'bash',dict(command='echo sleep')),
                            (1201,'contact_supervisor',dict(reason='progress_update'))]:
            rows += [message(t,'assistant',[dict(type='toolCall',name=name,arguments=args,id=str(t))],durationMs=1000),
                     message(t+299,'toolResult',[],toolName=name,toolCallId=str(t),durationMs=299000)]
        q,m,_=read_inputs(dict(pi=[self.write('pi.jsonl',*rows)]))
        self.assertEqual(q[0]['seconds'],603)
        self.assertIn((901,1200),m[q[0]['sid']])

    def test_claude_request_and_stop(self):
        path=self.write('cc.jsonl',code(0,'user','start'),
            dict(type='api-request',id='a',timestamp=stamp(70)),
            code(78,'assistant',[dict(type='tool_use',id='u',name='AskUserQuestion')],requestRef='a'),
            code(100,'user',[dict(type='tool_result',tool_use_id='u')]),
            dict(type='system',subtype='turn_duration',durationMs=100000,timestamp=stamp(101)),
            code(300,'assistant','stray'),
            code(400,'user','tick',turnOrigin='scheduled',isMeta=True),code(404,'assistant','done'))
        a={};q,m,_=read_inputs(dict(claude=[path]),a)
        self.assertEqual(len(q),1)
        self.assertEqual(m[q[0]['sid']],[(70,78)])
        self.assertEqual(a['automatic'][q[0]['sid']],[(400,404)])

    def test_codex_item_not_time_before_it(self):
        p=self.write('c.jsonl',rollout(1,'event_msg',type='user_message',message='task'),
            rollout(600,'event_msg',type='item_completed',started_at_ms=1794787798000,
                    item=dict(type='AgentMessage',phase='final_answer')),
            rollout(610,'event_msg',type='task_complete',duration_ms=3000))
        q,m,_=read_inputs(dict(codex=[p]))
        self.assertEqual(m[q[0]['sid']],[(598,600)])

    def test_scheduled_turn_launch_and_child(self):
        def ask(t,**meta):return dict(role='user',createdAt=stamp(t),meta=meta,content='task')
        def answer(t):return dict(role='assistant',createdAt=stamp(t),state=dict(type='complete',stopReason='end_turn'))
        launch=answer(7);launch.update(state=dict(type='complete',stopReason='tool_use'),
            content=[dict(type='tool_use',id='call',name='create_thread')])
        self.write('a.json',dict(id='a',messages=[ask(0),answer(4),ask(6,automationType='schedule'),launch,
                    dict(role='user',createdAt=stamp(8),content=[dict(type='tool_result',toolUseID='call')]),answer(10),ask(12),answer(13)]))
        self.write('b.json',dict(id='b',messages=[ask(7,fromExecutorThreadID='a',fromToolUseID='call'),answer(11)]))
        self.write('j.json',dict(id='j',messages=[ask(30,fromAutomation=True)],meta=dict(lastKnownAgentState=dict(state='idle',updatedAt=stamp(50)))))
        a={};q,m,w=read_inputs(dict(amp=[self.root],ampMain=['a'],ampJobs=['j']),a)
        self.assertEqual(len(q),2)
        self.assertEqual(m[q[0]['sid']],[(0,4),(12,13)])
        self.assertFalse(any(w.values()))
        self.assertEqual(sorted(x for spans in a['automatic'].values() for x in spans),[(6,7),(7,11),(8,10)])

    def test_unattended_pi_and_launched_orb(self):
        key='T-00000000-0000-0000-0000-000000000000'
        path=self.write('job.jsonl',message(0,'user','run'),message(1,'assistant',[
            dict(type='toolCall',id='c',name='create_thread')],durationMs=1000),
            message(2,'toolResult',[],toolName='create_thread',toolCallId='c',details=dict(threadId=key),durationMs=1000))
        export=self.write('w.json',dict(id=key,messages=[
            dict(role='user',createdAt=stamp(1),content='work'),
            dict(role='assistant',createdAt=stamp(5),state=dict(type='complete',stopReason='end_turn'))]))
        a={}
        self.assertEqual(read_inputs(dict(piJobs=[path],amp=[export]),a),([],{},{}))
        self.assertEqual(len(a['automatic']),2)
        self.assertEqual(a['review']['jobs'],[key])

    def test_steer_does_not_time_an_interruption(self):
        doc=dict(messages=[
            dict(role='user',createdAt=stamp(0),content='start'),
            dict(role='user',createdAt=stamp(5),meta=dict(steer=True),content='change'),
            dict(role='assistant',createdAt=stamp(20),state=dict(type='complete',stopReason='end_turn'))])
        q,intervals=_amp_turns(doc,False)
        self.assertEqual(len(q),2)
        self.assertFalse(intervals)

    def test_pi_resume_only_after_stop_and_its_worker(self):
        def notice(t):
            return dict(type='custom_message',customType='wake',timestamp=stamp(t),id=str(t))
        self.write('p.jsonl',dict(type='session',id='main'),message(0,'user','work'),
            message(1,'assistant',[dict(type='toolCall',id='a',name='read')],stopReason='toolUse'),
            notice(2),message(4,'toolResult',[],durationMs=3000,toolCallId='a'),
            message(5,'assistant','done',stopReason='stop'),notice(50),
            message(60,'assistant',[dict(type='toolCall',name='subagent',id='b',arguments=dict(agent='worker'))],
                    stopReason='toolUse',durationMs=2000),
            message(61,'toolResult',[],toolName='subagent',toolCallId='b',details=dict(runId='job-child')),
            message(62,'assistant','done',stopReason='stop',durationMs=1000),
            notice(70),message(80,'user','more'),message(83,'assistant','done',stopReason='stop'))
        self.write('p/job-child/agent.jsonl',dict(type='session',id='w',parentSession='p.jsonl'),
            dict(message(61,'user','task'),id='child'),message(65,'assistant','done',durationMs=4000))
        audit={};q,m,w=read_inputs(dict(pi=[self.root]),audit)
        self.assertEqual([v['seconds'] for v in q],[5,3])
        self.assertEqual(audit['automatic'][q[0]['sid']],[(58,60),(61,62)])
        self.assertEqual([v for k,v in audit['automatic'].items() if isinstance(k,tuple)],[[(61,65)]])
        self.assertFalse(any(w.values()))

    def test_claude_notification_does_not_time_the_gap(self):
        path=self.write('cc.jsonl',code(0,'user','start'),code(1,'assistant','done'),
            code(80,'user','<task-notification>done',turnOrigin='task_notification'),
            dict(type='api-request',id='ref',timestamp=stamp(130)),
            code(132,'assistant','done',requestRef='ref'),
            code(150,'user','<task-notification>done',turnOrigin='task_notification'))
        audit={};q,m,_=read_inputs(dict(claude=[path]),audit)
        self.assertEqual(len(q),1)
        self.assertEqual(m[q[0]['sid']],[(0,1)])
        self.assertEqual(audit['automatic'][q[0]['sid']],[(130,132)])

    def test_pi_wake_does_not_time_silence_or_create_prompt(self):
        path=self.write('p.jsonl',dict(type='session',id='p'),
            dict(type='custom_message',customType='amp-orb-update',timestamp=stamp(2)),
            message(200,'assistant','unknown duration',stopReason='stop'),
            dict(type='custom_message',customType='amp-orb-update',timestamp=stamp(210)),
            message(230,'assistant','finished',durationMs=4000,stopReason='stop'))
        audit={}
        self.assertEqual(read_inputs(dict(pi=[path]),audit),([],{},{}))
        self.assertEqual(list(audit['automatic'].values()),[[(226,230)]])

    def test_legacy_codex_stops_at_final_answer(self):
        path=self.write('rollout.jsonl',rollout(1,'event_msg',type='user_message',message='task'),
            rollout(5,'response_item',type='message',role='assistant',phase='final_answer'),
            rollout(200,'event_msg',type='agent_message',phase='final_answer'),
            rollout(250,'event_msg',type='task_complete'))
        q,m,_=read_inputs(dict(codex=[path]))
        self.assertEqual(m[q[0]['sid']],[(1,5)])

    def test_identical_text_different_time(self):
        self.write('cc.jsonl',code(1,'user','yes'))
        self.write('conversations.json',[dict(uuid='chat',chat_messages=[dict(sender='human',text='yes',created_at=stamp(2))])])
        self.assertEqual(len(read_inputs(dict(claude=[self.root],chat=[self.root]))[0]),2)
