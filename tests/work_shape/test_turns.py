"""Synthetic handoffs. No external services or real session identifiers."""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(_Path(__file__).resolve().parents[2] / "lib"))
import unittest
from test_reader import ReaderTest as _Fixtures, message, stamp, code
from work_shape.reader import read_inputs


class TurnTests(unittest.TestCase):
    setUp = _Fixtures.setUp
    write = _Fixtures.write

    def child(self, run, a, b):
        self.write(f'p/agents/{run}/w.jsonl',dict(type='session',id=run,parentSession='p.jsonl'),
                   dict(message(a,'user','task'),id='in'+run),
                   dict(message(b,'assistant','done',stopReason='stop',durationMs=(b-a)*1000),id='out'+run))

    def start(self):
        return [dict(type='session',id='main'),message(0,'user','work'),
                message(2,'assistant',[dict(type='toolCall',id='call',name='subagent',arguments={'workflow':'parallel'})],stopReason='toolUse'),
                message(3,'toolResult',[],toolName='subagent',toolCallId='call',details={'runId':'parent'}),
                message(5,'assistant','sent',stopReason='stop')]

    def test_async_children_finish_after_unrelated_question(self):
        self.write('p.jsonl',*self.start(),message(20,'user','new topic'),message(24,'assistant','answer',stopReason='stop'),
                   dict(type='custom_message',customType='subagent-notify',timestamp=stamp(2000),
                        details={'runs':[dict(runId='parent',childRuns=[dict(runId='a'),dict(runId='b')])]}),
                   message(2010,'assistant','summary',durationMs=3000,stopReason='stop'))
        self.child('a',3,1803);self.child('b',4,1000);self.child('unlinked',5,5000)
        q,_,_=read_inputs({'pi':[self.root]})
        self.assertEqual([v['seconds'] for v in q],[4,4])
        self.assertEqual(q[0]['taskSeconds'],1805) # 2 + 1800 + 3, no overlapping or silent seconds
        self.assertEqual(q[0]['linkedWorkers'],2)
        self.assertNotIn('taskSeconds',q[1])

    def test_goal_continues_only_the_original_request(self):
        self.write('p.jsonl',dict(type='session',id='p'),message(0,'user','work'),
            dict(type='custom',customType='pi-codex-goal',timestamp=stamp(1),data=dict(kind='set',source='tool',goal=dict(goalId='g',status='active'))),
            message(2,'assistant','ok',stopReason='stop'),message(5,'user','other'),message(6,'assistant','other',stopReason='stop'),
            dict(type='custom_message',customType='pi-codex-goal',timestamp=stamp(20),details=dict(kind='continuation',goalId='g')),
            message(25,'assistant','done',durationMs=2000,stopReason='stop'))
        q,_,_=read_inputs({'pi':[self.root]})
        self.assertEqual(len(q),2);self.assertEqual(q[0]['taskSeconds'],4);self.assertNotIn('taskSeconds',q[1])

    def test_amp_launch_descendant_and_return(self):
        self.write('p.jsonl',dict(type='session',id='p'),message(0,'user','run'),
            message(2,'assistant',[dict(type='toolCall',id='c',name='create_thread')],stopReason='toolUse'),
            message(6,'toolResult',[],toolName='create_thread',toolCallId='c',details=dict(threadId='a')),
            message(9,'assistant','sent',stopReason='stop'),
            dict(type='custom_message',customType='amp-orb-update',timestamp=stamp(90),details=dict(threads=[dict(threadId='a')])),
            message(95,'assistant','done',stopReason='stop',durationMs=4000))
        def ask(t,**meta):return dict(role='user',createdAt=stamp(t),content='run',meta=meta)
        def answer(t,blocks=None):return dict(role='assistant',createdAt=stamp(t),content=blocks or [],state=dict(type='complete',stopReason='tool_use' if blocks else 'end_turn'))
        self.write('b.json',dict(id='b',messages=[ask(10,fromExecutorThreadID='a',fromToolUseID='b1'),answer(60)]))
        self.write('a.json',dict(id='a',messages=[ask(4),answer(10,[dict(type='tool_use',id='b1',name='task')]),
            dict(role='user',createdAt=stamp(65),content=[dict(type='tool_result',toolUseID='b1')]),answer(70)]))
        q,_,_=read_inputs({'pi':[self.root],'amp':[self.root]})
        self.assertEqual(len(q),1);self.assertEqual(q[0]['taskSeconds'],2+56+5+4)
        self.assertEqual(q[0]['linkedWorkers'],2)

    def test_claude_callback_without_double_count(self):
        path=self.write('c.jsonl',code(0,'user','go'),code(1,'assistant',[dict(type='tool_use',name='Agent',id='call')]),
            code(2,'user',[dict(type='tool_result',tool_use_id='call')],toolUseResult=dict(agentId='worker',status='async_launched')),
            code(4,'assistant','sent'),code(80,'user','<task-notification><task-id>worker</task-id><duration_ms>30000</duration_ms>',turnOrigin='task_notification'),
            dict(type='api-request',id='ref',timestamp=stamp(100)),code(103,'assistant','report',requestRef='ref'))
        q,_,_=read_inputs({'claude':[path]})
        self.assertEqual(q[0]['taskSeconds'],34)

    def test_direct_followup_in_worker_owns_nested_launch(self):
        def ask(t,**meta):
            return dict(role='user',createdAt=stamp(t),content='task',meta=meta)
        def reply(t,call=None):
            return dict(role='assistant',createdAt=stamp(t),
                        state=dict(type='complete',stopReason='tool_use' if call else 'end_turn'),
                        content=[dict(type='tool_use',id=call,name='task')] if call else [])
        def result(t,call):
            return dict(role='user',createdAt=stamp(t),content=[dict(type='tool_result',toolUseID=call)])
        self.write('root.json',dict(id='root',messages=[
            ask(0),reply(2,'launch'),result(3,'launch'),reply(5)]))
        self.write('worker.json',dict(id='worker',creatorUserID='owner',messages=[
            ask(2,fromExecutorThreadID='root',fromToolUseID='launch'),reply(6),
            ask(9,fromDeviceID='device'),reply(11,'nest'),result(12,'nest'),reply(13),
            ask(15,fromDeviceID='device',fromExecutorThreadID='root',fromToolUseID='launch'),reply(16),
            ask(17,fromDeviceID='device',fromUserID='other'),reply(18),
            ask(19,fromDeviceID='device',automationType='schedule'),reply(20)]))
        self.write('nested.json',dict(id='nested',messages=[
            ask(11,fromExecutorThreadID='worker',fromToolUseID='nest'),reply(90)]))
        q,main,workers=read_inputs({'amp':[self.root],'ampMain':['root']})
        self.assertEqual([r['t'] for r in q],[0,9])
        self.assertEqual([r['taskSeconds'] for r in q],[7,81])
        self.assertEqual([r['linkedWorkers'] for r in q],[1,1])
        self.assertEqual(q[1]['directParts'],[(9,11),(12,13)])
        self.assertNotEqual(q[0]['sid'],q[1]['sid'])
        self.assertFalse(main[q[1]['sid']])  # already present in the worker stream
        self.assertEqual(len(workers),2)

    def test_no_credit_for_generic_wake_or_jobs(self):
        self.write('p.jsonl',*self.start(),dict(type='custom_message',customType='wake',timestamp=stamp(100)),
            message(300,'assistant','job',stopReason='stop',durationMs=100000))
        q,_,_=read_inputs({'pi':[self.root]})
        self.assertEqual(len(q),1);self.assertNotIn('taskSeconds',q[0])


del _Fixtures
