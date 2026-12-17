"""Check the public counters with small, invented local histories."""
import sys
from pathlib import Path as _Path
sys.path.insert(0, str(_Path(__file__).resolve().parents[2] / "lib"))
import json
import unittest

from work_shape.reader import _new_prompt, _union
from work_shape.turns import _TurnLinks
from work_shape.report import summarize


def profile(records, links=None, owner=0):
    prompts, main = [], {}
    for sid, t, steps in records:
        q = _new_prompt('pi', sid, t, 'private canary')
        q.update(seconds=sum(b-a for a,b in steps), finish='stop' if steps else None)
        prompts.append(q)
        main.setdefault(sid, []).extend(steps)
    workers = {}
    if links:
        graph = _TurnLinks()
        for child, steps in links.items():
            graph.portions.append((('prompt',id(prompts[owner])),('pi',child),steps))
            workers[prompts[owner]['sid'],'pi',child] = steps
        graph.apply(prompts,_union)
    result = summarize((prompts,main,workers))
    assert 'private' not in json.dumps(result)
    return result['shapes']


class ShapeTests(unittest.TestCase):
    def test_switches_and_untimed_returns_across_midnight(self):
        s = profile([('private A',0,[(0,2)]),('B',1,[]),('private A',3,[]),
                     ('C',86400,[]),('B',86401,[]),('B',86402,[])])
        self.assertEqual(s['triples'],dict(AAA=0,AAB=0,ABA=1,ABB=1,ABC=0))
        self.assertEqual(s['switches'],dict(today=1,priorDay=1,firstSeen=1,live=1,liveReturn=1,untimed=2))
        self.assertEqual(s['repeatThreads'],1)
        self.assertEqual(s['attributed'],1)
        self.assertIsNone(s['delayMedian'])
        self.assertEqual(s['background']['timed'],0)

    def test_rally_inside_an_older_request_and_a_gap(self):
        s = profile([('A',0,[(0,10),(100,200)]),('B',1,[(1,2)]),('B',3,[(3,4)]),
                     ('B',6,[(6,8)]),('C',30,[(30,40)])])
        self.assertEqual(s['background'],dict(timed=3,nested=3,normalNested=3,rallies=1))
        self.assertEqual(s['delayN'],2)
        self.assertEqual(s['delayMedian'],1.5)
        self.assertEqual(s['overlap']['0'],[3,4,3,4])

    def test_overlap_counts_seconds_once_and_pairs_separately(self):
        s = profile([('A',0,[(0,80)]),('B',1,[(1,70)]),('C',2,[(2,65)])])
        self.assertEqual(s['overlap']['60'],[3,69,3,69])
        self.assertEqual(s['overlap']['300'],[0,0,0,0])
        self.assertEqual(s['background']['nested'],2)

    def test_same_counts_with_different_dates_and_unrelated_thread_names(self):
        def tables(offset, labels):
            rows = [('host',offset,[(offset,offset+100)])]
            rows.extend((name,t,[(t,t+1)]) for name,t in zip(labels,range(offset+2,offset+12,2)))
            return profile(rows)['tables']
        a = tables(0,'ABABA')
        self.assertEqual(a,tables(86410,'XYXYX'))
        self.assertEqual(a['windows']['ABAB'],[2,2,2])
        self.assertEqual(a['windows']['ABABA'],[1,1,1])
        self.assertEqual(a['moves']['today_done']['next'],[0,2,0,1])
        self.assertEqual(a['moves']['today_done']['away'],[0,2,0,0,0,0,1])
        self.assertEqual(sum(a['moves']['new_live']['delay']),0)
        self.assertEqual(sum(a['moves']['today_done']['delay']),3)

    def test_recompute_thresholds_without_summing_simultaneous_pairs(self):
        from work_shape.report import SECONDS
        s = profile([('A',0,[(0,100)]),('B',1,[(1,99)]),('C',2,[(2,8),(99,110)])])
        rows = s['tables']['overlap']
        def above(seconds):
            return [sum(col) for col in zip(*rows[SECONDS.index(seconds):])]
        self.assertEqual(above(0),[3,99,3,99])
        self.assertEqual(above(5),[3,99,3,99])
        self.assertEqual(above(90),[1,98,1,98])
        self.assertEqual(above(120),[0,0,0,0])

    def test_untimed_prompts_have_their_own_column(self):
        s = profile([('A',0,[]),('B',1,[(1,2)]),('A',3,[])])['tables']
        self.assertEqual(s['size']['opening'][0][-1],1)
        self.assertEqual(s['size']['opening'][0][0],1)
        self.assertEqual(s['size']['follow'][0][-1],1)
        self.assertEqual(s['windows']['ABA'],[1,0,0])

    def test_no_time_cutoff_and_no_comparing_overlapping_exchanges(self):
        def sample(scale):
            times = [0,10,15,30,50,90]
            lengths = [1,1,12,1,1,2]
            return profile([('A',t*scale,[(t*scale,(t+n)*scale)]) for t,n in zip(times,lengths)])['tables']['pace']
        p = sample(1)['AAA']
        self.assertEqual(p['span']['times']['n'],4)
        self.assertEqual(p['gap']['times']['points'][2],17.5)
        self.assertEqual(p['delay']['times']['points'][2],14)
        for metric in ('span','gap','delay'):
            # Only the first and last triples are disjoint. Scaling time changes no ranks.
            self.assertEqual(p[metric]['longer'],1)
            self.assertEqual(p[metric]['shorter'],0)
            self.assertEqual(p[metric]['mean'],sample(100)['AAA'][metric]['mean'])

    def test_a_longer_thread_gets_no_extra_vote(self):
        rows = [('A',0,[]),('A',2,[(2,3)]),('A',5,[(5,7)]),('A',9,[(9,12)]),('A',14,[(14,18)]),
                ('B',20,[]),('B',22,[(22,26)]),('B',28,[]),('B',33,[(33,34)])]
        p = profile(rows)['tables']['pace']['thread']['gap']
        self.assertEqual((p['longer'],p['shorter'],p['threads'],p['mean']),(1,3,2,.5))

    def test_compare_within_conversations_and_report_missing_work_and_ties(self):
        rows = [('A',0,[]),('B',1,[]),('A',2,[(2,3)]),('B',3,[(3,5)]),
                ('A',5,[]),('A',9,[(9,10)]),('B',11,[]),('B',20,[])]
        p = profile(rows)['tables']['pace']['thread']
        self.assertEqual(p['gap']['measured'],3)
        self.assertEqual(p['gap']['tied'],1)
        self.assertIsNone(p['gap']['mean'])
        self.assertEqual(p['delay']['times']['n'],2)

    def test_active_time_ignores_idle_gaps_and_clips_linked_work(self):
        rows = [('A',0,[]),('A',1,[(1,4)]),('A',8,[])]
        p = profile(rows,{'one':[(2,5),(7,10)],'two':[(3,4)]})['tables']['pace']
        self.assertEqual(p['thread']['work']['points'][2],3.5)
        self.assertEqual(p['AAA']['work']['points'][2],2)
        self.assertEqual(p['AAA']['delay']['times']['n'],0)

    def test_live_switch_return_states_use_recorded_intervals_not_envelopes(self):
        start = [('A',0,[(0,1)]),('A',2,[(2,3)]),('A',4,[(4,5)]),('B',6,[])]
        for back, expected, day in [(7,3,1),(8,4,1),(10,3,1),(12,5,1),(86401,5,2),(None,0,0)]:
            rows = start + ([('A',back,[])] if back else [])
            j = profile(rows, {'child':[(5,8),(10,12)]}, owner=2)['tables']['journeys']
            self.assertEqual(j['cells']['AAA'],[[3,1,1,2,3,day,expected,1]])
            self.assertEqual(j['histograms']['larger'],[[50,1]])
            self.assertEqual(j['samples']['sole']['larger'],1)
            self.assertEqual(j['samples']['requestOut']['groups'],int(back is None))

    def test_incomplete_groups_are_not_negative_evidence(self):
        rows = [('A',0,[]),('A',1,[(1,2)]),('A',2,[(2,6)]),('B',3,[])]
        j = profile(rows)['tables']['journeys']
        self.assertEqual(j['cells']['AAA'],[[0,0,1,2,2,0,0,1]])
        self.assertEqual(j['samples']['other']['groups'],0)
        self.assertEqual(j['samples']['all']['work']['n'],1)
        self.assertEqual(j['samples']['all']['timed'],0)

    def test_request_work_continues_after_next_prompt_without_crediting_it_twice(self):
        rows = [('A',0,[(0,1)]),('A',2,[(2,3)]),('A',4,[(4,5)]),
                ('A',7,[(7,8)]),('A',12,[(12,13)]),('A',18,[(18,22)])]
        t = profile(rows,{'child':[(4,14)]},owner=2)['tables']
        for clock in [t['checks']['main'],t['checks']['clipped'],t['pace']]:
            self.assertEqual(clock['AAA']['gap']['mean'],0)
        for clock in [t['requestPace'],t['checks']['linked']]:
            self.assertEqual(clock['AAA']['gap']['mean'],1)
        self.assertEqual(t['journeys']['samples']['singleBlock']['groups'],4)
        self.assertEqual(t['journeys']['samples']['blockEnd']['groups'],1)
        self.assertEqual(t['journeys']['samples']['requestIn']['threads'],1)

    def test_workers_elsewhere_count_once_but_not_in_their_own_thread(self):
        qs = [_new_prompt('pi',sid,t,'canary') for sid,t in [('A',0),('A',2),('B',3),('B',4),('B',5)]]
        main = {'A':[(0,1)],'B':[]}
        workers = {('A','pi',1):[(1,4)],('A','pi',2):[(1,4)],('A','amp','B'):[(4,6)]}
        counts = summarize((qs,main,workers))['counts']
        self.assertEqual(counts['busy'],0)
        self.assertEqual(counts['otherBusy'],1)

    def test_a_prompt_during_a_fork_does_not_rule_out_a_later_return(self):
        q = [('A',0,[]),('A',3,[]),('A',6,[]),('A',7,[])]
        s = profile(q,{'private child':[(1,5)],'two':[(2,6)],'three':[(3,4)]})
        self.assertEqual(s['forks'],dict(linked=1,multiple=1,concurrent=1,nextDuring=1,nextAfter=0,
                                         returnAfter=1,sameDayAfter=1,repeatSameDay=1,resumed=0))
        self.assertEqual(s['forkMedian'],3)
        self.assertEqual(s['tables']['forks']['during_unseen'][0],1)
        serial = profile(q,{'one':[(1,3)],'two':[(3,6)]})
        self.assertEqual(serial['forks']['multiple'],1)
        self.assertEqual(serial['forks']['concurrent'],0)
        self.assertIsNone(serial['forkMedian'])
