"""Synthetic fixtures only. Run python3 -B -m unittest -v test_reader."""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(_Path(__file__).resolve().parents[2] / "lib"))
import datetime as dt
import json
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from work_shape.reader import read_inputs


def stamp(seconds):
    return (dt.datetime(2026, 11, 16) + dt.timedelta(seconds=seconds)).isoformat() + 'Z'


def message(t, role, content, **fields):
    return dict(type='message', timestamp=stamp(t), id=str(t),
                message=dict(role=role, content=content, **fields))


def code(t, role, content, **fields):
    return dict(type=role, timestamp=stamp(t), uuid='e' + str(t),
                message=dict(role=role, content=content), **fields)


def rollout(t, kind, **payload):
    return dict(timestamp=stamp(t), type=kind, payload=payload)


class ReaderTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def write(self, name, *rows):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(''.join(json.dumps(row) + '\n' for row in rows), encoding='utf-8')
        return path

    def test_pi_recorded_turns_models_and_worker(self):
        parent = self.write('parent.jsonl', {'type': 'session', 'id': 'main'},
            message(-1, 'user', 'early'),
            message(0, 'user', [{'type': 'text', 'text': '<file name="x">a b</file>alpha https://example.invalid'}]),
            message(2, 'assistant', [], model='m0', stopReason='error'),
            message(3, 'assistant', 'ignored', model='m1'),
            message(4, 'user', 'beta'),
            message(124, 'assistant', [{'type': 'toolCall', 'name': 'subagent', 'arguments': {'agent': 'a'}},
                                       {'type': 'toolCall', 'name': 'subagent', 'arguments': {'action': 'list'}}],
                    model='m2', stopReason='toolUse'),
            message(155, 'toolResult', [], toolName='subagent', details={'mode': 'parallel'}),
            message(455, 'assistant', [{'type': 'toolCall', 'name': 'create_thread'}], model='m3'),
            message(756, 'toolResult', [], durationMs=301000),
            message(758, 'assistant', 'x', model='m3', stopReason='stop'),
            message(760, 'user', '[system] x'),
            message(761, 'assistant', 'ignored'),
            message(762, 'user', '/cmd'),
            dict(message(763, 'user', 'y'), isMeta=True),
            message(22 * 86400, 'user', 'late'))
        self.write('parent/agents/a.jsonl', {'type': 'session', 'id': 'worker', 'parentSession': 'parent.jsonl'},
                   message(125, 'user', 'Task: synthetic'), message(131, 'assistant', 'x'))
        self.assertEqual(read_inputs({'pi': [parent]})[2], {})  # no implicit reads
        prompts, main, workers = read_inputs({'pi': [self.root, parent]})
        first, second = prompts
        sid = first['sid']
        self.assertIs(type(sid), int)
        self.assertEqual(first, dict(t=0, day=0, w=2, link=True, tools=Counter(), seconds=2, model=None,
            firstModel='m0', lastModel='m0', multi=False, finish='error', requestParts=[(0,2)],
            person='self', sid=sid, h='pi'))
        self.assertEqual(second['tools'], Counter(delegate=2, other=1))
        self.assertEqual((second['model'], second['lastModel'], second['multi'], second['seconds']), ('m2', 'm3', True, 723))
        self.assertEqual(main, {sid: [(0, 2), (4, 124), (155, 455), (455, 756), (756, 758)]})
        self.assertEqual(workers, {(sid, 'pi', 1): [(125, 131)]})
        self.assertNotIn('example.invalid', repr(prompts))

    def test_duration_is_not_time_since_previous_event(self):
        path = self.write('p.jsonl', message(0, 'user', 'hi'),
                          message(1800, 'assistant', 'ok', durationMs=615000, stopReason='stop'))
        q, main, _ = read_inputs({'pi': [path]})
        self.assertEqual(q[0]['seconds'], 615)
        self.assertEqual(main[q[0]['sid']], [(1185, 1800)])

    def test_amp_export_boundaries_and_no_personal_filter(self):
        def user(t, **meta):
            return dict(role='user', createdAt=stamp(t), meta=meta,
                        content=[dict(type='text', text='private canary')])

        def finish(t):
            return dict(role='assistant', createdAt=stamp(t), state=dict(type='complete', stopReason='end_turn'),
                        usage=dict(model='gpt-6.1-sol'), content=[dict(type='text', text='private response')])

        def call(t, tool):
            return dict(role='assistant', createdAt=stamp(t), state=dict(type='complete', stopReason='tool_use'),
                        content=[dict(type='tool_use', id='id', name=tool)])

        def result(t):
            return dict(role='user', createdAt=stamp(t), content=[dict(type='tool_result', toolUseID='id')])

        main = dict(id='owner', title='How I AI', meta=dict(executorType='virtual'), messages=[
            user(0), finish(605), user(607), call(615, 'wait_for_threads'), result(1500), finish(1501),
            user(2000, fromAutomation=True, automationType='schedule'), finish(2500),
            user(2600), call(2610, 'read'), result(2910)])
        child = dict(id='child', messages=[user(50, fromExecutorThreadID='owner'),
                                           call(60, 'read'), result(601), finish(620)])
        self.write('parent.json', main)
        self.write('copy.json', main)
        self.write('job.json', dict(id='job', messages=[user(0),finish(40)]))
        self.write('child.json', child)
        q, parents, children = read_inputs({'amp': [self.root], 'ampJobs': ['job'], 'ampMain': ['owner']})
        self.assertEqual([m['seconds'] for m in q], [605, 9, 10])
        self.assertEqual(parents[q[0]['sid']], [(0, 605), (607, 615), (1500, 1501), (2600, 2610)])
        self.assertEqual(list(children.values()), [[(50, 60), (601, 620)]])
        self.assertEqual(next(iter(children))[0], q[0]['sid'])
        self.assertNotIn('private', repr((q,parents,children)))

    def test_amp_pi_launch_and_missing_end(self):
        self.write('pi.jsonl', message(1, 'user', 'go'),
                   message(2, 'assistant', [dict(type='toolCall',name='create_thread')], stopReason='toolUse'),
                   message(4, 'toolResult', [], toolName='create_thread', details={'threadId':'worker'}),
                   message(5, 'assistant', 'done', stopReason='stop'))
        start = dict(role='user', createdAt=stamp(3), content=[dict(type='text',text='work')])
        self.write('worker.json',dict(id='worker',messages=[start,dict(role='assistant',createdAt=stamp(605),
                   state={'type':'complete','stopReason':'end_turn'},content=[])]))
        self.write('missing.json',dict(id='missing',messages=[start,dict(role='assistant',createdAt=stamp(9),
                   state={'type':'streaming'},content=[])]))
        q, parents, workers = read_inputs({'pi':[self.root], 'amp':[self.root], 'ampMain':['missing']})
        self.assertEqual([r['h'] for r in q], ['pi','amp'])
        self.assertFalse(parents[q[1]['sid']])
        self.assertEqual(list(workers.values()), [[(3,605)]])
        self.assertEqual(next(iter(workers))[0], q[0]['sid'])

    def test_amp_reviews_and_native_worker_models(self):
        def export(key, parent=None, **extra):
            meta = {'sentAt':stamp(0)}
            if parent:
                meta['fromExecutorThreadID'] = parent
            self.write(key+'.json', dict(id=key, messages=[
                dict(role='user',createdAt=stamp(0),meta=meta,content=[dict(type='text',text='private')]),
                dict(role='assistant',createdAt=stamp(5),state=dict(type='complete',stopReason='end_turn'),
                     content=[dict(type='text',text='answer')],usage=dict(model='private-model'))],**extra))
        export('main')
        export('no-parent-metadata')
        export('child','main')
        export('nested','child')
        export('job')
        export('scheduled','job')
        export('copy',meta={'imported':True})
        keys = [f.stem for f in self.root.glob('*.json')]
        spec = dict(amp=[self.root],ampMain=['main'],ampJobs=['job'],ampExpected=keys+['missing'])
        audit = {}
        q, parents, workers = read_inputs(spec,audit)
        self.assertEqual((len(q),len(parents),len(workers)),(1,1,2))
        self.assertEqual({x[0] for x in workers},{q[0]['sid']})
        self.assertEqual(audit['workerModels'],{'private-model':2})
        for key,expected in [('missing',['missing']),('unresolved',['no-parent-metadata']),
                             ('imported',['copy']),('jobs',['job','scheduled'])]:
            self.assertCountEqual(audit['review'][key],expected)
        for changes in [dict(ampMain=['child']),dict(ampParents={'child':'other'}),
                        dict(ampParents={'main':'nested'},ampMain=[]),dict(ampExpected=[])]:
            with self.assertRaises(ValueError):
                read_inputs({**spec,**changes})

    def test_amp_bad_files_do_not_remove_good_threads(self):
        self.write('ok.json',dict(id='ok',messages=[dict(role='user',createdAt=stamp(1),content='hello')]))
        (self.root/'bad.json').write_text('{bad')
        self.write('malformed.json',dict(id='oops',messages=[dict(role='user',createdAt=stamp(2),content=[1])]))
        audit={}
        q,_,_=read_inputs(dict(amp=[self.root],ampMain=['ok','oops']),audit)
        self.assertEqual([r['w'] for r in q],[1])
        self.assertEqual(len(audit['review']['invalid']),2)
        self.assertNotIn('bad.json',repr(q))

    def test_amp_automation_opened_confirmed_worker_not_a_job(self):
        def thread(key,**extra):
            return dict(id=key,messages=[
                dict(role='user',createdAt=stamp(2),meta=dict(fromAutomation=True,**extra),content='work'),
                dict(role='assistant',createdAt=stamp(6),state=dict(type='complete',stopReason='end_turn'))])
        self.write('w.json',thread('w'))
        self.write('j.json',thread('j',automationType='schedule'))
        q,main,w=read_inputs(dict(amp=[self.root],ampParents={'w':'parent','j':'parent'}))
        self.assertFalse(q or main)
        self.assertEqual(list(w.values()),[[(2,6)]])

    def test_amp_launch_only_nested_pi_calls_and_roster(self):
        keys = ['T-00000000-0000-0000-0000-%012d'%i for i in range(4)]
        for i,key in enumerate(keys):
            start = dict(role='user',createdAt=stamp(3),content=[dict(type='text',text='private')])
            self.write(str(i)+'.json',dict(id=key,created=1794787203000,messages=[start]))
        def nested(name,key):
            return dict(name=name,arguments={'threadId':key},status='ok')
        self.write('launch.jsonl',{'type':'session','id':'root'},
                   message(1,'user','not part of the prompt sample'),
                   message(2,'assistant',[dict(type='toolCall',name='codemode',id='tool',
                                arguments={'code':'tools.create_thread()'})]),
                   message(4,'toolResult',[],toolName='codemode',toolCallId='tool',
                           nestedCalls={'calls':[dict(name='create_thread',status='ok')]*2}),
                   message(6,'toolResult',[],toolName='codemode',toolCallId='status',
                           nestedCalls={'calls':[nested('get_thread_status',k) for k in keys[:2]]}),
                   message(7,'assistant',[dict(type='toolCall',name='create_thread',id='later')]),
                   message(8,'toolResult',keys[2],toolName='create_thread',toolCallId='later'))
        audit={}
        q, parents, workers = read_inputs({'amp':[self.root],'ampLaunchLogs':[self.root]},audit)
        self.assertFalse(q or parents)
        self.assertEqual(len(workers),2)
        self.assertEqual(len({k[0] for k in workers}),1)
        self.assertCountEqual(audit['review']['unresolved'],keys[2:])

    def test_amp_mixed_wait_aborted_and_other_users(self):
        start=dict(role='user',createdAt=stamp(0),content=[dict(type='text',text='own')])
        calls=[dict(type='tool_use',name=name,id=name) for name in ('wait','read')]
        assistant=dict(role='assistant',createdAt=stamp(3),content=calls,
                       state=dict(type='complete',stopReason='tool_use'))
        doc=dict(id='one',creatorUserID='self',messages=[
            start,assistant,dict(role='user',createdAt=stamp(303),
              content=[dict(type='tool_result',toolUseID=c['id']) for c in calls]),
            dict(assistant,createdAt=stamp(305),content=calls[1:]),
            dict(start,createdAt=stamp(400),meta={'fromUserID':'other'}),
            dict(start,createdAt=stamp(405),content=[dict(type='text',text='system',hidden=True)]),
            dict(start,createdAt=stamp(500),meta={'spaceSlackChannelsEvent':True})])
        audit={}
        q,parents,_=read_inputs({'amp':[self.write('one.json',doc)],'ampMain':['one']},audit)
        self.assertEqual([m['seconds'] for m in q],[5])
        self.assertEqual(parents[q[0]['sid']],[(0,3),(303,305)])
        self.assertEqual(audit['evidence'],dict(mixed=1,partial=1))

    def test_pi_fork_repeated_history_and_copies(self):
        shared = [message(0, 'user', 'x'), message(1, 'assistant', 'y')]
        self.write('a.jsonl', {'type': 'session', 'id': 'a'}, *shared)
        self.write('b.jsonl', {'type': 'session', 'parentSession': 'a.jsonl', 'id': 'b'}, *shared,
                   message(2, 'user', 'x'), message(3, 'assistant', 'z'))
        self.write('copy.jsonl', {'type': 'session', 'id': 'a'}, *shared)
        self.write('a/child.jsonl', {'type': 'session', 'id': 'w', 'parentSession': 'a.jsonl'}, *shared,
                   message(4, 'user', 'Task: synthetic'), message(6, 'assistant', 'x'))
        prompts, main, workers = read_inputs({'pi': [self.root]})
        self.assertEqual(workers, {(prompts[0]['sid'], 'pi', 2): [(4, 6)]})
        self.assertEqual([q['t'] for q in prompts], [0, 2])
        self.assertEqual(list(main.values()), [[(0, 1)], [(2, 3)]])

    def test_claude_waiting_async_replay_untimed_and_branch(self):
        def launch(t, tool):
            return code(t, 'assistant', [{'type': 'tool_use', 'name': 'Agent', 'id': tool}])

        def result(t, tool, **data):
            return code(t, 'user', [{'type': 'tool_result', 'tool_use_id': tool}],
                        toolUseResult=dict(agentId='worker-' + tool, **data))

        rows = [code(0, 'user', 'sdk', turnOrigin='sdk'), code(1, 'user', 'x', isSidechain=True),
                code(2, 'user', 'alpha'), launch(3, 'a'), result(12, 'a', status='completed', totalDurationMs=12000),
                launch(15, 'b'), result(16, 'b', status='async_launched'),
                launch(17, 'c'), result(18, 'c', status='async_launched'),
                code(20, 'assistant', 'x'),
                code(900, 'user', '<task-notification><task-id>worker-b</task-id><duration_ms>400000</duration_ms>'),
                result(901, 'a', status='completed', totalDurationMs=12000)]
        self.write('a.jsonl', *rows)
        self.write('b.jsonl', *[dict(e, sessionId='branch') for e in rows], code(920, 'user', 'beta'), code(930, 'assistant', 'z'))
        prompts, main, workers = read_inputs({'claude': [self.root]})
        first, second = prompts
        sid = first['sid']
        self.assertEqual(first['tools'], Counter(delegate=3))
        self.assertEqual(first['seconds'], 7)
        self.assertEqual(main[sid], [(2, 3), (12, 15), (16, 17), (18, 20)])
        self.assertEqual(main[second['sid']], [(920, 930)])
        self.assertEqual(workers, {(sid, 'claude', 0): [(3, 12)], (sid, 'claude', 1): [(16, 416)],
                                   (sid, 'claude', 2): []})

    def test_desktop_and_cloud_mirrors_and_continued_blocks(self):
        def chunk(t):
            e = code(t, 'assistant', 'x')
            e['message'].update(id='shared', model='m', stop_reason='end_turn')
            return e

        desktop = self.write('desktop.jsonl', code(1, 'user', 'alpha beta'), chunk(2), chunk(3))
        self.write('cloud/conversations.json', [dict(uuid='cloud', chat_messages=[
            dict(uuid='h', sender='human', created_at=stamp(1), text='alpha\nbeta'),
            dict(uuid='i', sender='human', created_at=stamp(30), content=[{'type': 'text', 'text': 'beta'}]),
            dict(uuid='j', sender='assistant', created_at=stamp(33), text='z')])])
        prompts, main, _ = read_inputs({'chat': [self.root], 'claude': [self.root], 'desktop': [desktop]})
        self.assertEqual([(q['h'], q['t'], q['seconds']) for q in prompts], [('desktop', 1, 2), ('chat', 30, 0)])
        self.assertFalse(prompts[1]['toolsKnown'])
        self.assertEqual(main[prompts[1]['sid']], [])

    def test_codex_rollout_user_mirror_and_subagents(self):
        rows = [rollout(0, 'session_meta', source='cli', id='one'), rollout(0, 'turn_context', model='m'),
                rollout(1, 'response_item', type='message', role='user'),
                rollout(1, 'event_msg', type='user_message', message='alpha beta'),
                rollout(3, 'response_item', type='function_call', name='spawn_agent'),
                rollout(4, 'response_item', type='function_call', name='wait_agent', call_id='w'),
                rollout(30, 'response_item', type='function_call_output', call_id='w'),
                rollout(31, 'response_item', type='message', role='assistant', phase='final_answer'),
                rollout(32, 'event_msg', type='task_complete'), rollout(33, 'response_item', type='reasoning')]
        self.write('rollout-a.jsonl', *rows)
        self.write('rollout-b.jsonl', *rows)
        self.write('rollout-child.jsonl', rollout(1, 'session_meta', source={'subagent': {}}),
                   rollout(2, 'event_msg', type='user_message', message='child'))
        prompts, main, _ = read_inputs({'codex': [self.root]})
        q, = prompts
        self.assertEqual((q['h'], q['w'], q['model'], q['seconds']), ('codex', 2, 'm', 4))
        self.assertEqual(q['tools'], Counter(delegate=1, other=1))
        self.assertEqual(main[q['sid']], [(1, 3), (3, 4), (30, 31)])

    def test_codex_completed_items_not_setup_or_exec(self):
        def submitted(t, key, text):
            return rollout(t,'event_msg',type='item_completed',item=dict(
                type='UserMessage',id=key,content=[dict(type='text',text=text),dict(type='local_image',path='canary')]))
        rows=[rollout(0,'event_msg',type='task_started'),rollout(0,'turn_context',model='gpt-6.1-sol'),
              rollout(1,'response_item',type='message',role='user',content=[dict(type='text',text='setup')]),
              rollout(1,'event_msg',type='user_message',message='hello there'),
              submitted(2,'a','<system_instruction>tool context</system_instruction>hello there'),
              rollout(4,'response_item',type='message',role='assistant'),
              submitted(5,'b','next'),rollout(6,'event_msg',type='task_complete'),
              rollout(7,'event_msg',type='task_started'),rollout(8,'event_msg',type='user_message',message='legacy'),
              rollout(22*86400,'event_msg',type='task_started'),submitted(22*86400,'c','late')]
        for name,source in [('direct','vscode'),('copy','vscode'),('title','exec'),('child',{'subagent':{}})]:
            self.write(name+'.jsonl',rollout(0,'session_meta',source=source,id='one' if source=='vscode' else name),*rows)
        q,main,w=read_inputs({'codex':[self.root]})
        self.assertEqual([(r['t'],r['w'],r['seconds']) for r in q],[(2,2,2),(5,1,1),(8,1,0)])
        self.assertEqual((len(main),len(w)),(1,0))

    def test_partial_event_only_exports_leave_tools_unknown(self):
        code_path = self.write('session.jsonl', code(0, 'user', 'alpha'))
        rollout_path = self.write('rollout.jsonl', rollout(2, 'event_msg', type='user_message', message='x'),
                                  rollout(5, 'event_msg', type='agent_message'))
        prompts, _, _ = read_inputs({'claude': [code_path], 'codex': [rollout_path]})
        self.assertEqual([(q['seconds'], q['toolsKnown']) for q in prompts], [(0, False), (3, False)])

    def test_normalized_metadata_window_offsets_and_unknowns(self):
        row = dict(h='cowork', session='x', timestamp='2026-11-15T23:00:00-01:00', words=2, delegate=1,
                   model='m', link=True, intervals=[[stamp(1), stamp(4)], [stamp(4), stamp(150)]])
        path = self.write('a.jsonl', row, row, dict(row, timestamp=stamp(22 * 86400)))
        other = self.write('b.jsonl', dict(session='x', timestamp=stamp(86400), words=7))
        prompts, main, workers = read_inputs({'normalized': [path], 'antigravity': [other]})
        first, second = prompts
        self.assertEqual((first['h'], first['t'], first['seconds'], first['tools']['delegate']), ('cowork', 0, 149, 1))
        self.assertEqual(main[first['sid']], [(1, 4), (4, 150)])
        self.assertEqual((second['day'], second['h'], second['w']), (1, 'antigravity', 7))
        self.assertFalse(second['toolsKnown'] or second['linkKnown'] or second['seconds'])
        self.assertEqual(main[second['sid']], [])
        self.assertEqual(workers, {})

    def test_reject_invalid_normalized_evidence(self):
        row = dict(h='other', timestamp=stamp(1), words=2, session='a')
        for fields in [dict(link='true'), dict(delegate=-1), dict(h='unknown'), dict(words=True),
                       dict(intervals=[[stamp(303), stamp(2)]]), dict(intervals=[[stamp(0), stamp(2)]]),
                       dict(intervals=[[stamp(1), stamp(4)], [stamp(3), stamp(5)]])]:
            path = self.write('normalized.jsonl', dict(row, **fields))
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                read_inputs({'normalized': [path]})

    def test_reject_bad_or_unrequested_inputs_without_echoing(self):
        self.assertEqual(read_inputs({}), ([], {}, {}))
        outside = self.write('outside.jsonl', message(0, 'user', 'x'))
        inside = self.root / 'inside'
        inside.mkdir()
        (inside / 'link.jsonl').symlink_to(outside)
        self.assertEqual(read_inputs({'pi': [inside]}), ([], {}, {}))
        bad = self.root / 'bad.jsonl'
        bad.write_text('not-json')
        for spec in [{'unknown': []}, {'pi': ['']}, {'pi': 'x'}, {'pi': [bad]}, {'other': [outside]},
                     {'other': [self.write('invalid.jsonl', dict(session='a', words=3, timestamp='not-json'))]},
                     {'cowork': [self.write('extra.jsonl', dict(session='a', words=3, timestamp=stamp(0), text='not-json'))]}]:
            with self.assertRaises(ValueError) as error:
                read_inputs(spec)
            self.assertNotIn('not-json', str(error.exception))


if __name__ == '__main__':
    unittest.main()
