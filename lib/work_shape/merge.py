"""Merge daily work-shape records into one summary for an inclusive UTC date range.

The result follows report.summarize()'s shape so the page can read it the same way. Fields
that cannot be rebuilt from daily records are None (see docs/usage-telemetry.md). Medians and
percentiles come from fixed log bins, so they are accurate to within one bin.
"""
import datetime as dt
import math

from .daily import LOG_SECONDS, LOG_WORDS, MARKERS, SCHEMA, VIEWS
from .report import SECONDS, WORDS

POINTS = (10, 25, 50, 75, 90, 99)


def add(target, source):
    """Add nested counters: numbers add, lists add element-wise, dicts merge by key, peaks max."""
    for key, value in source.items():
        if key == "peak":
            target[key] = max(target.get(key, 0), value)
        elif isinstance(value, dict):
            add(target.setdefault(key, {}), value)
        elif isinstance(value, list):
            nested = bool(value) and isinstance(value[0], list)
            mine = target.setdefault(key, [[0] * len(row) for row in value] if nested else [0] * len(value))
            if nested:
                for row, other in zip(mine, value):
                    for i, v in enumerate(other):
                        row[i] += v
            else:
                for i, v in enumerate(value):
                    mine[i] += v
        else:
            target[key] = target.get(key, 0) + value
    return target


def add_histogram(target, source):
    for key, n in source.items():
        target[key] = target.get(key, 0) + n


def binned(histogram, edges):
    """study distribution() from a fixed-bin histogram: n and six inclusive percentiles."""
    rows = sorted((int(k), n) for k, n in histogram.items() if n)
    n = sum(count for _, count in rows)
    if not n:
        return {"n": 0, "points": [None] * 6, "binned": True}

    def value(index):
        low = edges[index]
        high = edges[index + 1] if index + 1 < len(edges) else low * (edges[-1] / edges[-2])
        return round(math.sqrt(low * high), 3) if low > 0 else round(high / 2, 3)

    def at(rank):
        for index, count in rows:
            if rank < count:
                return value(index)
            rank -= count
        return value(rows[-1][0])

    points = []
    for p in POINTS:
        rank = p / 100 * (n - 1)
        points.append(round((at(math.floor(rank)) + at(math.ceil(rank))) / 2, 3))
    return {"n": n, "points": points, "binned": True}


def median(histogram, edges):
    return binned(histogram, edges)["points"][2]


def clock_summary(c, dates):
    if not c or not c.get("total"):
        return None
    total, agents = c["total"], c["agents"]
    return dict(total=round(total, 3), work=round(c["work"], 3), mean=c["work"] / total,
                split={k: [round(v, 3) for v in rows] for k, rows in c["split"].items()},
                overlap=round(total - agents[0], 3), three=round(total - agents[0] - agents[1], 3),
                bins=[round(v, 3) for v in agents], distinct=[round(v, 3) for v in c["threads"]],
                busiest=[round(v, 3) for v in c["busiest"]], across=round(c["across"], 3),
                within=round(c["within"], 3), both=round(c["both"], 3), peak=c["peak"],
                daily=dates)


def share(c):
    """Percentage of measured time with two or more agents running."""
    return 100 * (c["total"] - c["agents"][0]) / c["total"] if c and c.get("total") else None


def summarize_range(days, start, end):
    """days: {"YYYY-MM-DD": record} for one person. start/end: inclusive dates."""
    first = start.toordinal()

    def earlier(g, d):
        return g != "-" and d - int(g) >= first

    selected = sorted((dt.date.fromisoformat(k), v) for k, v in days.items() if start <= dt.date.fromisoformat(k) <= end)
    sources, shapes, models, clocks = {}, {}, {}, {v: {} for v in VIEWS}
    threads, repeat, returns = {}, 0, 0
    words = {"opening": {}, "follow": {}}
    switches = dict(today=0, priorDay=0, firstSeen=0, live=0, liveReturn=0, untimed=0)
    moves, size = {}, {"opening": {}, "follow": {}}
    pairs = active_days = 0
    daily_models, daily_clock = [], {v: [] for v in VIEWS}
    workers, timed = {}, dict(amp=0, automation=0, automationAmp=0)
    empty = missing = unresolved = 0
    coverage = {}
    for date, record in selected:
        d = date.toordinal()
        for name, block in record.get("sources", {}).items():
            total = sources.setdefault(name, {})
            for key, value in block.items():
                if key in ("duration", "request"):
                    add_histogram(total.setdefault(key, {}), value)
                elif key not in ("threadDays", "returns", "words"):
                    total[key] = total.get(key, 0) + value
            for cell, n in block.get("threadDays", {}).items():
                g, g2 = cell.split(":")
                if not earlier(g, d):
                    threads[name] = threads.get(name, 0) + n
                elif name == "all" and not earlier(g2, d - int(g)):
                    repeat += n
            if name == "all":
                returns += sum(n for g, n in block.get("returns", {}).items() if earlier(g, d))
                for g, histogram in block.get("words", {}).items():
                    add_histogram(words["follow" if g == "0" or earlier(g, d) else "opening"], histogram)
        prompts = record.get("sources", {}).get("all", {}).get("prompts", 0)
        if prompts:
            active_days += 1
            pairs += prompts - 1
        s = record.get("shapes", {})
        if s:
            shapes["attributed"] = shapes.get("attributed", 0) + s["attributed"]
            for key in ("triples", "background", "forks", "overlap", "windows"):
                add(shapes.setdefault(key, {}), s[key])
            for key in ("delays", "forkSeconds"):
                add_histogram(shapes.setdefault(key, {}), s[key])
            add(shapes.setdefault("followUps", {}), {"n": s["followUps"]["n"]})
            for key in ("gap", "delay"):
                add_histogram(shapes.setdefault("followUp" + key.title(), {}), s["followUps"][key])
            if s.get("overlapBands"):
                add(shapes.setdefault("overlapBands", {}), {"rows": s["overlapBands"]})
            sw = s["switches"]
            for key in ("today", "live", "liveReturn", "untimed"):
                switches[key] += sw[key]
            for g, n in sw["earlier"].items():
                switches["priorDay" if earlier(g, d) else "firstSeen"] += n
            for key, cell in s["moves"].items():
                add(moves.setdefault(key, {}), cell)
            for g, states in s["movesEarlier"].items():
                dest = "prior" if earlier(g, d) else "new"
                for state, cell in states.items():
                    add(moves.setdefault(dest + "_" + state, {}), cell)
            for g, table in s["size"].items():
                add_histogram(size["follow" if g == "0" or earlier(g, d) else "opening"], table)
            for cell, n in s["forkBands"].items():
                shapes.setdefault("forkBands", {})[cell] = shapes.get("forkBands", {}).get(cell, 0) + n
        counts = {}
        for by_label in record.get("models", {}).values():
            for label, m in by_label.items():
                total = models.setdefault(label, {})
                for key, value in m.items():
                    if key == "duration":
                        add_histogram(total.setdefault(key, {}), value)
                    else:
                        total[key] = total.get(key, 0) + value
                counts[label] = counts.get(label, 0) + m["n"]
        daily_models.append(counts)
        empty += record.get("modelEmpty", 0)
        missing += record.get("modelMissing", 0)
        for view in VIEWS:
            groups = record.get("clocks", {}).get(view, {})
            for name, c in groups.items():
                add(clocks[view].setdefault(name, {}), c)
            c = groups.get("all")
            daily_clock[view].append([round(v, 3) for v in (
                c["total"], c["total"] - c["agents"][0], sum(c["split"]["3"]), sum(c["split"]["5"]),
                c["within"], c["across"])] if c else [0] * 6)
        for kind, n in record.get("workers", {}).items():
            workers[kind] = workers.get(kind, 0) + n
        unresolved += record.get("ampUnresolved", 0)
        timed["amp"] += record.get("ampTimed", 0)
        timed["automation"] += record.get("automationTimed", 0)
        timed["automationAmp"] += record.get("automationAmpTimed", 0)
        for name, state in record.get("coverage", {}).items():
            coverage.setdefault(name, {}).setdefault(state if isinstance(state, str) else "read", []).append(date.isoformat())

    everything = sources.get("all", {})
    if not everything.get("prompts"):
        return None
    without = clocks["withoutAmp"].get("all")
    plus = clocks["default"].get("all")
    amp_present = bool(sources.get("amp") or timed["amp"])
    result = dict(
        schema=SCHEMA + "/summary", start=start.isoformat(), endExclusive=(end + dt.timedelta(days=1)).isoformat(),
        sources={h: dict(prompts=b["prompts"], threads=threads.get(h, 0), timed=b["timed"])
                 for h, b in sources.items() if h != "all"},
        counts=dict(activeDays=active_days, threadDays=sum(sum(r.get("sources", {}).get("all", {}).get("threadDays", {}).values())
                                                          for _, r in selected),
                    switches=switches["today"] + switches["priorDay"] + switches["firstSeen"], pairs=pairs,
                    returns=returns, single=None, topThree=None, delegated=None, observableThreads=None,
                    busy=everything.get("busy", 0), otherBusy=everything.get("otherBusy", 0),
                    links=everything.get("links", 0), observableLinks=everything.get("linksKnown", 0)),
        distributions=dict(duration=binned(everything.get("duration", {}), LOG_SECONDS),
                           opening=binned(words["opening"], LOG_WORDS), follow=binned(words["follow"], LOG_WORDS),
                           depth=None,
                           request={**binned(everything.get("request", {}), LOG_SECONDS),
                                    "linked": everything.get("linked", 0)},
                           worker=None, thread=None),
        shapes=None,
        timing=dict(primary=clock_summary(clocks["main"].get("all"), daily_clock["main"]),
                    plus=clock_summary(plus, daily_clock["default"]),
                    amp=dict(timed=timed["amp"], without=share(without) if amp_present else None),
                    workers={h: [workers.get(h, 0), None] for h in ("pi", "claude", "amp")},
                    inclusive=dict(plus=clock_summary(clocks["automation"].get("all"), daily_clock["automation"]),
                                   primary=clock_summary(clocks["automationMain"].get("all"), daily_clock["automationMain"]),
                                   includesWakeups=True, timed=timed["automation"], ampTimed=timed["automationAmp"])),
        models=dict(versions={label: dict(n=m["n"], timed=m["timed"], seconds=round(m["seconds"], 3),
                                          median=median(m["duration"], LOG_SECONDS),
                                          p90=binned(m["duration"], LOG_SECONDS)["points"][4],
                                          tools=m["tools"], observed=m["observed"], busy=m["busy"])
                              for label, m in models.items()},
                    daily=daily_models, empty=empty, missing=missing),
        figures=dict(
            measuredHours=round(plus["total"] / 3600, 2) if plus else None,
            overlapShare=share(plus), withoutAmpShare=share(without) if amp_present else None,
            withoutAmpHours=round(without["total"] / 3600, 2) if without and amp_present else None,
            automationHours=round(clocks["automation"]["all"]["total"] / 3600, 2) if clocks["automation"].get("all") else None,
            automationShare=share(clocks["automation"].get("all")),
            mainShare=share(clocks["main"].get("all")),
            bySource={name: dict(hours=round(c["total"] / 3600, 2), share=share(c))
                      for name, c in clocks["default"].items() if name != "all"},
            ampUnresolvedThreadDays=unresolved),
        coverage=coverage,
    )
    if shapes:
        bands = shapes.get("overlapBands", {}).get("rows") or [[0, 0., 0, 0.] for _ in SECONDS]
        forks_table = {}
        for cell, n in shapes.get("forkBands", {}).items():
            when, index = cell.split(",")
            forks_table.setdefault(when, [0] * len(SECONDS))[int(index)] += n

        def table(cells):
            rows = [[0] * (len(SECONDS) + 1) for _ in WORDS]
            for cell, n in cells.items():
                r, c = map(int, cell.split(","))
                rows[r][c] += n
            return rows

        overlap = {m: [v[0], round(v[1], 3), v[2], round(v[3], 3)] for m, v in shapes["overlap"].items()}
        result["shapes"] = dict(
            sourceChecks={}, attributed=shapes["attributed"], triples=shapes["triples"], switches=switches,
            repeatThreads=repeat, delayN=sum(shapes["delays"].values()),
            delayMedian=median(shapes["delays"], LOG_SECONDS), background=shapes["background"],
            overlap=overlap, forks=shapes["forks"], forkMedian=median(shapes["forkSeconds"], LOG_SECONDS),
            tables=dict(windows=shapes["windows"], moves=moves,
                        overlap=[[r[0], round(r[1], 6), r[2], round(r[3], 6)] for r in bands],
                        forks=forks_table, size={k: table(v) for k, v in size.items()},
                        followUps=dict(n=shapes["followUps"]["n"],
                                       gap=binned(shapes.get("followUpGap", {}), LOG_SECONDS),
                                       delay=binned(shapes.get("followUpDelay", {}), LOG_SECONDS)),
                        pace=None, requestPace=None, checks=None, journeys=None))
    return result


__all__ = ["summarize_range", "binned", "share", "MARKERS"]
