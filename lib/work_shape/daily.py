"""Turn one reading (prompts, main streams, worker streams) into per-UTC-day aggregates.

Every number here is a count, a sum of seconds or a fixed-bin histogram, so any date range
is the sum of its days. Intervals are split at UTC midnight. Two kinds of measure need care:

* Looking back. "A thread used on an earlier day in the range" depends on where the range
  starts. Those counts are keyed by the number of days since the thread was last active
  ("-" when it never was), and the report resolves them for the range it is asked about.
* Looking forward. The next prompt in a thread and returns after a fork look only within
  the same UTC day, so a day's record is final once that day's logs stop changing.

The timing rules are the study's own (reader.py, clock.py, report.py), unchanged.
Nothing leaves this module except counts, seconds and histograms per day.
"""
from bisect import bisect_right
from collections import Counter, defaultdict
import math
import re

from .clock import spans, primary_streams
from .reader import _union
from .report import SECONDS, WORDS

DAY = 86400
SCHEMA = "work-shape/1"
# agent-default (not a user rule): 2026-12-15. 20 log-spaced bins per decade (about 12%
# wide) from 1 second to 10^6 seconds, plus [0, 1). Medians and percentiles over any range
# come from these bins, so they are accurate to within one bin.
LOG_SECONDS = [0] + [round(10 ** (k / 20), 4) for k in range(0, 121)]
# agent-default (not a user rule): 2026-12-15. Word counts: every integer to 8, then four
# bins per doubling up to 65536.
LOG_WORDS = sorted({*range(9), *(round(2 ** (k / 4)) for k in range(12, 65))})
MARKERS = (0, 60, 300, 600)
DONE = ("stop", "end_turn", "task_complete")
VIEWS = ("default", "main", "automation", "automationMain", "withoutAmp", "mainWithoutAmp",
         "automationWithoutAmp", "automationMainWithoutAmp")
PER_SOURCE_VIEWS = ("default", "automation")
# agent-default (not a user rule): 2026-12-15. Readable model labels, bounded like usage telemetry.
MODEL = re.compile(r"[A-Za-z][A-Za-z0-9_.:-]{0,127}")


def gap(value):
    return "-" if value is None else str(value)


def model_label(value):
    if not isinstance(value, str) or not value:
        return None
    value = value.rsplit("/", 1)[-1]
    return value if MODEL.fullmatch(value) and ".." not in value else "other"


def put(histogram, edges, value):
    key = str(bisect_right(edges, value) - 1)
    histogram[key] = histogram.get(key, 0) + 1


def band(value):
    return bisect_right(SECONDS, value) - 1


def split_days(a, b):
    """Yield (day, seconds) pieces of [a, b) cut at UTC midnight."""
    while a < b:
        day = int(a // DAY)
        edge = min((day + 1) * DAY, b)
        yield day, edge - a
        a = edge


def day_clocks(intervals):
    """The study's clock, kept per UTC day. Only sums and a maximum, so days add up."""
    days = {}
    for a, b, active in spans(intervals):
        n = len(active)
        roots = Counter(sid[0] if isinstance(sid, tuple) else sid for sid in active)
        multi, fan = len(roots) > 1, n > len(roots)
        for day, seconds in split_days(a, b):
            c = days.get(day)
            if c is None:
                c = days[day] = dict(total=0., work=0., agents=[0.] * 5, threads=[0.] * 5, busiest=[0.] * 5,
                                     within=0., across=0., both=0., peak=0,
                                     split={str(n): [0., 0., 0.] for n in (2, 3, 5)})
            for threshold, totals in c["split"].items():
                if n >= int(threshold):
                    totals[0 if not multi else 1 if fan else 2] += seconds
            c["total"] += seconds
            c["work"] += n * seconds
            c["agents"][min(n, 5) - 1] += seconds
            c["threads"][min(len(roots), 5) - 1] += seconds
            c["busiest"][min(max(roots.values()), 5) - 1] += seconds
            c["within"] += fan * seconds
            c["across"] += multi * seconds
            c["both"] += (multi and fan) * seconds
            c["peak"] = max(c["peak"], n)
    return days


def stream_source(key, families):
    if isinstance(key, tuple):
        return "amp" if key[1] in ("amp", "amp-root") else key[1]
    return families.get(key, "other")


class Days:
    """Mutable per-day records, keyed by the reader's day index."""

    def __init__(self):
        self.records = {}

    def __call__(self, day):
        record = self.records.get(day)
        if record is None:
            record = self.records[day] = dict(sources={}, clocks={v: {} for v in VIEWS}, models={},
                                              modelEmpty=0, modelMissing=0, shapes=empty_shapes(),
                                              workers={}, ampTimed=0, automationTimed=0, automationAmpTimed=0)
        return record


def prompt_block():
    return dict(prompts=0, timed=0, seconds=0., requestTimed=0, requestSeconds=0., duration={}, request={},
                linked=0, links=0, linksKnown=0, tools=0, toolsKnown=0, busy=0, otherBusy=0,
                threadDays={}, returns={}, words={})


def empty_shapes():
    return dict(attributed=0, triples=dict(AAA=0, AAB=0, ABB=0, ABA=0, ABC=0),
                switches=dict(today=0, earlier={}, live=0, liveReturn=0, untimed=0),
                background=dict(timed=0, nested=0, normalNested=0, rallies=0),
                forks=dict(linked=0, multiple=0, concurrent=0, nextDuring=0, nextAfter=0,
                           returnAfter=0, sameDayAfter=0, repeatSameDay=0, resumed=0),
                delays={}, forkSeconds={},
                overlap={str(m): [0, 0., 0, 0.] for m in MARKERS},
                overlapBands=[[0, 0., 0, 0.] for _ in SECONDS],
                windows={}, moves={}, movesEarlier={}, size={}, forkBands={}, followUps=dict(n=0, gap={}, delay={}))


def thread_gaps(q, thread_of, history, zero):
    """For each prompt: days since its thread's previous active day, and since its previous prompt.

    history maps thread keys to active day ordinals known from outside this reading.
    Returns (gd, gp, thread_days) where thread_days maps (thread, day ordinal) -> (g, g2).
    """
    active = defaultdict(set)
    for row in q:
        active[thread_of[row["sid"]]].add(zero + row["day"])
    thread_days = {}
    for key, days in active.items():
        ordered = sorted(days | set(history.get(key, ())))
        for i, d in enumerate(ordered):
            if d in days:
                g = d - ordered[i - 1] if i else None
                g2 = ordered[i - 1] - ordered[i - 2] if i >= 2 else None
                thread_days[key, d] = (g, g2)
    gd, gp, last = [], [], {}
    for row in q:
        key, d = thread_of[row["sid"]], zero + row["day"]
        g = thread_days[key, d][0]
        gd.append(g)
        gp.append(0 if last.get(key) == d else g)
        last[key] = d
    return gd, gp, thread_days


def compile_days(dataset, audit, thread_of, families, history, zero):
    """Return ({day index: record}, {(thread, day ordinal)}) for one reading.

    thread_of maps each prompt sid to a stable local thread key. families maps main stream
    sids to their source. zero is the window's first day as a date ordinal.
    """
    prompts, parents, workers = dataset
    q = sorted(prompts, key=lambda x: x["t"])
    days = Days()
    gd, gp, thread_days = thread_gaps(q, thread_of, history, zero)
    primary = primary_streams(parents, q)
    streams = {**parents, **workers}
    for sid in parents:
        families.setdefault(sid, "other")
    for row in q:
        families.setdefault(row["sid"], row["h"])

    _prompts(q, primary, workers, gd, gp, thread_days, thread_of, zero, days)
    _clocks(q, parents, workers, streams, primary, audit.get("automatic", {}), families, days)
    _shapes(q, primary, gd, gp, days)
    return days.records, set(thread_days)


def _prompts(q, primary, workers, gd, gp, thread_days, thread_of, zero, days):
    active = list(spans(primary))
    delegated = list(spans(workers))
    j = cursor = 0
    for i, r in enumerate(q):
        while j < len(active) and active[j][1] <= r["t"]:
            j += 1
        busy = int(j < len(active) and active[j][0] <= r["t"] and bool(active[j][2] - {r["sid"]}))
        while cursor < len(delegated) and delegated[cursor][1] <= r["t"]:
            cursor += 1
        running = delegated[cursor][2] if cursor < len(delegated) and delegated[cursor][0] <= r["t"] else ()
        other = bool(busy or any(parent != r["sid"] and not (kind == "amp" and child == r["sid"])
                                 for parent, kind, child in running))
        record = days(r["day"])
        d = zero + r["day"]
        key = thread_of[r["sid"]]
        first_today = gp[i] != 0
        for name in (r["h"], "all"):
            p = record["sources"].setdefault(name, prompt_block())
            p["prompts"] += 1
            if r["seconds"] > 0:
                p["timed"] += 1
                p["seconds"] += r["seconds"]
                put(p["duration"], LOG_SECONDS, r["seconds"])
            task = r.get("taskSeconds", r["seconds"])
            if task > 0:
                p["requestTimed"] += 1
                p["requestSeconds"] += task
                put(p["request"], LOG_SECONDS, task)
            p["linked"] += r.get("uniqueWorkers", 0)
            if r.get("linkKnown", True):
                p["linksKnown"] += 1
                p["links"] += bool(r.get("link"))
            if r.get("toolsKnown", True):
                p["toolsKnown"] += 1
                p["tools"] += bool(r.get("tools"))
            p["busy"] += busy
            p["otherBusy"] += other
            if gd[i] is not None:
                p["returns"][gap(gd[i])] = p["returns"].get(gap(gd[i]), 0) + 1
            if first_today:
                g, g2 = thread_days[key, d]
                cell = gap(g) + ":" + gap(g2)
                p["threadDays"][cell] = p["threadDays"].get(cell, 0) + 1
            if r.get("w") is not None:
                put(p["words"].setdefault(gap(gp[i]), {}), LOG_WORDS, r["w"])
        if r.get("model"):
            label = model_label(r["model"])
            m = record["models"].setdefault(r["h"], {}).setdefault(label, dict(n=0, timed=0, seconds=0., duration={}, tools=0,
                                                         observed=0, busy=0))
            m["n"] += 1
            if r["seconds"] > 0:
                m["timed"] += 1
                m["seconds"] += r["seconds"]
                put(m["duration"], LOG_SECONDS, r["seconds"])
            if r.get("toolsKnown", True):
                m["observed"] += 1
                m["tools"] += bool(r.get("tools"))
            m["busy"] += busy
        elif r.get("firstModel"):
            record["modelEmpty"] += 1
        else:
            record["modelMissing"] += 1


def _clocks(q, parents, workers, streams, primary, extra, families, days):
    def merged(base):
        return {key: _union([*base.get(key, ()), *extra.get(key, ())]) for key in base.keys() | extra.keys()}

    automation = merged(streams)
    automation_main = primary_streams({k: v for k, v in automation.items()
                                       if not isinstance(k, tuple) or k[1] == "amp-root"}, q)
    views = dict(default=streams, main=primary, automation=automation, automationMain=automation_main)
    for name in list(views):
        base = "withoutAmp" if name == "default" else name + "WithoutAmp"
        views[base] = {k: v for k, v in views[name].items() if stream_source(k, families) != "amp"}
    for view, intervals in views.items():
        groups = {"all": intervals}
        if view in PER_SOURCE_VIEWS:
            for key, parts in intervals.items():
                groups.setdefault(stream_source(key, families), {})[key] = parts
        for name, subset in groups.items():
            for day, c in day_clocks(subset).items():
                days(day)["clocks"][view][name] = c
    # Timed streams belong to the day their first interval starts.
    for key, parts in workers.items():
        if parts:
            record = days(int(parts[0][0] // DAY))
            record["workers"][key[1]] = record["workers"].get(key[1], 0) + 1
    for key, parts in streams.items():
        if parts and stream_source(key, families) == "amp":
            days(int(parts[0][0] // DAY))["ampTimed"] += 1
    for key, parts in extra.items():
        if parts:
            record = days(int(parts[0][0] // DAY))
            record["automationTimed"] += 1
            record["automationAmpTimed"] += isinstance(key, tuple) and key[1] in ("amp", "amp-root")


def _shapes(q, primary, gd, gp, days):
    """interaction_shapes and pattern_tables from report.py, bucketed by the prompt's UTC day."""
    threads = defaultdict(list)
    for i, row in enumerate(q):
        threads[row["sid"]].append(i)
    parts, ends, following = {}, {}, {}
    for sid, indices in threads.items():
        starts = [q[i]["t"] for i in indices]
        # Forward looks stay within the prompt's UTC day (see the module docstring).
        following.update((a, b) for a, b in zip(indices, indices[1:]) if q[a]["day"] == q[b]["day"])
        steps = defaultdict(list)
        for a, b in primary.get(sid, ()):
            while a < b:
                pos = bisect_right(starts, a) - 1
                edge = min(b, starts[pos + 1]) if pos + 1 < len(indices) else b
                if pos >= 0:
                    steps[indices[pos]].append((a, edge))
                a = edge
        for i, pieces in steps.items():
            if q[i]["seconds"] and abs(sum(b - a for a, b in pieces) - q[i]["seconds"]) < .001:
                parts[i] = pieces
                ends[i] = pieces[-1][1]

    def normal(i):
        return i in ends and q[i].get("finish") in DONE

    timeline = list(spans(parts))
    # Shared time per pair of requests, added per run of time together rather than per segment
    # as the study does: the same total, without visiting every active pair in every segment.
    shared, first, since, current, last = Counter(), {}, {}, set(), None

    def close(x, t):
        for v in current:
            pair = (x, v) if x < v else (v, x)
            shared[pair] += t - since.pop(pair)

    for a, b, active in timeline:
        for x in current - active:
            current.discard(x)
            close(x, last)  # it left when the previous segment ended
        for x in active - current:
            for v in current:
                pair = (x, v) if x < v else (v, x)
                since[pair] = a
                first.setdefault(pair, a)
            current.add(x)
        last = b
    for x in list(current):
        current.discard(x)
        close(x, last)
    clean = {pair for pair in shared if all(map(normal, pair))}
    for pair, length in shared.items():
        s = days(int(first[pair] // DAY))["shapes"]
        for marker in MARKERS:
            if length >= marker:
                s["overlap"][str(marker)][0] += 1
                s["overlap"][str(marker)][2] += pair in clean
        row = s["overlapBands"][band(length)]
        row[0] += 1
        row[2] += pair in clean
    # The study takes the largest shared time over all active pairs in every segment. Tracking
    # the active set as it changes gives the same band without rescanning every pair.
    every, tidy_only = PairMax(shared), PairMax(shared, clean)
    for a, b, active in timeline:
        if len(active) < 2:
            continue
        every.move(active)
        tidy_only.move(active)
        # Markers are band edges, so comparing bands is the same as comparing seconds.
        longest, tidy = every.max(), tidy_only.max()
        for day, seconds in split_days(a, b):
            s = days(day)["shapes"]
            for marker in MARKERS:
                if SECONDS[longest] >= marker:
                    s["overlap"][str(marker)][1] += seconds
                if tidy is not None and SECONDS[tidy] >= marker:
                    s["overlap"][str(marker)][3] += seconds
            s["overlapBands"][longest][1] += seconds
            if tidy is not None:
                s["overlapBands"][tidy][3] += seconds

    seen, active_at = {}, []
    j = 0
    for i, row in enumerate(q):
        t, sid, day = row["t"], row["sid"], row["day"]
        s = days(day)["shapes"]
        while j < len(timeline) and timeline[j][1] <= t:
            j += 1
        running = timeline[j][2] if j < len(timeline) and timeline[j][0] <= t else ()
        older = {u for u in running if q[u]["t"] < t and q[u]["sid"] != sid}
        active_at.append(older)
        s["attributed"] += i in ends
        if older and i in ends:
            s["background"]["timed"] += 1
            hosts = {u for u in older if ends[i] < ends[u]}
            s["background"]["nested"] += bool(hosts)
            s["background"]["normalNested"] += normal(i) and any(map(normal, hosts))
        today = seen.get(sid) == day
        if i and q[i - 1]["day"] == day:
            prev = q[i - 1]["sid"]
            if prev != sid:
                sw = s["switches"]
                if today:
                    sw["today"] += 1
                else:
                    sw["earlier"][gap(gd[i])] = sw["earlier"].get(gap(gd[i]), 0) + 1
                if i - 1 in older:
                    sw["live"] += 1
                    sw["liveReturn"] += following.get(i - 1) is not None
                sw["untimed"] += i - 1 not in ends
            elif normal(i - 1) and ends[i - 1] <= t:
                put(s["delays"], LOG_SECONDS, t - ends[i - 1])
            if i >= 2 and q[i - 2]["day"] == day:
                head = q[i - 2]["sid"]
                label = ("AAA" if prev == sid else "AAB") if head == prev else (
                    "ABA" if sid == head else "ABB" if sid == prev else "ABC")
                s["triples"][label] += 1
                if label == "AAA" and older & active_at[i - 1] & active_at[i - 2]:
                    s["background"]["rallies"] += 1
            # Moves: where the next prompt went, and what the previous request was doing.
            before = q[i - 1]
            state = ("live" if i - 1 in older else "untimed" if i - 1 not in ends else
                     "done" if normal(i - 1) and ends[i - 1] <= t else "other")
            if sid == before["sid"] or today:
                cell = s["moves"].setdefault(("same" if sid == before["sid"] else "today") + "_" + state, move_cell())
            else:
                cell = s["movesEarlier"].setdefault(gap(gd[i]), {}).setdefault(state, move_cell())
            nxt = q[i + 1] if i + 1 < len(q) and q[i + 1]["day"] == day else None
            cell["next"][3 if nxt is None else 0 if nxt["sid"] == sid else 1 if nxt["sid"] == before["sid"] else 2] += 1
            back = following.get(i - 1)
            cell["away"][6 if back is None else min(5, back - i)] += 1
            cell["gap"][band(t - before["t"])] += 1
            if state == "done":
                cell["delay"][band(t - ends[i - 1])] += 1
        # Groups of 3 to 5 prompts on one day, lettered by thread.
        for width in (3, 4, 5):
            start = i + 1 - width
            if start < 0 or q[start]["day"] != day:
                break
            letters = {}
            key = "".join(letters.setdefault(r["sid"], chr(65 + len(letters))) for r in q[start:i + 1])
            complete = all(normal(k) and ends[k] <= q[k + 1]["t"] for k in range(start, i))
            values = s["windows"].setdefault(key, [0, 0, 0])
            values[0] += 1
            values[1] += complete
            values[2] += bool(set.intersection(*active_at[start:i + 1]))
        prior = following_back(threads, sid, i, q)
        if prior is not None and q[prior]["day"] == day:
            f = s["followUps"]
            f["n"] += 1
            put(f["gap"], LOG_SECONDS, t - q[prior]["t"])
            if normal(prior) and ends[prior] <= t:
                put(f["delay"], LOG_SECONDS, t - ends[prior])
        if row.get("w") is not None:
            seconds = row.get("taskSeconds", row["seconds"])
            table = s["size"].setdefault(gap(gp[i]), {})
            cell = f"{bisect_right(WORDS, row['w']) - 1},{band(seconds) if seconds > 0 else len(SECONDS)}"
            table[cell] = table.get(cell, 0) + 1
        seen[sid] = day

        linked = row.get("workerParts", ())
        f = s["forks"]
        f["linked"] += bool(linked)
        f["multiple"] += len(linked) > 1
        if len(linked) < 2:
            continue
        seconds = sum(b - a for a, b, active in spans(dict(enumerate(linked))) if len(active) > 1)
        if not seconds:
            continue
        put(s["forkSeconds"], LOG_SECONDS, seconds)
        f["concurrent"] += 1
        last = max(v[-1][1] for v in linked)
        resumed = any(a >= last for a, b in [*parts.get(i, ()), *row.get("returns", ())])
        f["resumed"] += resumed
        nxt = following.get(i)
        when = "none" if nxt is None else "during" if q[nxt]["t"] < last else "after"
        cell = when + ("_resumed" if resumed else "_unseen") + "," + str(band(seconds))
        s["forkBands"][cell] = s["forkBands"].get(cell, 0) + 1
        if nxt is not None:
            f["nextDuring" if q[nxt]["t"] < last else "nextAfter"] += 1
        while nxt is not None and q[nxt]["t"] < last:
            nxt = following.get(nxt)
        if nxt is not None:
            f["returnAfter"] += 1
            f["sameDayAfter"] += 1
            f["repeatSameDay"] += nxt in following


class PairMax:
    """The study band of the largest shared time among pairs of a changing active set
    (optionally only allowed pairs). Counts active pairs per band, so a change costs one
    step per pair and the maximum is the highest band with a pair in it."""

    def __init__(self, shared, allowed=None):
        self.shared, self.allowed = shared, allowed
        self.active, self.counts, self.bands = set(), [0] * len(SECONDS), {}

    def pair_bands(self, x):
        for v in self.active:
            pair = (x, v) if x < v else (v, x)
            if self.allowed is None or pair in self.allowed:
                found = self.bands.get(pair)
                if found is None:
                    found = self.bands[pair] = band(self.shared[pair])
                yield found

    def move(self, active):
        for x in self.active - active:
            self.active.discard(x)
            for i in self.pair_bands(x):
                self.counts[i] -= 1
        for x in active - self.active:
            for i in self.pair_bands(x):
                self.counts[i] += 1
            self.active.add(x)

    def max(self):
        return next((i for i in range(len(SECONDS) - 1, -1, -1) if self.counts[i]), None)


def following_back(threads, sid, i, q):
    """The previous prompt in the same thread within this reading."""
    indices = threads[sid]
    pos = bisect_right(indices, i) - 1
    return indices[pos - 1] if pos > 0 else None


def move_cell():
    return dict(next=[0] * 4, away=[0] * 7, gap=[0] * len(SECONDS), delay=[0] * len(SECONDS))


def finish(record):
    """Round floats and drop empty parts so uploads stay small and stable."""
    def tidy(value):
        if isinstance(value, float):
            return round(value, 3)
        if isinstance(value, dict):
            return {k: tidy(v) for k, v in value.items()}
        if isinstance(value, list):
            return [tidy(v) for v in value]
        return value
    record = tidy(record)
    record["clocks"] = {k: v for k, v in record["clocks"].items() if v}
    s = record["shapes"]
    if not any(row[0] for row in s["overlapBands"]) and not any(row[1] for row in s["overlapBands"]):
        s["overlapBands"] = []
    return record


def check_finite(value):
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("Non-finite aggregate")
    if isinstance(value, dict):
        for v in value.values():
            check_finite(v)
    elif isinstance(value, list):
        for v in value:
            check_finite(v)


def local_keys(dataset, audit):
    """Stable local thread keys and stream families from the reader's session table.

    The keys are one-way digests. They stay in local state to resolve later readings and are
    never uploaded.
    """
    import hashlib
    prompts, parents, _ = dataset
    keys, families = {}, {}
    for (family, session), sid in (audit or {}).get("sessions", {}).items():
        keys[sid] = hashlib.sha256(f"{family}\0{session}".encode()).hexdigest()[:32]
        families[sid] = family
    for q in prompts:
        keys.setdefault(q["sid"], hashlib.sha256(repr(q["sid"]).encode()).hexdigest()[:32])
    return keys, families


def records(dataset, audit=None, history=None, zero=None):
    """{"YYYY-MM-DD": record} for every day this reading touches, plus observed thread days."""
    import datetime as dt
    from . import reader
    start = zero or reader._INPUT_ZERO.date()
    keys, families = local_keys(dataset, audit)
    raw, observed = compile_days(dataset, audit or {}, keys, families, history or {}, start.toordinal())
    out = {}
    for day, record in raw.items():
        check_finite(record)
        out[(start + dt.timedelta(days=day)).isoformat()] = finish(record)
    return out, observed
