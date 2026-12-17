"""Nightly work-shape collection: incremental local state, daily records, monthly uploads.

State lives in <agent>/usage-telemetry/work-shape/ (directory 0700, files 0600):
state.sqlite3 holds file offsets, the days each log touches, token rows, thread active days,
computed day records and upload acknowledgements; amp/ holds slimmed Amp exports (no text).
The local exclude list (exclude.py) drops personal work before any day is computed.
"""
from __future__ import annotations

from collections import defaultdict
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid

from . import daily, exclude, set_window
from .reader import _LocalEvents, _amp_launches, read_inputs
from . import sources as src

PACKAGE = Path(__file__).resolve().parent
# agent-default (not a user rule): 2026-12-15. Longest stretch of days read at once.
CHUNK_DAYS = 31
SOURCES = ("pi", "claude", "codex", "amp")


def compiler_version():
    """Any change to the compiler or collector recomputes every day on the next run."""
    h = hashlib.sha256()
    for path in sorted(PACKAGE.glob("*.py")):
        h.update(path.name.encode() + b"\0" + path.read_bytes())
    return h.hexdigest()[:12]


def packed(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def ordinal(day):
    return dt.date.fromisoformat(day).toordinal()


def iso(n):
    return dt.date.fromordinal(n).isoformat()


def amp_info(thread, doc):
    """The amp_info row of a cached thread: its parent thread, creation time and title (the
    reader's launch evidence), project and repositories, and whether the cache has them."""
    first = (doc.get("messages") or [None])[0]
    parent = (first.get("meta") or {}).get("fromExecutorThreadID") if isinstance(first, dict) else None
    created, title = doc.get("created"), doc.get("title")
    project, urls = src.scope(doc)
    return (thread, parent if isinstance(parent, str) else None,
            created if isinstance(created, (int, float)) and not isinstance(created, bool) else None,
            title if isinstance(title, str) else None, project, packed(urls), int("env" in doc))


def codex_session(path):
    """(session ID, parent session ID) from a Codex rollout's session_meta line."""
    try:
        if path.endswith(".zst"):
            from compression import zstd  # Python 3.14 or later
            stream = zstd.open(path, "rb")
        else:
            stream = open(path, "rb")
        with stream:
            first = json.loads(stream.readline())
        payload = first["payload"] if first.get("type") == "session_meta" else {}
        parent = re.search(r'"parent_thread_id":\s*"([^"]+)"', json.dumps(payload.get("source")))
        return payload.get("id"), parent and parent.group(1)
    except (OSError, ImportError, ValueError, EOFError, KeyError, TypeError, AttributeError):
        return None, None


class Collector:
    def __init__(self, agent: Path, amp: src.Amp | None = None, today: dt.date | None = None):
        self.agent = agent
        self.rules = exclude.load(agent)  # Raises ValueError before any state is touched.
        self.state = agent / "usage-telemetry" / "work-shape"
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        (self.state / "amp").mkdir(mode=0o700, exist_ok=True)
        self.lock = open(self.state / "lock", "a")
        os.chmod(self.state / "lock", 0o600)
        # agent-default (not a user rule): 2026-12-15. Wait for another collector up to an hour.
        self.db = sqlite3.connect(self.state / "state.sqlite3", timeout=3600)
        os.chmod(self.state / "state.sqlite3", 0o600)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, source TEXT, stamp TEXT, "offset" INTEGER,
                prefix TEXT, context TEXT, present INTEGER);
            CREATE TABLE IF NOT EXISTS file_days (path TEXT, day INTEGER, PRIMARY KEY(path, day));
            CREATE INDEX IF NOT EXISTS file_days_day ON file_days (day);
            CREATE TABLE IF NOT EXISTS amp (id TEXT PRIMARY KEY, updated TEXT, status TEXT);
            CREATE TABLE IF NOT EXISTS amp_failed (id TEXT PRIMARY KEY, day INTEGER);
            CREATE TABLE IF NOT EXISTS amp_days (id TEXT, day INTEGER, messages INTEGER, PRIMARY KEY(id, day));
            CREATE TABLE IF NOT EXISTS amp_info (id TEXT PRIMARY KEY, parent TEXT, created REAL, title TEXT,
                project TEXT, repos TEXT, scoped INTEGER);
            CREATE TABLE IF NOT EXISTS excluded (origin TEXT PRIMARY KEY);
            CREATE INDEX IF NOT EXISTS amp_days_day ON amp_days (day);
            CREATE TABLE IF NOT EXISTS tokens (key TEXT PRIMARY KEY, origin TEXT, day INTEGER, source TEXT,
                model TEXT, body TEXT);
            CREATE INDEX IF NOT EXISTS tokens_day ON tokens (day);
            CREATE INDEX IF NOT EXISTS tokens_origin ON tokens (origin);
            CREATE TABLE IF NOT EXISTS threads (thread TEXT, day INTEGER, PRIMARY KEY(thread, day));
            CREATE INDEX IF NOT EXISTS threads_day ON threads (day);
            CREATE TABLE IF NOT EXISTS records (day INTEGER PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS dirty (day INTEGER PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS sent (recipient TEXT, month TEXT, hash TEXT, PRIMARY KEY(recipient, month));
        """)
        self.db.execute("INSERT OR IGNORE INTO meta VALUES ('installation', ?)", (str(uuid.uuid4()),))
        self.db.commit()
        self.installation = self.meta("installation")
        self.amp = amp if amp is not None else src.Amp()
        self.today = today or dt.datetime.now(dt.timezone.utc).date()
        self.timings = {}

    def meta(self, name, value=None):
        if value is not None:
            self.db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (name, value))
            return value
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (name,)).fetchone()
        return row[0] if row else None

    def mark(self, days):
        self.db.executemany("INSERT OR IGNORE INTO dirty VALUES (?)", ((d,) for d in days if d <= self.today.toordinal()))

    # ---- local logs ----------------------------------------------------------------------

    def index_logs(self):
        found = {}
        for source, directories in src.roots(self.agent).items():
            present = [d for d in directories if d.is_dir()]
            found[source] = bool(present)
            seen = set()
            for path in src.log_files(source, present):
                seen.add(str(path))
                self.index_file(source, path)
            # A deleted log stays indexed: its days keep their records (see recompute).
            known = {p for p, in self.db.execute("SELECT path FROM files WHERE source=? AND present=1", (source,))}
            for path in known - seen:
                self.db.execute("UPDATE files SET present=0, stamp=NULL WHERE path=?", (path,))
        self.meta("roots", packed(found))
        return found

    def index_file(self, source, path):
        try:
            current = src.stamp(path)
        except OSError:
            return
        old = self.db.execute('SELECT stamp,"offset",prefix,context FROM files WHERE path=?', (str(path),)).fetchone()
        if old and old[0] == current:
            return
        try:
            data = path.read_bytes()
            if path.suffix == ".zst":
                from compression import zstd  # Python 3.14 or later
                data = zstd.decompress(data)
        except (OSError, ImportError, ValueError, EOFError):
            return  # The reader counts it as unreadable when it is in a window.
        end = data.rfind(b"\n") + 1
        offset, context = 0, None
        if old and old[1] and len(data) >= old[1] and hashlib.sha256(data[:old[1]]).hexdigest() == old[2]:
            offset, context = old[1], old[3]
        else:
            self.mark(d for d, in self.db.execute("SELECT day FROM file_days WHERE path=?", (str(path),)))
            self.db.execute("DELETE FROM file_days WHERE path=?", (str(path),))
            self.db.execute("DELETE FROM tokens WHERE origin=?", (str(path),))
        fresh = data[offset:end]
        days = {ordinal(d) for d in src.days_in(fresh)}
        # A turn that crosses midnight changes the day it started on too.
        self.mark(days | {d - 1 for d in days})
        self.db.executemany("INSERT OR IGNORE INTO file_days VALUES (?, ?)", ((str(path), d) for d in days))
        lines = fresh.splitlines()
        if source == "claude":
            self.add_tokens(str(path), src.claude_tokens(lines, str(path)))
        elif source == "codex":
            rows, context = src.codex_tokens(lines, str(path), context)
            self.add_tokens(str(path), rows)
        self.db.execute("INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?, ?, 1)", (
            str(path), source, current, end, hashlib.sha256(data[:end]).hexdigest(), context))

    def add_tokens(self, origin, rows):
        self.db.executemany("INSERT OR IGNORE INTO tokens VALUES (?, ?, ?, ?, ?, ?)", (
            (k, origin, ordinal(day), source, model, packed(body)) for k, day, source, model, body in rows))
        self.mark(ordinal(day) for _, day, _, _, _ in rows)

    # ---- Amp -----------------------------------------------------------------------------

    def sync_amp(self):
        """Returns "read", "partial" or "missing". Missing: no amp CLI or not signed in."""
        started = time.monotonic()
        if not self.amp.binary:
            return self.meta("ampStatus", "missing" if not self.cached_amp() else "partial")
        failures = (RuntimeError, ValueError, OSError, src.subprocess.TimeoutExpired)
        floor = src.AMP_START.isoformat()
        known = dict(self.db.execute("SELECT id, updated FROM amp"))
        today = self.today.toordinal()
        failed = {k for k, in self.db.execute("SELECT id FROM amp_failed WHERE day=?", (today,))}

        def new(k, v):
            # Earlier versions stored search's later value for a listed thread: not new. A thread
            # whose export failed today waits for tomorrow either way.
            return (v or floor) >= floor and known.get(k) != v and not (known.get(k) or "") > v and k not in failed

        def quiet(found):
            return self.meta("ampListed") == str(len(found)) and not any(new(k, v) for k, v in found.items())
        try:
            listed = self.amp.listed(quiet)
        except failures:
            return self.meta("ampStatus", "partial" if self.cached_amp() else "missing")
        self.meta("ampListed", str(len(listed)))
        self.timings.update(ampListSeconds=round(time.monotonic() - started, 3), ampListPasses=self.amp.passes)
        mine, capped = self.search()
        # Search reports a later updatedAt than list's updated for the same thread, and search
        # only covers recent days after the first run. Compare list's value whenever a thread is
        # listed, so an unchanged thread is never exported again because of which call saw it.
        remote = {**mine, **listed}
        # Earlier versions stored search's later value: unchanged, keep it without exporting.
        settled = [(v, k) for k, v in listed.items() if known.get(k) and known[k] > v]
        self.db.executemany("UPDATE amp SET updated=? WHERE id=?", settled)
        known.update((k, v) for v, k in settled)
        changed = [k for k, v in remote.items() if (v or floor) >= floor and known.get(k) != v]
        # A thread whose export failed today waits for tomorrow, so one that always fails (or
        # stalls until the timeout) cannot take every run's budget.
        self.db.execute("DELETE FROM amp_failed WHERE day<?", (today,))
        wanted = [k for k in changed if k not in failed]
        own = set(self.meta("ampMine") and json.loads(self.meta("ampMine")) or ()) | set(mine)
        self.meta("ampMine", packed(sorted(own)))
        # Threads found by author:me first: one of them fixes the owner for the rest.
        # Newest first, so recent days complete before older backfill.
        wanted.sort(key=lambda k: (k not in own, -int(remote[k][:10].replace("-", "") or 0)))
        # Caches from before the exclude list lack each thread's project and repositories. With
        # rules that use them, those threads are exported once more, newest first, after the
        # changed ones; until then they count as excluded (see excluded).
        refresh = []
        if self.rules and self.rules.scoped:
            exporting = set(changed)
            refresh = [k for k, in self.db.execute("""SELECT id FROM amp_info JOIN amp USING (id) WHERE scoped=0
                AND status='cached' ORDER BY amp.updated DESC""") if k not in failed and k not in exporting]
        updated = {**known, **remote}
        owner = self.meta("ampOwner")
        deadline = started + src.AMP_EXPORT_SECONDS + (src.AMP_REFRESH_SECONDS if refresh else 0)
        done = errors = 0
        for thread, doc in self.amp.export_many(wanted + refresh, deadline):
            if doc == "late":
                continue
            if not isinstance(doc, dict) or doc.get("id") != thread:
                self.db.execute("INSERT OR REPLACE INTO amp_failed VALUES (?, ?)", (thread, today))
                errors += 1
                continue
            self.db.execute("DELETE FROM amp_failed WHERE id=?", (thread,))
            creator = doc.get("creatorUserID")
            if owner is None and thread in own and creator:
                owner = self.meta("ampOwner", creator)
            if owner is None:
                continue  # Not yet known whose threads these are; retried next run.
            if creator != owner:
                self.db.execute("INSERT OR REPLACE INTO amp VALUES (?, ?, 'foreign')", (thread, updated[thread]))
                done += 1
                continue
            self.store_amp(thread, src.slim(doc), updated[thread])
            done += 1
            self.db.commit()
        pending = len(changed) + len(refresh) - done
        self.timings.update(ampExports=done, ampFailed=errors, ampPending=pending)
        self.meta("ampPending", str(pending))
        return self.meta("ampStatus", "read" if not pending and not capped else "partial")

    def search(self):
        """({id: updated}, capped) from author:me searches. A round covers the days since two
        before the last completed round and runs at most once a UTC day, since list already
        sees every listed thread change. Search can be out of capacity (429), so each run
        spends at most AMP_SEARCH_SECONDS and a round continues where it stopped; the status
        stays partial until it completes."""
        today = self.today.isoformat()
        if self.meta("ampSearched") == today:
            return {}, int(self.meta("ampSearchCapped") or 0)
        progress = json.loads(self.meta("ampSearchRound") or "null")
        if progress is None:
            searched = self.meta("ampSearched")
            start = max(src.AMP_START, dt.date.fromisoformat(searched) - dt.timedelta(days=2)) if searched else src.AMP_START
            progress = {"start": start.isoformat(), "done": [], "found": {}, "capped": 0}
        t = time.monotonic()
        found, capped, finished, complete = self.amp.mine(dt.date.fromisoformat(progress["start"]), self.today,
                                                          t + src.AMP_SEARCH_SECONDS, set(progress["done"]))
        self.timings["ampSearchSeconds"] = round(time.monotonic() - t, 3)
        for k, v in found.items():
            progress["found"][k] = max(progress["found"].get(k, ""), v)
        progress["done"] += finished
        progress["capped"] += capped
        if not complete:
            self.meta("ampSearchRound", packed(progress))
            return progress["found"], 1
        self.db.execute("DELETE FROM meta WHERE key='ampSearchRound'")
        self.meta("ampSearched", today)
        self.meta("ampSearchCapped", str(progress["capped"]))
        return progress["found"], progress["capped"]

    def cached_amp(self):
        return self.db.execute("SELECT 1 FROM amp WHERE status='cached' LIMIT 1").fetchone() is not None

    def store_amp(self, thread, doc, updated):
        path = self.state / "amp" / f"{thread}.json"
        tmp = path.with_suffix(".tmp")
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
            f.write(packed(doc))
        os.replace(tmp, path)
        counts = {ordinal(k): v for k, v in src.amp_days(doc).items()}
        old = dict(self.db.execute("SELECT day, messages FROM amp_days WHERE id=?", (thread,)))
        changed = {d for d in counts.keys() | old.keys() if counts.get(d) != old.get(d)}
        self.mark(changed | {d - 1 for d in changed})
        self.db.execute("DELETE FROM amp_days WHERE id=?", (thread,))
        self.db.executemany("INSERT INTO amp_days VALUES (?, ?, ?)", ((thread, d, n) for d, n in counts.items()))
        self.db.execute("DELETE FROM tokens WHERE origin=?", ("amp:" + thread,))
        self.add_tokens("amp:" + thread, src.amp_tokens(doc))
        self.db.execute("INSERT OR REPLACE INTO amp VALUES (?, ?, 'cached')", (thread, updated))
        self.db.execute("INSERT OR REPLACE INTO amp_info VALUES (?, ?, ?, ?, ?, ?, ?)", amp_info(thread, doc))

    def fill_amp_info(self):
        """amp_info for caches written before it existed. Launch links come from the cache;
        the project and repositories need one more export (see sync_amp)."""
        for thread, in self.db.execute("""SELECT id FROM amp WHERE status='cached'
                AND id NOT IN (SELECT id FROM amp_info)""").fetchall():
            try:
                doc = json.loads((self.state / "amp" / f"{thread}.json").read_bytes())
            except (OSError, ValueError):
                continue
            self.db.execute("INSERT OR REPLACE INTO amp_info VALUES (?, ?, ?, ?, ?, ?, ?)", amp_info(thread, doc))

    # ---- exclude list --------------------------------------------------------------------

    def excluded(self):
        """Token origins the exclude list drops: local log paths and "amp:<thread>". Inherited
        through the links the reader follows: Pi and Claude Code workers in a folder named after
        an excluded log, Codex sub-agents of an excluded rollout, Amp threads an excluded Pi log
        launched, and Amp threads started from an excluded thread. With repository or project
        rules, a cached thread whose project is not yet known counts as excluded."""
        rules = self.rules
        if rules is None:
            return set()
        files = self.db.execute("SELECT path, source FROM files").fetchall()
        paths = {p for p, _ in files if rules.log(p)}
        stems = {Path(p).stem for p in paths}
        paths |= {p for p, source in files if source in ("pi", "claude") and stems & set(Path(p).parent.parts)}
        codex = [p for p, source in files if source == "codex"]
        if paths & set(codex):
            sessions = {p: codex_session(p) for p in codex}
            ids = {sessions[p][0] for p in paths & set(codex)} - {None}
            grew = True
            while grew:
                grew = False
                for p, (sid, parent) in sessions.items():
                    if p not in paths and parent in ids:
                        paths.add(p)
                        ids.add(sid)
                        grew = True
        info = {row[0]: row[1:] for row in self.db.execute(
            "SELECT id, parent, created, title, project, repos, scoped FROM amp_info")}
        threads = set(rules.threads)
        threads |= {t for t, (_, _, _, project, repos, scoped) in info.items()
                    if rules.amp(t, project, json.loads(repos)) or (rules.scoped and not scoped)}
        created = {t: (c, title) for t, (_, c, title, *_) in info.items() if c is not None}
        for path in sorted(p for p, source in files if source == "pi" and p in paths):
            if not created or not Path(path).is_file():
                continue
            events = _LocalEvents()
            try:
                _amp_launches(events, [path], created)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                continue  # Unreadable: the reader cannot link its threads either.
            threads |= events.amp_links.keys()
        children = defaultdict(set)
        for t, (parent, *_) in info.items():
            if parent:
                children[parent].add(t)
        stack = list(threads)
        while stack:
            for child in children.get(stack.pop(), ()):
                if child not in threads:
                    threads.add(child)
                    stack.append(child)
        return paths | {"amp:" + t for t in threads}

    def update_exclusions(self):
        """Store what the exclude list drops now; recompute the days of whatever changed, so
        months already sent are sent again without (or with) that work."""
        new = self.excluded()
        old = {o for o, in self.db.execute("SELECT origin FROM excluded")}
        days = set()
        for origin in new ^ old:
            if origin.startswith("amp:"):
                days.update(d for d, in self.db.execute("SELECT day FROM amp_days WHERE id=?", (origin[4:],)))
            else:
                days.update(d for d, in self.db.execute("SELECT day FROM file_days WHERE path=?", (origin,)))
        self.mark(days | {d - 1 for d in days})
        self.db.execute("DELETE FROM excluded")
        self.db.executemany("INSERT INTO excluded VALUES (?)", ((o,) for o in new))
        amp = sum(o.startswith("amp:") for o in new)
        self.timings.update(excludedLogs=len(new) - amp, excludedAmp=amp)

    # ---- daily records -------------------------------------------------------------------

    def chunks(self, days):
        runs = []
        for d in sorted(days):
            # agent-default (not a user rule): 2026-12-15. Join runs separated by up to 2 days.
            if runs and d - runs[-1][1] <= 3 and d - runs[-1][0] < CHUNK_DAYS:
                runs[-1][1] = d
            else:
                runs.append([d, d])
        return runs

    def recompute(self):
        rounds = 0
        while True:
            rows = [d for d, in self.db.execute("SELECT day FROM dirty")]
            if not rows:
                return
            rounds += 1
            if rounds > 50:
                raise RuntimeError("Thread history did not settle")
            self.db.execute("DELETE FROM dirty")
            for a, b in self.chunks(rows):
                self.compute(a, b)
                self.db.commit()

    def spec(self, lo, hi, keep=None):
        """The reader's input for days lo..hi: every log and own Amp thread active then, plus
        the Pi logs that may have launched those threads. keep(source, path) can drop or
        replace a file (replay --select); it returns None to drop it."""
        spec = {"skipUnreadable": True, "ampAuto": True}
        drop = {o for o, in self.db.execute("SELECT origin FROM excluded")}
        for source in ("pi", "claude", "codex"):
            spec[source] = [p for p, in self.db.execute("""SELECT DISTINCT files.path FROM files JOIN file_days
                USING (path) WHERE files.source=? AND files.present=1 AND day BETWEEN ? AND ?""", (source, lo, hi))
                if p not in drop]
        owner_files = [self.state / "amp" / f"{t}.json" for t, in self.db.execute("""SELECT DISTINCT amp.id FROM amp
            JOIN amp_days USING (id) WHERE amp.status='cached' AND day BETWEEN ? AND ?""", (lo, hi))
            if "amp:" + t not in drop]
        spec["amp"] = [p for p in owner_files if p.is_file()]
        if spec["amp"]:
            spec["ampLaunchLogs"] = [p for p in self.launch_logs([p.stem for p in spec["amp"]], spec["pi"])
                                     if p not in drop]
        else:
            del spec["amp"], spec["ampAuto"]
        if keep:
            for source in ("pi", "claude", "codex", "amp", "ampLaunchLogs"):
                if source in spec:
                    spec[source] = [p for p in (keep(source, p) for p in spec[source]) if p is not None]
            if not spec.get("amp"):
                for key in ("amp", "ampAuto", "ampLaunchLogs"):
                    spec.pop(key, None)
        return spec

    def read_days(self, spec, lo, hi):
        """Read days lo..hi in one pass: ({YYYY-MM-DD: record}, observed thread days, audit)."""
        set_window(dt.date.fromordinal(lo), hi - lo + 1)
        audit = {}
        dataset = read_inputs(spec, audit)
        keys, _ = daily.local_keys(dataset, audit)
        history = {}
        wanted = sorted(set(keys.values()))
        for i in range(0, len(wanted), 500):
            part = wanted[i:i + 500]
            for thread, day in self.db.execute(f"""SELECT thread, day FROM threads WHERE thread IN
                    ({','.join('?' * len(part))}) AND (day < ? OR day > ?)""", (*part, lo, hi)):
                history.setdefault(thread, set()).add(day)
        records, observed = daily.records(dataset, audit, history, dt.date.fromordinal(lo))
        return records, observed, audit

    def compute(self, a, b):
        lo, hi = a - 1, b + 1
        records, observed, audit = self.read_days(self.spec(lo, hi), lo, hi)
        unreadable = sorted((audit.get("unreadable") or {}).keys())
        # Amp threads the study's rules could not place (for example started by Pi on a Mac whose
        # Pi logs are not here): known to exist, not counted. Thread-days, never IDs.
        unresolved = {}
        ids = sorted(set(audit.get("review", {}).get("unresolved", ())))
        for i in range(0, len(ids), 500):
            part = ids[i:i + 500]
            for d, n in self.db.execute(f"""SELECT day, count(*) FROM amp_days WHERE id IN
                    ({','.join('?' * len(part))}) AND day BETWEEN ? AND ? GROUP BY day""", (*part, a, b)):
                unresolved[d] = n
        # A day a deleted log contributed to keeps the record it has: the log cannot be read
        # again (Claude Code removes transcripts after 30 days by default). Such a day is frozen,
        # even when the compiler changes.
        frozen = {d for d, in self.db.execute("""SELECT DISTINCT day FROM files JOIN file_days USING (path)
            WHERE present=0 AND day BETWEEN ? AND ?""", (a, b))}
        frozen &= {d for d, in self.db.execute("SELECT day FROM records WHERE day BETWEEN ? AND ?", (a, b))}
        # Unless excluded work touched it: excluded work never stays in a record.
        frozen -= {d for d, in self.db.execute("""SELECT day FROM file_days WHERE day BETWEEN ? AND ? AND path IN
            (SELECT origin FROM excluded) UNION SELECT day FROM amp_days WHERE day BETWEEN ? AND ?
            AND 'amp:' || id IN (SELECT origin FROM excluded)""", (a, b, a, b))}
        before = {}
        for thread, day in self.db.execute("SELECT thread, day FROM threads WHERE day BETWEEN ? AND ?", (a, b)):
            if day not in frozen:
                before.setdefault(thread, set()).add(day)
        after = {}
        for thread, day in observed:
            if a <= day <= b and day not in frozen:
                after.setdefault(thread, set()).add(day)
        for d in range(a, b + 1):
            if d in frozen:
                continue
            record = records.get(iso(d))
            usage = self.usage(d)
            if record is None and not usage and not unresolved.get(d):
                self.db.execute("DELETE FROM records WHERE day=?", (d,))
                continue
            record = record or {}
            if usage:
                record["usage"] = usage
            if unresolved.get(d):
                record["ampUnresolved"] = unresolved[d]
            if unreadable:
                record["unreadable"] = unreadable
            self.db.execute("INSERT OR REPLACE INTO records VALUES (?, ?)", (d, packed(record)))
        changed = {t for t in before.keys() | after.keys() if before.get(t) != after.get(t)}
        self.db.executemany("DELETE FROM threads WHERE day=?", ((d,) for d in range(a, b + 1) if d not in frozen))
        self.db.executemany("INSERT INTO threads VALUES (?, ?)", ((t, d) for t, days in after.items() for d in days))
        # Later days measure \"days since this thread was last used\": recompute the next two.
        later = set()
        for thread in changed:
            later.update(d for d, in self.db.execute(
                "SELECT day FROM threads WHERE thread=? AND day > ? ORDER BY day LIMIT 2", (thread, b)))
        self.mark(later)

    def launch_logs(self, threads, read):
        """Pi logs active on the day an Amp thread began or the day before, other than `read`:
        the reader links a thread to the Pi session that launched it from those logs, and a
        thread can run on long after its launcher's last day in the period being read."""
        first = set()
        for i in range(0, len(threads), 500):
            part = threads[i:i + 500]
            first.update(d for d, in self.db.execute(f"""SELECT min(day) FROM amp_days WHERE id IN
                ({','.join('?' * len(part))}) GROUP BY id""", part))
        days = sorted(first | {d - 1 for d in first})
        paths = set()
        for i in range(0, len(days), 500):
            part = days[i:i + 500]
            paths.update(p for p, in self.db.execute(f"""SELECT DISTINCT path FROM files JOIN file_days USING (path)
                WHERE source='pi' AND present=1 AND day IN ({','.join('?' * len(part))})""", part))
        return sorted(paths - set(read))

    def usage(self, day):
        totals = {}
        for source, model, body in self.db.execute("""SELECT source, model, body FROM tokens WHERE day=?
                AND origin NOT IN (SELECT origin FROM excluded)""", (day,)):
            row = totals.setdefault(source, {}).setdefault(model, dict(records=0, input=0, output=0, cacheRead=0,
                                                                         cacheWrite=0, reasoning=0, totalTokens=0))
            row["records"] += 1
            for k, v in json.loads(body).items():
                row[k] += v
        return totals

    # ---- documents -----------------------------------------------------------------------

    def coverage(self, day, record):
        found = json.loads(self.meta("roots") or "{}")
        partial = set(record.get("unreadable", ()))
        result = {}
        for source in ("pi", "claude", "codex"):
            result[source] = "partial" if source in partial else "read" if found.get(source) else "missing"
        status = self.meta("ampStatus") or "missing"
        if day < src.AMP_START.toordinal() and status != "missing":
            status = "notCollected"
        elif "amp" in partial and status == "read":
            status = "partial"
        result["amp"] = status
        return result

    def documents(self):
        """{YYYY-MM: document} from the first collected day to today."""
        rows = dict(self.db.execute("SELECT day, body FROM records"))
        first = min([*rows, src.AMP_START.toordinal()])
        months = {}
        for d in range(first, self.today.toordinal() + 1):
            record = json.loads(rows[d]) if d in rows else {}
            record.pop("unreadable", None)
            record = {**record, "coverage": self.coverage(d, json.loads(rows[d]) if d in rows else {})}
            day = iso(d)
            months.setdefault(day[:7], {"schema": daily.SCHEMA, "compilerVersion": self.meta("compilerVersion"),
                                        "installationId": self.installation, "bucket": "daily-UTC",
                                        "bins": {"seconds": daily.LOG_SECONDS, "words": daily.LOG_WORDS,
                                                 "reportSeconds": list(daily.SECONDS),
                                                 "reportWords": list(daily.WORDS)},
                                        "days": {}})["days"][day] = record
        return months

    # ---- runs ----------------------------------------------------------------------------

    def collect(self):
        fcntl.flock(self.lock, fcntl.LOCK_EX)
        try:
            version = compiler_version()
            if self.meta("compilerVersion") != version:
                self.mark([d for d, in self.db.execute("SELECT day FROM records")]
                          + [d for d, in self.db.execute("SELECT DISTINCT day FROM file_days")]
                          + [d for d, in self.db.execute("SELECT DISTINCT day FROM amp_days")])
                self.meta("compilerVersion", version)
            t = time.monotonic()
            self.index_logs()
            self.db.commit()
            self.timings["indexSeconds"] = round(time.monotonic() - t, 3)
            t = time.monotonic()
            self.fill_amp_info()
            self.sync_amp()
            self.db.commit()
            self.timings["ampSeconds"] = round(time.monotonic() - t, 3)
            self.update_exclusions()
            self.db.commit()
            t = time.monotonic()
            self.timings["dirtyDays"] = self.db.execute("SELECT count(*) FROM dirty").fetchone()[0]
            self.recompute()
            self.timings["computeSeconds"] = round(time.monotonic() - t, 3)
            self.db.commit()
            return self.documents()
        except BaseException:
            self.db.rollback()
            raise
        finally:
            fcntl.flock(self.lock, fcntl.LOCK_UN)

    def send(self, uploader, documents):
        failed = False
        for month, document in sorted(documents.items()):
            body = {**document, uploader.field: uploader.identity}
            text = packed(body) + "\n"
            fingerprint = hashlib.sha256(text.encode()).hexdigest()
            row = self.db.execute("SELECT hash FROM sent WHERE recipient=? AND month=?", (uploader.key, month)).fetchone()
            if row and row[0] == fingerprint:
                continue
            status = uploader.upload(f"shape/{uploader.identity}/{self.installation}/{month}.json",
                                     lambda existing, text=text: None if existing == text else text)
            if status:
                failed = True
            else:
                self.db.execute("INSERT OR REPLACE INTO sent VALUES (?, ?, ?)", (uploader.key, month, fingerprint))
                self.db.commit()
        return failed

    def sent_hash(self, recipient, month):
        row = self.db.execute("SELECT hash FROM sent WHERE recipient=? AND month=?", (recipient, month)).fetchone()
        return row[0] if row else None

    def mark_sent(self, recipient, month, fingerprint):
        self.db.execute("INSERT OR REPLACE INTO sent VALUES (?, ?, ?)", (recipient, month, fingerprint))
        self.db.commit()

    def close(self):
        self.db.close()
        self.lock.close()
