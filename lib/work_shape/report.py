# Local report compiler, with the shared clock in clock.py.
import argparse
import json
import os
import re
import statistics
from collections import Counter, defaultdict
from pathlib import Path
from .reader import _union, read_inputs
from .clock import spans, clock, primary_streams, with_jobs

DAY=86400
DAYS=22
MODELS={'gpt-5.6-sol','gpt-6-sol','gpt-6.1-sol','gpt-6.2-sol','gpt-6-astra','gpt-6.3-astra'}
CLAUDE=re.compile(r'claude-(?:opus|sonnet|haiku|fable)-\d{1,2}(?:-\d{1,2})?')
SOURCES={'pi','claude','desktop','cowork','chat','chatgpt','antigravity','codex','other','amp'}


def public_model(model):
    # Only released model names leave the Mac; anything else could be a private name.
    return isinstance(model,str) and (model in MODELS or CLAUDE.fullmatch(model) is not None)


def distribution(values):
    if not values:return {'n':0,'points':[None]*6}
    q=statistics.quantiles(values,n=100,method='inclusive') if len(values)>1 else values*99
    return {'n':len(values),'points':[round(q[i-1],3) for i in (10,25,50,75,90,99)]}


def linked_distributions(prompts,parents,workers):
    def length(parts):return sum(b-a for a,b in _union(parts))
    families={sid:list(parts) for sid,parts in parents.items()}
    for (sid,_,_),parts in workers.items():
        if sid in families:families[sid].extend(parts)
    for q in prompts:
        families[q['sid']].extend(q.get('returns',[]))
        families[q['sid']].extend(q.get('directParts',[]))
        families[q['sid']].extend(q.get('threadParts',[]))
    times=[q.get('taskSeconds',q['seconds']) for q in prompts]
    request=distribution([v for v in times if v>0])
    request['linked']=sum(q.get('uniqueWorkers',0) for q in prompts)
    return dict(request=request,
                worker=distribution([length(v) for v in workers.values() if v]),
                thread=distribution([length(v) for v in families.values() if v]))


def activity(streams):
    if not any(streams.values()):return None
    c=clock(streams)
    return {k:c[k] for k in ('total','daily','split','bins','busiest','distinct','peak')}


def amp_evidence(audit):
    # No identifiers, raw model labels, or source strings cross this boundary.
    coverage = {k:len(audit['review'][k]) for k in ('jobs','unresolved','missing','noEvents','imported','invalid')}
    coverage['listed']=audit.get('listed')
    coverage['usage']=audit.get('usage')
    if coverage['listed'] is None:
        coverage['missing']=None
    coverage.update({k:audit['evidence'][k] for k in ('mixed','partial','steering')})
    counts = Counter()
    for model,n in audit['workerModels'].items():
        counts[model if public_model(model) or model in ('mixed','missing') else 'other'] += n
    return dict(coverage=coverage,workerModels=counts)


# agent-default (not a user rule): 2026-12-14. Reporting bins, not run boundaries.
SECONDS = (0,5,10,15,20,30,45,60,90,120,180,240,300,360,480,600,900,1200,1800,2700,3600,7200,14400,28800,86400)
WORDS = (0,5,10,20,40,80,160,320,640)


def work_after_prompts(q, primary):
    """Observed thread activity before the next submission there, not time spent waiting."""
    streams = {sid:list(steps) for sid,steps in primary.items()}
    for row in q:
        steps = streams[row['sid']]
        for worker in row.get('workerParts', ()):
            steps.extend(worker)
        steps.extend(row.get('returns', ()))
        steps.extend(row.get('threadParts', ()))
    # Each thread is scanned once. Split at the next prompt, even across midnight.
    streams = {sid:_union(steps) for sid,steps in streams.items()}
    stop = {}
    work = [0.] * len(q)
    for i in reversed(range(len(q))):
        sid, start = q[i]['sid'], q[i]['t']
        steps = streams[sid]
        end = stop.get(sid, DAY*DAYS)
        while steps and steps[-1][1] > start:
            a,b = steps.pop()
            work[i] += max(0., min(b,end)-max(a,start))
            if a < start:
                steps.append((a,start))
        stop[sid] = start
    return work


def pace_summary(groups, comparable=None, linked=None):
    """Compare disjoint exchanges within one thread using unrounded measurements."""
    from itertools import combinations

    summary = {}
    for key, samples in groups.items():
        result = {'work':distribution([work for _,_,_,_,work in samples if work>0])}
        for metric in ('span','gap','delay'):
            timed = defaultdict(list)
            values = []
            for sid, start, end, speed, work in samples:
                value = speed[metric]
                if value is not None:
                    values.append(value)
                    if work>0:
                        timed[sid].append((start,end,value,work))
            longer = shorter = tied = 0
            rates = []
            for sid,thread in timed.items():
                wins = losses = 0
                for (_,end,x,a),(start,other_end,y,b) in combinations(thread,2):
                    if end>=start or (linked is not None and end not in linked and other_end not in linked):
                        continue
                    if x==y or a==b:
                        tied += 1
                    elif (x<y)==(a>b):
                        wins += 1
                    else:
                        losses += 1
                if wins+losses:
                    rates.append(wins/(wins+losses))
                    if comparable is not None and key=='AAA' and metric=='gap':
                        comparable.add(sid)
                longer += wins
                shorter += losses
            result[metric] = dict(times=distribution(values), measured=sum(map(len,timed.values())),
                                  longer=longer, shorter=shorter, tied=tied, threads=len(rates),
                                  mean=statistics.mean(rates) if rates else None)
        summary[key] = result
    return summary


def request_clock(q, main):
    """Keep exact attributed intervals. A duration is not a stop timestamp."""
    clocks = []
    for i, row in enumerate(q):
        seconds = row.get('taskSeconds', row['seconds'])
        pieces = row.get('requestParts') or _union([
            *main.get(i, ()), *row.get('returns', ()),
            *(part for stream in row.get('workerParts', ()) for part in stream)])
        clocks.append(pieces if seconds and abs(sum(b-a for a,b in pieces)-seconds)<.001 else [])
    return clocks


def journeys(q, clocks, following, compares):
    """Pooled counts sorted by category. No event order, timestamps or join keys."""
    totals = [row.get('taskSeconds',row['seconds']) for row in q]
    def phase(i, j):
        if j is None:
            return 0  # No such prompt in the study
        if not clocks[i] or q[j]['t']==q[i]['t']:
            return 1  # Unknown timing or ordering
        t = q[j]['t']
        if any(a<=t<b for a,b in clocks[i]):
            return 3 if any(a<=t<b for parts in q[i].get('workerParts',()) for a,b in parts) else 2
        return 4 if t < clocks[i][-1][1] else 5  # Gap vs after last observed step

    cells = {'A'*n:Counter() for n in range(1,6)}
    triples = defaultdict(list)
    samples = defaultdict(list)
    for i,row in enumerate(q):
        sid = row['sid']
        nxt = i+1 if i+1<len(q) else None
        back = following.get(i)
        dest = 0 if nxt is None else 1 if nxt==back else 2
        at_next, at_back = phase(i,nxt), phase(i,back)
        day = 0 if back is None else 1 if q[back]['day']==row['day'] else 2
        finish = int(row.get('finish') in ('stop','end_turn','task_complete','turn_complete'))
        linked = min(2,len(row.get('workerParts',())))
        for n in range(1,6):
            start = i+1-n
            if start<0 or q[start]['sid']!=sid or q[start]['day']!=row['day']:
                break
            prev = totals[start:i]
            rank = (0 if not totals[i] or not all(prev) else 1 if not prev or totals[i]<=max(prev)
                    else 2 if totals[i]<=sum(prev) else 3)
            cells['A'*n][rank,linked,finish,dest,at_next,day,at_back] += 1
            if n==3:
                triples[sid].append(i)
                samples['all'].append(i)
                if nxt!=back or day!=1:
                    samples['blockEnd'].append(i)
                if all(x.get('finish') in ('stop','end_turn','task_complete','turn_complete') for x in q[i-2:i+1]):
                    samples['normal'].append(i)
                if back is None:
                    samples['terminal'].append(i)
                    samples['requestIn' if sid in compares['request'] else 'requestOut'].append(i)
                    samples['terminalIn' if sid in compares['thread'] else 'terminalOut'].append(i)
                if rank:
                    samples['larger' if rank==3 else 'other'].append(i)
                if dest==2 and at_next in (2,3):
                    samples['liveSwitch'].append(i)
    for sid, indices in triples.items():
        samples['first'].append(indices[0])
        if len(indices)==1:
            samples['sole'].extend(indices)
        # A single uninterrupted run may yield many overlapping triples.
        if indices[-1]-indices[0]+1==len(indices) and q[indices[0]]['day']==q[indices[-1]]['day']:
            samples['singleBlock'].extend(indices)
        samples['compared' if sid in compares['request'] else 'omitted'].extend(indices)
        samples['oldIn' if sid in compares['thread'] else 'oldOut'].extend(indices)

    def describe(indices):
        from bisect import bisect_right
        timed=[i for i in indices if min(totals[i-2:i+1])>0]
        bands = [0]*len(SECONDS)
        for i in indices:
            if totals[i]>0:
                bands[bisect_right(SECONDS,totals[i])-1] += 1
        return dict(groups=len(indices), threads=len({q[i]['sid'] for i in indices}),
                    timed=len(timed), timedThreads=len({q[i]['sid'] for i in timed}),
                    larger=sum(totals[i]>sum(totals[i-2:i]) for i in timed),
                    bands=bands, work=distribution([totals[i] for i in indices if totals[i]>0]))
    # Pool medians from counts, not medians of medians. Deciseconds are
    # reporting precision only; comparisons above use the original values.
    histograms = {}
    for k in ('larger','other','terminalIn','terminalOut','requestIn','requestOut'):
        counts = Counter(round(totals[i]*10) for i in samples[k] if totals[i]>0)
        histograms[k] = [[bucket,n] for bucket,n in sorted(counts.items())]
    return dict(histograms=histograms, cells={k:[[*key,v] for key,v in sorted(counter.items())] for k,counter in cells.items()},
                samples={k:describe(samples[k]) for k in (
                    'all','first','sole','terminal','terminalIn','terminalOut','larger','other',
                    'liveSwitch','compared','omitted','oldIn','oldOut','blockEnd','normal',
                    'singleBlock','requestIn','requestOut')})


def request_tables(q, main, following, pace):
    clocks = request_clock(q,main)
    totals = [row.get('taskSeconds',row['seconds']) for row in q]
    def replace(work, keys):
        return {k:[(sid,a,b,speed,work[b]) for sid,a,b,speed,_ in pace[k]] for k in keys if k in pace}

    compares = {'thread':set(),'request':set()}
    old = pace_summary(pace, compares['thread'])
    requests = pace_summary(replace(totals,pace), compares['request'])
    # Compare with the main agent alone and with stopping at the next submission.
    focus = ('thread','AAA')
    clipped = []
    for i,parts in enumerate(clocks):
        limit = q[following[i]]['t'] if i in following else DAY*DAYS
        clipped.append(sum(min(b,limit)-a for a,b in parts if a<limit))
    linked = {i for i,x in enumerate(q) if x.get('workerParts')}
    checks = dict(main=pace_summary(replace([x['seconds'] for x in q],focus)),
                  clipped=pace_summary(replace(clipped,focus)),
                  linked=pace_summary(replace(totals,focus),linked=linked))
    return dict(pace=old,requestPace=requests,checks=checks,
                journeys=journeys(q,clocks,following,compares))


def pattern_tables(q, ends, following, active_at, normal, timeline, shared, fork_info, after, main):
    """No dates or join keys. Each table is pooled over the entire study."""
    from bisect import bisect_right
    from itertools import combinations

    def bins():
        return [0] * len(SECONDS)

    def band(value):
        return bisect_right(SECONDS, value)-1

    # A second belongs to the largest qualifying pair active in that second.
    # Reverse sums then give union time at every threshold, even with 3+ runs.
    overlap = [[0,0.,0,0.] for _ in SECONDS]
    clean = {pair for pair in shared if all(map(normal,pair))}
    for pair, length in shared.items():
        row = overlap[band(length)]
        row[0] += 1
        row[2] += pair in clean
    for a,b,active in timeline:
        if len(active)<2:
            continue
        pairs = list(combinations(sorted(active),2))
        overlap[band(max(shared[p] for p in pairs))][1] += b-a
        longest = max((shared[p] for p in pairs if p in clean), default=None)
        if longest is not None:
            overlap[band(longest)][3] += b-a
    for row in overlap:
        for k in (1,3):
            row[k] = round(row[k],6)

    # Reset letters for every window. Send a histogram, not a stream of labels.
    windows = defaultdict(lambda: [0,0,0])
    pace = defaultdict(list)
    # Follow every conversation independently of switches and UTC day boundaries.
    for start, end in following.items():
        gap = q[end]['t']-q[start]['t']
        delay = q[end]['t']-ends[start] if normal(start) and ends[start]<=q[end]['t'] else None
        pace['thread'].append((q[end]['sid'],start,end,dict(span=gap,gap=gap,delay=delay),after[end]))
    moves = defaultdict(lambda: dict(next=[0]*4, away=[0]*7, gap=bins(), delay=bins()))
    forks = defaultdict(bins)
    size = {k:[[0]*(len(SECONDS)+1) for _ in WORDS] for k in ('opening','follow')}
    seen = {}
    for i, row in enumerate(q):
        sid, day, t = row['sid'], row['day'], row['t']
        for width in (3,4,5):
            start = i+1-width
            if start<0 or q[start]['day']!=day:
                break
            letters = {}
            key = ''.join(letters.setdefault(r['sid'],chr(65+len(letters))) for r in q[start:i+1])
            steps = range(start,i)
            complete = all(normal(j) and ends[j]<=q[j+1]['t'] for j in steps)
            speed = dict(span=t-q[start]['t'], gap=max(q[j+1]['t']-q[j]['t'] for j in steps),
                         delay=max(q[j+1]['t']-ends[j] for j in steps) if complete else None)
            pace[key].append((sid,start,i,speed,after[i]))
            values = windows[key]
            values[0] += 1
            values[1] += complete
            values[2] += bool(set.intersection(*active_at[start:i+1]))

        if i and day==q[i-1]['day']:
            prev = q[i-1]
            dest = ('same' if sid==prev['sid'] else 'today' if seen.get(sid)==day else
                    'prior' if sid in seen else 'new')
            state = ('live' if i-1 in active_at[i] else 'untimed' if i-1 not in ends else
                     'done' if normal(i-1) and ends[i-1]<=t else 'other')
            cell = moves[dest+'_'+state]
            nxt = q[i+1] if i+1<len(q) and q[i+1]['day']==day else None
            cell['next'][3 if nxt is None else 0 if nxt['sid']==sid else 1 if nxt['sid']==prev['sid'] else 2] += 1
            back = following.get(i-1)
            # 0, 1, 2, 3, 4 or 5+ intervening prompts; no observed return today.
            cell['away'][6 if back is None or q[back]['day']!=day else min(5,back-i)] += 1
            cell['gap'][band(t-prev['t'])] += 1
            if state=='done':
                cell['delay'][band(t-ends[i-1])] += 1
        if row.get('w') is not None:
            seconds = row.get('taskSeconds',row['seconds'])
            lengths = size['follow' if sid in seen else 'opening']
            lengths[bisect_right(WORDS,row['w'])-1][band(seconds) if seconds>0 else -1] += 1
        seen[sid] = day
        if i in fork_info:
            seconds, last, resumed = fork_info[i]
            nxt = following.get(i)
            when = 'none' if nxt is None else 'during' if q[nxt]['t']<last else 'after'
            forks[when+('_resumed' if resumed else '_unseen')][band(seconds)] += 1
    return dict(windows=windows,moves=moves,overlap=overlap,forks=forks,size=size,
                **request_tables(q,main,following,pace))


def interaction_shapes(q, primary):
    """Reduce the local sequence and attribution graph to fixed aggregate fields."""
    from bisect import bisect_right
    from itertools import combinations

    threads = defaultdict(list)
    for i, row in enumerate(q):
        threads[row['sid']].append(i)
    # Split only at submissions. Check against the reader's credited seconds:
    # a steering tail belongs to the thread, not to the steering prompt.
    parts, ends, following = {}, {}, {}
    for sid, indices in threads.items():
        starts = [q[i]['t'] for i in indices]
        following.update(zip(indices, indices[1:]))
        steps = defaultdict(list)
        for a, b in primary[sid]:
            while a < b:
                pos = bisect_right(starts, a) - 1
                edge = min(b, starts[pos+1]) if pos+1 < len(indices) else b
                if pos >= 0:
                    steps[indices[pos]].append((a, edge))
                a = edge
        for i, pieces in steps.items():
            if q[i]['seconds'] and abs(sum(b-a for a,b in pieces)-q[i]['seconds']) < .001:
                parts[i] = pieces
                ends[i] = pieces[-1][1]

    def normal(i):
        return i in ends and q[i].get('finish') in ('stop','end_turn','task_complete')

    timeline = list(spans(parts))
    shared = Counter()
    for a, b, active in timeline:
        for pair in combinations(sorted(active), 2):
            shared[pair] += b-a

    def elapsed(pairs):
        return round(sum(b-a for a,b,active in timeline if len(active)>1 and
                         any(pair in pairs for pair in combinations(sorted(active), 2))), 3)

    overlap = {}
    # agent-default (not a user rule): 2026-12-14. Sensitivity checks only.
    for marker in (0, 60, 300, 600):
        selected = {pair for pair, seconds in shared.items() if seconds >= marker}
        clean = {pair for pair in selected if all(map(normal, pair))}
        overlap[str(marker)] = [len(selected), elapsed(selected), len(clean), elapsed(clean)]

    triples = dict(AAA=0, AAB=0, ABB=0, ABA=0, ABC=0)
    switches = dict(today=0, priorDay=0, firstSeen=0, live=0, liveReturn=0, untimed=0)
    background = dict(timed=0, nested=0, normalNested=0, rallies=0)
    forks = dict(linked=0, multiple=0, concurrent=0, nextDuring=0, nextAfter=0,
                 returnAfter=0, sameDayAfter=0, repeatSameDay=0, resumed=0)
    seen, delays, lengths, active_at, fork_info = {}, [], [], [], {}
    j = 0
    for i, row in enumerate(q):
        t, sid, day = row['t'], row['sid'], row['day']
        while j < len(timeline) and timeline[j][1] <= t:
            j += 1
        running = timeline[j][2] if j < len(timeline) and timeline[j][0] <= t else ()
        older = {u for u in running if q[u]['t'] < t and q[u]['sid'] != sid}
        active_at.append(older)
        if older and i in ends:
            background['timed'] += 1
            hosts = {u for u in older if ends[i] < ends[u]}
            background['nested'] += bool(hosts)
            background['normalNested'] += normal(i) and any(map(normal, hosts))
        if i and q[i-1]['day'] == day:
            prev = q[i-1]['sid']
            if prev != sid:
                switches['today' if seen.get(sid)==day else 'priorDay' if sid in seen else 'firstSeen'] += 1
                if i-1 in older:
                    switches['live'] += 1
                    nxt = following.get(i-1)
                    switches['liveReturn'] += nxt is not None and q[nxt]['day']==day
                switches['untimed'] += i-1 not in ends
            elif normal(i-1) and ends[i-1] <= t:
                delays.append(t-ends[i-1])
            if i >= 2 and q[i-2]['day'] == day:
                first = q[i-2]['sid']
                label = ('AAA' if prev==sid else 'AAB') if first==prev else (
                         'ABA' if sid==first else 'ABB' if sid==prev else 'ABC')
                triples[label] += 1
                if label=='AAA' and older & active_at[i-1] & active_at[i-2]:
                    background['rallies'] += 1
        seen[sid] = day

        workers = row.get('workerParts', ())
        forks['linked'] += bool(workers)
        forks['multiple'] += len(workers)>1
        if len(workers)<2:
            continue
        seconds = sum(b-a for a,b,active in spans(dict(enumerate(workers))) if len(active)>1)
        if not seconds:
            continue
        lengths.append(seconds)
        forks['concurrent'] += 1
        last = max(v[-1][1] for v in workers)
        resumed = any(a>=last for a,b in [*parts.get(i,()), *row.get('returns',())])
        forks['resumed'] += resumed
        fork_info[i] = seconds, last, resumed
        nxt = following.get(i)
        if nxt is not None:
            forks['nextDuring' if q[nxt]['t']<last else 'nextAfter'] += 1
        while nxt is not None and q[nxt]['t'] < last:
            nxt = following.get(nxt)
        if nxt is not None:
            forks['returnAfter'] += 1
            forks['sameDayAfter'] += q[nxt]['day']==day
            forks['repeatSameDay'] += nxt in following and q[following[nxt]]['day']==day
    tables = pattern_tables(q, ends, following, active_at, normal, timeline, shared, fork_info,
                            work_after_prompts(q, primary), parts)
    return dict(sourceChecks={}, tables=tables, attributed=len(ends), triples=triples, switches=switches,
                repeatThreads=sum(q[v[0]]['day']!=q[v[-1]]['day'] for v in threads.values()),
                delayN=len(delays), delayMedian=round(statistics.median(delays),3) if delays else None,
                background=background, overlap=overlap, forks=forks,
                forkMedian=round(statistics.median(lengths),3) if lengths else None)


def summarize(dataset, audit=None):
    prompts,parents,workers=dataset
    if not prompts:raise ValueError('No human prompts in this window. Check dates and selected inputs.')
    q=sorted(prompts,key=lambda x:x['t'])
    sessions=defaultdict(list);sources=defaultdict(list);models=defaultdict(list)
    daily=[Counter() for _ in range(DAYS)]
    primary=primary_streams(parents,q)
    active=list(spans(primary));j=0
    delegated_steps=list(spans(workers));cursor=0
    other_busy=0
    for r in q:
        if r['h'] not in SOURCES or not 0<=r['t']<DAY*DAYS:raise ValueError('Unexpected source or date.')
        sessions[r['sid']].append(r);sources[r['h']].append(r)
        while j<len(active) and active[j][1]<=r['t']:j+=1
        r['busy']=int(j<len(active) and active[j][0]<=r['t'] and bool(active[j][2]-{r['sid']}))
        if r.get('model'):
            key=r['model'] if public_model(r['model']) else 'other'
            models[key].append(r);daily[r['day']][key]+=1
        while cursor<len(delegated_steps) and delegated_steps[cursor][1]<=r['t']:
            cursor+=1
        running = (delegated_steps[cursor][2] if cursor<len(delegated_steps)
                   and delegated_steps[cursor][0]<=r['t'] else ())
        # An Amp worker can itself now be the conversation receiving this prompt.
        other_busy += bool(r['busy'] or any(parent!=r['sid'] and not (kind=='amp' and child==r['sid'])
                                            for parent,kind,child in running))
    def coverage(rows):
        return dict(prompts=len(rows),threads=len({r['sid'] for r in rows}),timed=sum(r['seconds']>0 for r in rows))
    def by_model(rows):
        runs=[r['seconds'] for r in rows if r['seconds']>0];points=distribution(runs)['points']
        return dict(n=len(rows),timed=len(runs),seconds=round(sum(runs),3),median=points[2],p90=points[4],
                    tools=sum(bool(r.get('tools')) for r in rows if r.get('toolsKnown',True)),
                    observed=sum(r.get('toolsKnown',True) for r in rows),busy=sum(r['busy'] for r in rows))
    streams={**parents,**workers}
    main=activity(primary);plus=activity(streams)
    amp_main={r['sid'] for r in sources.get('amp',[])}
    amp_keys=amp_main | {k for k in workers if k[1]=='amp'}
    other=activity({k:v for k,v in streams.items() if k not in amp_keys}) if amp_keys else None
    amp=dict(timed=sum(bool(streams[k]) for k in amp_keys),
             without=100*sum(other['split'][2])/other['total'] if other else None)
    if audit is not None:
        amp.update(amp_evidence(audit))
    inclusive=with_jobs(parents,workers,(audit or {}).get('automatic',{}),q)
    for name in ('primary','plus'):
        if inclusive[name]:
            inclusive[name]={k:inclusive[name][k] for k in ('total','daily','split','bins','busiest','distinct','peak')}
    groups=list(sessions.values())
    def delegated(group):return any((r.get('tools') or {}).get('delegate',0) for r in group)
    visible=[g for g in groups if delegated(g) or all(r.get('toolsKnown',True) for r in g)]
    pairs=[(a,b) for a,b in zip(q,q[1:]) if a['day']==b['day']]
    word_counts=lambda rows:[r['w'] for r in rows if r.get('w') is not None]
    links=[r for r in q if r.get('linkKnown',True)]
    count=dict(activeDays=len({r['day'] for r in q}),threadDays=len({(r['sid'],r['day']) for r in q}),
               switches=sum(a['sid']!=b['sid'] for a,b in pairs),pairs=len(pairs),
               returns=sum(r['day']>g[0]['day'] for g in groups for r in g),
               single=sum(len(g)==1 for g in groups),topThree=sum(sorted(map(len,groups))[-3:]),
               delegated=sum(delegated(g) for g in visible),observableThreads=len(visible),
               busy=sum(r['busy'] for r in q),otherBusy=other_busy,links=sum(bool(r.get('link')) for r in links),observableLinks=len(links))
    distributions=dict(duration=distribution([r['seconds'] for r in q if r['seconds']>0]),
                       opening=distribution(word_counts([g[0] for g in groups])),
                       follow=distribution(word_counts([r for g in groups for r in g[1:]])),
                       depth=distribution([len(g) for g in groups]))
    distributions.update(linked_distributions(q,parents,workers))
    children={h:[sum(bool(v) for k,v in workers.items() if k[1]==h),
                 sum(k[1]==h for k in workers)] for h in ('pi','claude','amp')}
    import datetime as dt
    from . import reader
    start = reader._INPUT_ZERO.date()
    return dict(schema='work-patterns/2',start=start.isoformat(),endExclusive=(start+dt.timedelta(days=DAYS)).isoformat(),
                sources={k:coverage(v) for k,v in sources.items()},counts=count,distributions=distributions,
                shapes=interaction_shapes(q,primary),
                timing=dict(primary=main,plus=plus,amp=amp,workers=children,inclusive=inclusive),
                models=dict(versions={k:by_model(v) for k,v in models.items()},daily=daily,
                            empty=sum(bool(r.get('firstModel')) and not r.get('model') for r in q),
                            missing=sum(not r.get('firstModel') and not r.get('model') for r in q)))


def keep_local(path, dataset):
    """Save text-free analysis inputs on the contributor's machine only."""
    import gzip
    prompts, parents, _ = dataset
    primary = primary_streams(parents,prompts)
    ids = {}
    rows = []
    for q in sorted(prompts,key=lambda r:r['t']):
        row = {k:q[k] for k in ('t','day','h','w','seconds','taskSeconds','requestParts',
                               'workerParts','returns','threadParts') if k in q}
        row['sid'] = ids.setdefault(q['sid'],len(ids))
        row['finish'] = q.get('finish') if q.get('finish') in (
            'stop','end_turn','task_complete','turn_complete','error','aborted','turn_aborted',
            'tool_use','toolUse') else None
        row['model'] = q.get('model') if public_model(q.get('model')) else None
        rows.append(row)
    payload = dict(schema='private-replay/1', prompts=rows, primary=[primary[sid] for sid in ids])
    with path.open('xb') as f:
        with gzip.GzipFile(filename='',fileobj=f,mode='wb',mtime=0) as stream:
            stream.write(json.dumps(payload,allow_nan=False,separators=(',',':')).encode())


def replay_shapes(path):
    """Rebuild the pooled tables without rediscovering sources or opening logs."""
    import gzip
    with gzip.open(path,'rt',encoding='utf-8') as f:
        saved = json.load(f)
    if saved.get('schema')!='private-replay/1':
        raise ValueError('Expected the private replay file.')
    return interaction_shapes(saved['prompts'],dict(enumerate(saved['primary'])))


def main_cli():
    parser=argparse.ArgumentParser(description='Read selected work sessions locally. Write only usage statistics, without message text or session identifiers.')
    parser.add_argument('inputs',type=Path,help='Private JSON mapping source names to lists of local paths')
    parser.add_argument('output',nargs='?',type=Path,help='New file for the aggregate report, not the input list')
    parser.add_argument('--review', type=Path,help='Write private Amp ID groups for local review instead of a shareable summary.')
    parser.add_argument('--keep-local',type=Path,help='New private .json.gz replay file. Keep off the shared page.')
    args=parser.parse_args()
    if args.keep_local and (args.review or args.keep_local==args.output):
        parser.error('Use a separate private replay path with the summary only.')
    os.umask(0o077)
    if bool(args.output)==bool(args.review):
        parser.error('Choose a summary output OR --review PRIVATE_FILE')
    spec=json.loads(args.inputs.read_text(encoding='utf-8'))
    audit={}
    checks = spec.pop('sourceChecks', {})
    if (not isinstance(checks,dict) or checks.keys()-SOURCES or
            any(v not in ('checked','partial','unavailable') for v in checks.values())):
        parser.error('Use known sources and checked, partial or unavailable for sourceChecks.')
    dataset=read_inputs(spec,audit)
    audit['inventoryProvided']='ampExpected' in spec
    print('Amp inventory:',{k:len(v) for k,v in audit['review'].items()})
    if 'amp' in spec:
        if audit['listed'] is None:
            print('No approved list. Export coverage is unknown.')
        else:
            print('Approved list:',audit['listed'],'not found:',len(audit['review']['missing']))
        if audit['usage'] is None:
            print('Discovery unverified. No independent usage record.')
        else:
            print('Independent usage:',audit['usage'][0],'not in exports:',audit['usage'][1],
                  '(can include deliberate exclusions). Unbilled activity is not checked.')
    if args.review:
        with args.review.open('x',encoding='utf-8') as f:
            json.dump(audit['review'],f)
        print('Private review only. No summary written. Check unknowns before marking any direct threads.')
        return
    result=summarize(dataset,audit)
    if args.keep_local:
        keep_local(args.keep_local,dataset)
        if replay_shapes(args.keep_local)!=result['shapes']:
            raise ValueError('Private replay did not reproduce the work patterns.')
        print('Private replay verified. Keep it on this machine.')
    result['shapes']['sourceChecks'] = checks
    if audit['review']['missing'] or audit['review']['unresolved'] or audit['review']['invalid']:
        print('Partial coverage. Check missing, unresolved and invalid exports with --review before sharing.')
    safe=json.dumps(result,allow_nan=False,separators=(',',':'),sort_keys=True)
    # The artifact store limits a document including the revision wrapper to 256 KiB.
    if len(('{"revision":9007199254740991,"summary":'+safe+'}').encode())>256*1024:
        parser.error('Summary exceeds the shared document limit. Keep the private replay and report the gap.')
    with args.output.open('x',encoding='utf-8') as f:f.write(safe+'\n')
    sample=result['shapes']['tables']['journeys']['samples']['all']
    print('Request pacing and returns included. Three prompts in a row:',sample['groups'],
          'fully timed:',sample['timed'],'in',sample['timedThreads'],'threads.')
    print(json.dumps(result['sources'],indent=2,sort_keys=True))
    print('Amp threads with recorded runs:',result['timing']['amp']['timed'])
    print('Only the output JSON goes into Update my data. No data was sent.')


if __name__=='__main__':main_cli()
