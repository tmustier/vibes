"""The shared clock: count each instant once across overlapping agents."""
from collections import Counter, defaultdict

from .reader import _union

DAY = 86400
DAYS = 22


def spans(intervals):
    events=defaultdict(Counter)
    for sid,periods in intervals.items():
        last=-1
        for a,b in periods:
            assert a>=last,(a,b,sid,last)
            last=b;events[a][sid]+=1;events[b][sid]-=1
    running=set();last=0
    for t,delta in sorted(events.items()):
        if running and last<t:
            yield last,t,frozenset(running)
        for sid,sign in delta.items():
            if sign<0:running.remove(sid)
            if sign>0:running.add(sid)
        last=t
    assert not running

def clock(intervals):
    daily=[[0.]*6 for _ in range(DAYS)];dist=Counter()
    across=within=both=0.0
    split={n:[0.,0.,0.] for n in (2,3,5)}
    distinct=Counter();busiest=Counter()
    for a,b,s in spans(intervals):
        n=len(s);dist[n]+=b-a
        roots=Counter(sid[0] if isinstance(sid,tuple) else sid for sid in s)
        distinct[len(roots)]+=b-a; busiest[max(roots.values())]+=b-a
        multi=len(roots)>1; fan=n>len(roots)
        if multi:across+=b-a
        if fan:within+=b-a
        if multi and fan:both+=b-a
        for threshold,totals in split.items():
            if n>=threshold:totals[0 if not multi else 1 if fan else 2]+=b-a
        measures=(True,n>=2,n>=3,n>=5,fan,multi)
        while a<b:
            t=min((int(a//DAY)+1)*DAY,b)
            day=daily[int(a//DAY)]
            for j,count in enumerate(measures):
                if count:day[j]+=t-a
            a=t
    total=sum(dist.values());work=sum(k*v for k,v in dist.items())
    for j,target in enumerate((total,sum(split[2]),sum(split[3]),sum(split[5]),within,across)):
        assert abs(sum(row[j] for row in daily)-target)<.01
    assert abs(work-sum(b-a for sid,a0 in intervals.items() for a,b in a0))<.1
    assert abs(within+across-both-(total-dist[1]))<.01
    for threshold,totals in split.items():assert abs(sum(totals)-sum(v for k,v in dist.items() if k>=threshold))<.01
    def bins(counts):
        assert abs(total-sum(counts.values()))<.01
        return [counts[n] for n in range(1,5)]+[sum(v for k,v in counts.items() if k>=5)]
    assert abs(total-distinct[1]-across)<.01 and abs(total-busiest[1]-within)<.01
    return dict(total=total,split=split,overlap=total-dist[1],three=total-dist[1]-dist[2],
                bins=bins(dist),distinct=bins(distinct),busiest=bins(busiest),
                across=across,within=within,both=both,mean=work/total,peak=max(dist),daily=daily)

def primary_streams(parents,prompts):
    # In the all-agent clock the worker already contains these intervals.
    direct=defaultdict(list)
    for q in prompts:
        if 'directParts' in q:
            direct[q['sid']].extend(q['directParts'])
    return {**parents,**{sid:_union(v) for sid,v in direct.items()}}


def with_jobs(parents,workers,extra,prompts=()):
    """Union two kinds of turns for the same agent before counting agents."""
    def merged(streams):
        return {key:_union([*streams.get(key,()),*extra.get(key,())])
                for key in streams.keys() | extra.keys()}
    all_streams=merged({**parents,**workers})
    main=primary_streams({k:v for k,v in all_streams.items() if not isinstance(k,tuple) or k[1]=='amp-root'},prompts)
    return dict(plus=clock(all_streams) if any(all_streams.values()) else None,
                primary=clock(main) if any(main.values()) else None,
                includesWakeups=True, timed=sum(bool(v) for v in extra.values()),
                ampTimed=sum(bool(v) and isinstance(k,tuple) and k[1] in ('amp','amp-root') for k,v in extra.items()))

