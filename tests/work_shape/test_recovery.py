"""Synthetic test cases for missed sources and ambiguous Amp turns."""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(_Path(__file__).resolve().parents[2] / "lib"))
import json
import unittest
import test_reader as fixtures
from test_reader import rollout, stamp
from work_shape.reader import read_inputs

try:
    from compression import zstd
except ImportError:
    zstd = None


class Recovery(unittest.TestCase):
    setUp = fixtures.ReaderTest.setUp
    write = fixtures.ReaderTest.write

    @unittest.skipUnless(zstd, 'Requires Python 3.14')
    def test_codex_archive_and_duplicate(self):
        for i, source in enumerate(('vscode', 'exec', {'subagent': {}})):
            path = self.write(f'archived_sessions/{i}.jsonl',
                rollout(0, 'session_meta', id=str(i), source=source),
                rollout(1, 'event_msg', type='user_message', message='hello'),
                rollout(6, 'event_msg', type='task_complete'))
            packed = path.with_suffix('.jsonl.zst')
            packed.write_bytes(zstd.compress(path.read_bytes()))
            if i == 0:
                direct = packed
            else:
                path.unlink()
        for inputs in ([direct], [self.root]):
            q, _, _ = read_inputs({'codex': inputs})
            self.assertEqual([x['seconds'] for x in q], [5])

    def test_damaged_codex_is_not_silently_skipped(self):
        (self.root / 'hidden.jsonl.zst').write_bytes(b'not a frame')
        with self.assertRaisesRegex(ValueError, 'Codex|codex'):
            read_inputs({'codex': [self.root]})

    def test_chatgpt_branches_and_mirrors(self):
        def node(key, t=1794787200, role='user', **meta):
            return dict(message=dict(id=key, author=dict(role=role), create_time=t,
                metadata=meta, content=dict(content_type='multimodal_text', parts=[
                    'two words', dict(asset_pointer='private-file')])))
        conv = dict(id='session', current_node='second', mapping={
            'root':dict(message=None), 'first':node('first'), 'second':node('second',1794787201.5),
            'past':node('past',1794787199), 'late':node('late',1796688000),
            'hidden':node('hidden',is_visually_hidden_from_conversation=True),
            'absent':node('absent',None), 'reply':node('reply',role='assistant'),
            'context':dict(message=dict(author=dict(role='user'), create_time=1794787202,
                content=dict(content_type='user_editable_context',parts=['private profile'])))})
        self.write('conversations-000.json',[conv])
        self.write('conversations-001.json',[conv, dict(id='two',mapping={'third':node('third',1794787202)})])
        q, main, _ = read_inputs({'chatgpt':[self.root]})
        self.assertEqual([(x['h'],x['t'],x['w'],x['seconds']) for x in q],
                         [('chatgpt',t,2,0) for t in (0,1.5,2)])
        self.assertEqual(len(main),2)
        self.assertFalse(any(main.values()))
        self.assertNotIn('private',repr(q))

    def test_distinct_prompts_in_same_minute(self):
        rows = [dict(session='s', timestamp=stamp(0), words=3, ordinal=n) for n in (1,2,2)]
        q, _, _ = read_inputs({'cowork':[self.write('web.jsonl',*rows)]})
        self.assertEqual([x['seconds'] for x in q], [0,0])

    def test_steering_preserves_clock_but_breaks_request_chain(self):
        def ask(t, **meta):
            return dict(role='user',createdAt=stamp(t),content='ask',meta=meta)
        def reply(t, call=None):
            return dict(role='assistant',createdAt=stamp(t),
                state=dict(type='complete',stopReason='tool_use' if call else 'end_turn'),
                content=[dict(type='tool_use',id=call,name='task')] if call else [])
        def result(t, call):
            return dict(role='user',createdAt=stamp(t),content=[dict(type='tool_result',toolUseID=call)])
        self.write('root.json',dict(id='root',messages=[
            ask(0),reply(2,'before'),ask(3,steer=True),result(4,'before'),
            reply(6,'after'),result(7,'after'),reply(9),ask(80),reply(82)]))
        self.write('before.json',dict(id='before',messages=[
            ask(2,fromExecutorThreadID='root',fromToolUseID='before'),reply(10),
            ask(11,fromDeviceID='device'),reply(12,'old'),ask(13,steer=True,fromDeviceID='device'),
            result(14,'old'),reply(16,'new'),result(17,'new'),reply(19)]))
        for parent, call in [('root','after'),('before','new'),('after','nested')]:
            self.write(call+'.json',dict(id=call,messages=[
                ask(20,fromExecutorThreadID=parent,fromToolUseID=call),
                reply(21,'nested'),result(22,'nested'),reply(30)]))
        audit = {}
        q,main,workers = read_inputs({'amp':[self.root],'ampMain':['root']},audit)
        self.assertEqual([x['seconds'] for x in q],[2,0,1,0,2])
        self.assertEqual([x.get('taskSeconds',x['seconds']) for x in q],[10,0,1,0,2])
        self.assertEqual(sum(x.get('uniqueWorkers',0) for x in q),1)
        self.assertEqual(audit['evidence']['steering'],2)
        self.assertEqual(main[q[0]['sid']],[(0,2),(4,6),(7,9),(80,82)])
        self.assertEqual(q[2]['directParts'],[(11,12),(14,16),(17,19)])
        self.assertEqual(len(workers),4)
        self.assertIn((22,30),q[2]['threadParts'])  # descendant still belongs to this conversation
