"""Find local agent logs and the person's own Amp threads. Only counts and dates leave here.

Each source reports a status: "read" (found and read), "missing" (not installed, no log folder,
or Amp not signed in) or "partial" (some files unreadable, or Amp exports still pending).
Missing is not zero: the page shows it as no data, never as no activity.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

from .reader import _wait_kind

DATE = re.compile(rb'"(?:timestamp|createdAt)"\s*:\s*"(\d{4}-\d\d-\d\d)T')
THREAD = re.compile(r"T-[a-fA-F0-9-]{36}")
# agent-default (not a user rule): 2026-12-15. Amp is cloud history, not a local log: read
# threads updated since the start of the three-month backfill.
AMP_START = dt.date(2026, 9, 15)
# agent-default (not a user rule): 2026-12-15. Export budget per run. The rest waits for the
# next night's run, and those days say "partial" until then. On Thomas's Mac the CLI exported
# about 0.9 threads a second, so a 3,600-thread history takes about 14 nights to backfill.
AMP_EXPORT_SECONDS = 5 * 60
# agent-default (not a user rule): 2026-12-15. Search budget per run. One author:me search took
# 15 s to 45 s on 15 Dec while Amp search was short of capacity (429), and 0.4 s otherwise. Five
# minutes covers a nightly round (three days, six queries) even then; a first round (two queries
# a day since AMP_START) may take several nights, continuing where it stopped.
AMP_SEARCH_SECONDS = 5 * 60
# agent-default (not a user rule): 2026-12-15. Extra export budget while caches written before
# the exclude list are exported again for their project and repositories (about 1,300 threads a
# night at 0.9 a second). Nightly runs are unattended, so a longer run costs nobody time.
AMP_REFRESH_SECONDS = 25 * 60
AMP_WORKERS = 4  # agent-default (not a user rule): 2026-12-15. Concurrent CLI exports.
AMP_TIMEOUT = 120  # agent-default (not a user rule): 2026-12-15. Limit a stalled CLI call.


def home():
    return Path(os.environ.get("HOME") or Path.home())


def roots(agent: Path):
    """{source: [directories]} for the logs on this computer."""
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home() / ".claude").expanduser()
    codex = Path(os.environ.get("CODEX_HOME") or home() / ".codex").expanduser()
    return {
        "pi": [agent / "sessions", *sorted(agent.glob("vibes-pi-1-*/sessions"))],
        "claude": [claude / "projects"],
        "codex": [codex / "sessions", codex / "archived_sessions"],
    }


def log_files(source, directories):
    suffixes = (".jsonl",) if source != "codex" else (".jsonl", ".jsonl.zst")
    for directory in directories:
        for base, dirs, names in os.walk(directory):
            dirs[:] = [d for d in dirs if d not in ("node_modules", ".git", "git", "npm", "extensions")]
            for name in names:
                if name.endswith(suffixes):
                    path = Path(base, name)
                    if not path.is_symlink():
                        yield path


def stamp(path):
    s = path.stat()
    return json.dumps([s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns])


def days_in(data: bytes):
    return {m.decode() for m in DATE.findall(data)}


def key(*parts):
    return hashlib.sha256("\0".join(map(str, parts)).encode()).hexdigest()[:32]


def number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else 0


def model_name(value):
    from .daily import model_label
    return model_label(value) or "unknown"


def claude_tokens(lines, path):
    """Claude Code repeats one response per content block: count each message ID once."""
    rows = []
    for line in lines:
        if b'"usage"' not in line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message") if isinstance(e, dict) else None
        if not isinstance(m, dict) or e.get("type") != "assistant" or not isinstance(m.get("usage"), dict):
            continue
        if m.get("model") == "<synthetic>" or not isinstance(e.get("timestamp"), str):
            continue
        u = m["usage"]
        ident = m.get("id") or e.get("requestId") or e.get("uuid")
        cache_write = number(u.get("cache_creation_input_tokens"))
        row = dict(input=number(u.get("input_tokens")), output=number(u.get("output_tokens")),
                   cacheRead=number(u.get("cache_read_input_tokens")), cacheWrite=cache_write, reasoning=0)
        row["totalTokens"] = row["input"] + row["output"] + row["cacheRead"] + row["cacheWrite"]
        rows.append((key("claude", ident or path, e["timestamp"]), e["timestamp"][:10], "claude",
                     model_name(m.get("model")), row))
    return rows


def codex_tokens(lines, path, model):
    """last_token_usage per completed request; repeated notices with the same totals count once."""
    rows = []
    for line in lines:
        if b"turn_context" not in line and b"token_count" not in line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        p = e.get("payload") if isinstance(e, dict) else None
        if not isinstance(p, dict):
            continue
        if e.get("type") == "turn_context":
            model = p.get("model") or model
            continue
        info = p.get("info")
        if p.get("type") != "token_count" or not isinstance(info, dict) or not isinstance(e.get("timestamp"), str):
            continue
        last, total = info.get("last_token_usage"), info.get("total_token_usage")
        if not isinstance(last, dict):
            continue
        row = dict(input=number(last.get("input_tokens")), output=number(last.get("output_tokens")),
                   cacheRead=number(last.get("cached_input_tokens")), cacheWrite=0,
                   reasoning=number(last.get("reasoning_output_tokens")),
                   totalTokens=number(last.get("total_tokens")))
        ident = number((total or {}).get("total_tokens")) if isinstance(total, dict) else e["timestamp"]
        rows.append((key("codex", path, ident), e["timestamp"][:10], "codex", model_name(model), row))
    return rows, model


# ---- Amp ---------------------------------------------------------------------------------

# Opening metadata the reader uses. Values stay in the local cache, never in uploads.
AMP_META = ("fromAutomation", "automationType", "scheduleID", "fromExecutorThreadID", "fromToolUseID",
            "generatedByPlugin", "fromSubagentToolUseID", "fromUserID", "spaceSlackChannelsEvent",
            "fromDeviceID", "fromExecutorClient", "fromReviewWidget", "steer")


def placeholder(text):
    """Same word count and link evidence as the text, without the text."""
    words = len(text.split())
    if not words:
        return ""
    link = bool(re.search("https?://", text))
    return " ".join((["https://x"] if link else []) + ["w"] * (words - link))


def slim_input(name, args):
    args = args if isinstance(args, dict) else {}
    kept = {k: args[k] for k in ("topic", "reason") if isinstance(args.get(k), str)}
    kept.update({k: "x" for k in ("agent", "workflow", "action") if args.get(k)})
    kind = _wait_kind(name, args)
    if kind:
        kept["command"] = "sleep 1" if kind == "wait" else "sleep 1; true"
    return kept


def scope(doc):
    """(project ID, repository URLs) of an export, for the local exclude list only."""
    meta = doc.get("meta") if isinstance(doc.get("meta"), dict) else {}
    env = doc.get("env") if isinstance(doc.get("env"), dict) else {}
    initial = env.get("initial") if isinstance(env.get("initial"), dict) else {}
    trees = initial.get("trees") if isinstance(initial.get("trees"), list) else []
    repositories = (t.get("repository") for t in trees if isinstance(t, dict))
    urls = sorted({r["url"] for r in repositories if isinstance(r, dict) and isinstance(r.get("url"), str)})
    project = meta.get("projectID")
    return (project if isinstance(project, str) and project else None), urls


def slim(doc):
    """Keep only what the reader measures: roles, times, launch metadata, tool ids and
    names, word counts. Text, tool inputs and outputs are dropped before caching. The
    project and repository URLs stay for the local exclude list ("env" marks a cache that
    has them); neither is ever uploaded."""
    out = {k: doc[k] for k in ("id", "created", "creatorUserID", "title") if k in doc}
    out["meta"] = {"imported": True} if (doc.get("meta") or {}).get("imported") else {}
    project, urls = scope(doc)
    if project:
        out["meta"]["projectID"] = project
    out["env"] = {"initial": {"trees": [{"repository": {"url": u}} for u in urls]}}
    messages = []
    for m in doc.get("messages") or []:
        if not isinstance(m, dict):
            continue
        s = {k: m[k] for k in ("role", "createdAt", "messageId") if k in m}
        meta = m.get("meta") or {}
        if isinstance(meta, dict):
            s["meta"] = {k: meta[k] for k in AMP_META if meta.get(k)}
        state = m.get("state")
        if isinstance(state, dict):
            s["state"] = {k: state[k] for k in ("type", "stopReason") if k in state}
        usage = m.get("usage")
        if isinstance(usage, dict):
            s["usage"] = {k: usage[k] for k in ("model", "inputTokens", "outputTokens", "cacheReadInputTokens",
                                                 "cacheCreationInputTokens") if k in usage}
        content = m.get("content")
        if isinstance(content, str):
            content = [{"type": "text", "text": content}]
        blocks = []
        for b in content if isinstance(content, list) else []:
            if not isinstance(b, dict):
                continue
            kind = b.get("type")
            c = {"type": kind}
            if b.get("hidden"):
                c["hidden"] = True
            if kind == "text":
                c["text"] = placeholder(b.get("text") or "") if m.get("role") == "user" else "x"
            elif kind == "tool_use":
                c.update(id=b.get("id"), name=b.get("name"), input=slim_input(b.get("name"), b.get("input")))
            elif kind == "tool_result":
                c["toolUseID"] = b.get("toolUseID")
            blocks.append(c)
        if content is not None:
            s["content"] = blocks
        messages.append(s)
    out["messages"] = messages
    return out


def amp_tokens(doc):
    rows = []
    for m in doc.get("messages", []):
        u = m.get("usage")
        if m.get("role") != "assistant" or not isinstance(u, dict) or not isinstance(m.get("createdAt"), str):
            continue
        row = dict(input=number(u.get("inputTokens")), output=number(u.get("outputTokens")),
                   cacheRead=number(u.get("cacheReadInputTokens")),
                   cacheWrite=number(u.get("cacheCreationInputTokens")), reasoning=0)
        row["totalTokens"] = row["input"] + row["output"] + row["cacheRead"] + row["cacheWrite"]
        day = utc_day(m["createdAt"])
        if day:
            rows.append((key("amp", doc["id"], m.get("messageId"), m["createdAt"]), day, "amp",
                         model_name(u.get("model")), row))
    return rows


def utc_day(value):
    try:
        t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc).date().isoformat()


def amp_days(doc):
    counts = {}
    for m in doc.get("messages", []):
        if m.get("role") in ("user", "assistant") and isinstance(m.get("createdAt"), str):
            day = utc_day(m["createdAt"])
            if day:
                counts[day] = counts.get(day, 0) + 1
    return counts


class Amp:
    """Thread discovery and incremental export through the signed-in amp CLI."""

    def __init__(self, binary=None):
        # False: no Amp (tests). None: the amp command on PATH, if any.
        self.binary = shutil.which("amp") if binary is None else binary or None

    def run(self, *args, timeout=60):
        result = subprocess.run([self.binary, *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
        if result.returncode:
            raise RuntimeError("amp CLI call failed")
        return result.stdout

    def rows(self, *args, timeout=60):
        rows = json.loads(self.run("threads", *args, "--json", timeout=timeout))
        if not isinstance(rows, list):
            raise ValueError("Unexpected amp CLI output")
        return [r for r in rows if isinstance(r, dict) and THREAD.fullmatch(str(r.get("id", "")))]

    def listed(self, settled=None):
        """{id: updated} from full list passes. Offset pages can shift while listing, so two
        page sizes give independent page boundaries (as inventory.py does). The second pass is
        skipped when settled(first pass) says nothing changed: a thread that moved during the
        first pass changes its count or its time."""
        found = {}
        self.passes = 0
        for size in (500, 250):  # agent-default (not a user rule): 2026-12-15
            if self.passes and settled is not None and settled(found):
                break
            self.passes += 1
            offset, previous = 0, None
            while True:
                page = self.rows("list", "--include-archived", "--limit", str(size), "--offset", str(offset))
                if not page:
                    break
                ids = {r["id"] for r in page}
                if ids == previous:
                    raise RuntimeError("amp repeated a page")
                previous = ids
                for r in page:
                    found[r["id"]] = max(found.get(r["id"], ""), r.get("updated") or r.get("updatedAt") or "")
                offset += len(page)
        return found

    def mine(self, start, end, deadline, done=()):
        """Day-by-day author:me searches, newest day first (search also sees archived threads
        that list omits), skipping the queries in done. Search is capped at 100 results per
        query and can wait minutes for capacity, so it stops at the deadline or the first
        failure. Returns ({id: updated}, queries at the cap, queries finished, complete). The
        last three days are never reported finished: they may still gain threads."""
        found, capped, finished = {}, 0, []
        day = end
        while day >= start:
            following = day + dt.timedelta(days=1)
            for archived in ("true", "false"):
                query = f"author:me after:{day} before:{following} archived:{archived}"
                if query in done:
                    continue
                left = deadline - time.monotonic()
                try:
                    if left < 1:
                        raise TimeoutError
                    rows = self.rows("search", query, "--limit", "100", timeout=left)
                except (RuntimeError, ValueError, OSError, subprocess.TimeoutExpired):
                    return found, capped, finished, False
                capped += len(rows) >= 100
                for r in rows:
                    found[r["id"]] = max(found.get(r["id"], ""), r.get("updatedAt") or r.get("updated") or "")
                if day < end - dt.timedelta(days=2):
                    finished.append(query)
            day -= dt.timedelta(days=1)
        return found, capped, finished, True

    def export(self, thread):
        return json.loads(self.run("threads", "export", thread, timeout=AMP_TIMEOUT))

    def export_many(self, threads, deadline):
        """Yield (id, document or None) until the deadline. Never starts a call after it."""
        def fetch(thread):
            if time.monotonic() > deadline:
                return thread, "late"
            try:
                return thread, self.export(thread)
            except (RuntimeError, ValueError, subprocess.TimeoutExpired, OSError):
                return thread, None
        with ThreadPoolExecutor(max_workers=AMP_WORKERS) as pool:
            yield from pool.map(fetch, threads)
