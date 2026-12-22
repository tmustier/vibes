#!/usr/bin/env python3
"""Work-shape telemetry: invented local histories only. Run python3 tests/test_work_shape_telemetry.py."""
import datetime as dt
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "lib"))
from work_shape import collect as shape, exclude, merge, set_window, sources  # noqa: E402
from work_shape.reader import read_inputs  # noqa: E402
from work_shape.report import summarize  # noqa: E402

CANARY = "privatecanary"
OWNER = "user_owner_canary"
ZERO = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)


def stamp(seconds):
    return (ZERO + dt.timedelta(seconds=seconds)).isoformat().replace("+00:00", "Z")


def load_script(name):
    loader = importlib.machinery.SourceFileLoader(name.replace("-", "_"), str(ROOT / "scripts" / name))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


def pi(t, role, content, **fields):
    return dict(type="message", timestamp=stamp(t), id=f"{CANARY}{t}", message=dict(role=role, content=content, **fields))


def claude(session, t, role, content, **fields):
    message = dict(role=role, content=content, **fields.pop("message", {}))
    return dict(type=role, timestamp=stamp(t), uuid=f"{CANARY}-{session}-{t}", sessionId=f"{CANARY}{session}",
                cwd=f"/Users/{CANARY}/project", message=message, **fields)


def codex(t, kind, **payload):
    return dict(timestamp=stamp(t), type=kind, payload=payload)


def amp_thread(key, created, messages, **extra):
    return dict(id=key, created=int((ZERO + dt.timedelta(seconds=created)).timestamp() * 1000),
                creatorUserID=extra.pop("creator", OWNER), title=f"{CANARY} title", messages=messages, **extra)


def amp_message(t, role, content, **fields):
    return dict(role=role, createdAt=stamp(t), content=content, messageId=t, **fields)


def amp_reply(t, blocks, stop="end_turn", model="claude-opus-5-5"):
    return amp_message(t, "assistant", blocks, state=dict(type="complete", stopReason=stop),
                       usage=dict(model=model, inputTokens=10, outputTokens=5, cacheReadInputTokens=100,
                                  cacheCreationInputTokens=20))


FAKE_AMP = r'''#!/usr/bin/env python3
import json, sys
from pathlib import Path
store = Path(__file__).with_name("threads")
log = Path(__file__).with_name("calls.log")
args = sys.argv[1:]
with log.open("a") as f:
    f.write(" ".join(args) + "\n")
docs = {p.stem: json.loads(p.read_text()) for p in sorted(store.glob("*.json"))}
def updated(doc):
    return max([m["createdAt"] for m in doc["messages"]] or ["2026-11-16T00:00:00Z"])
if args[:2] == ["threads", "list"]:
    offset = int(args[args.index("--offset") + 1]); limit = int(args[args.index("--limit") + 1])
    rows = [{"id": k, "updated": updated(d), "title": d["title"], "messageCount": 1, "tree": None} for k, d in docs.items()]
    print(json.dumps(rows[offset:offset + limit]))
elif args[:2] == ["threads", "search"]:
    if Path(__file__).with_name("search-busy").exists():
        sys.exit(1)
    if Path(__file__).with_name("search-slow").exists():
        import time; time.sleep(30)
    query = args[2]
    day = query.split("after:")[1].split()[0]
    # As the real CLI does, search reports a later time than list for the same thread.
    import datetime
    later = lambda d: (datetime.datetime.fromisoformat(updated(d).replace("Z", "+00:00"))
                       + datetime.timedelta(minutes=5)).isoformat().replace("+00:00", "Z")
    rows = [{"id": k, "updatedAt": later(d), "title": d["title"]} for k, d in docs.items()
            if d["creatorUserID"] == "user_owner_canary" and updated(d)[:10] == day and "archived:false" in query]
    print(json.dumps(rows))
elif args[:2] == ["threads", "export"]:
    if docs[args[2]].get("failExport"):
        sys.exit(1)
    print(json.dumps(docs[args[2]]))
else:
    sys.exit(2)
'''

FAKE_CLAUDE = r"""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
store = Path(__file__).with_name("db.json")
db = json.loads(store.read_text()) if store.exists() else {}
logged_in = os.path.exists(Path(__file__).with_name("logged-in")) and os.environ.get("CLAUDE_CODE_ARTIFACT") == "1"
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    result = {}
    if m["method"] == "tools/list":
        result = {"tools": [{"name": "Read"}] + ([{"name": "ArtifactData"}] if logged_in else [])}
    elif m["method"] == "tools/call":
        a = m["params"]["arguments"]
        if a["action"] == "list":
            result = {"content": [{"type": "text", "text": json.dumps({"db_read": {"op": "list", "collection": a["collection"], "me_id": "u_testuser00000000000001", "docs": []}})}]}
        elif a["action"] == "get":
            path = a["collection"] + "/" + a["doc_id"]
            doc = db.get(path)
            result = {"content": [{"type": "text", "text": json.dumps({"document": doc} if doc else {"error": "not_found"})}],
                      "isError": doc is None}
        elif a["action"] == "set":
            path = a["collection"] + "/" + a["doc_id"]
            current = db.get(path)
            if current and (not isinstance(a.get("if_version"), int) or a.get("if_version") != current["version"]):
                result = {"content": [{"type": "text", "text": "version_mismatch"}], "isError": True}
            else:
                db[path] = {"version": (current["version"] + 1) if current else 1, "data": a["data"]}
                store.write_text(json.dumps(db))
                result = {"content": [{"type": "text", "text": "ok"}]}
        else:
            result = {"content": [{"type": "text", "text": "unknown action"}], "isError": True}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": result}), flush=True)
"""

AMP_A = "T-" + "a" * 8 + "-0000-0000-0000-" + "0" * 12
AMP_B = "T-" + "b" * 8 + "-0000-0000-0000-" + "0" * 12
AMP_FOREIGN = "T-" + "c" * 8 + "-0000-0000-0000-" + "0" * 12


def thread_id(n):
    return f"T-{n:08x}-0000-0000-0000-" + "0" * 12


class History:
    """An invented laptop: Pi, Claude Code, Codex and Amp logs across two UTC days."""

    def __init__(self, root: Path):
        self.root = root
        self.agent = root / "agent"
        self.home = root / "home"
        self.bin = root / "bin"
        for path in (self.agent, self.home, self.bin / "threads"):
            path.mkdir(parents=True, exist_ok=True)
        (self.bin / "amp").write_text(FAKE_AMP)
        (self.bin / "amp").chmod(0o755)

    def lines(self, path, *rows):
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))
        return path

    def standard(self):
        sessions = self.agent / "sessions" / f"--Users-{CANARY}--"
        self.pi_main = self.lines(sessions / f"{CANARY}-main.jsonl", {"type": "session", "id": f"{CANARY}-main"},
            pi(0, "user", f"{CANARY} first request https://example.invalid"),
            pi(100, "assistant", [{"type": "toolCall", "id": "c1", "name": "bash", "arguments": {"command": "ls"}}],
               model="claude-opus-5-5", stopReason="toolUse"),
            pi(160, "toolResult", [], toolCallId="c1", toolName="bash", durationMs=60000),
            pi(400, "assistant", "done", model="claude-opus-5-5", stopReason="stop"),
            pi(1000, "user", f"{CANARY} second"),
            pi(1600, "assistant", "ok", model="gpt-6.1-sol", stopReason="stop"),
            pi(86400 + 50, "user", f"{CANARY} next day"),
            pi(86400 + 300, "assistant", "ok", model="claude-opus-5-5", stopReason="stop"))
        self.pi_other = self.lines(sessions / f"{CANARY}-other.jsonl", {"type": "session", "id": f"{CANARY}-other"},
            pi(200, "user", f"{CANARY} parallel"),
            pi(900, "assistant", "ok", model="claude-opus-5-5", stopReason="stop"),
            # A crossing-midnight turn: starts on day 0, ends on day 1.
            pi(86000, "user", f"{CANARY} late"),
            pi(87000, "assistant", "ok", model="claude-opus-5-5", stopReason="stop"))
        project = self.home / ".claude" / "projects" / f"-Users-{CANARY}"
        self.claude_log = self.lines(project / f"{CANARY}session.jsonl",
            claude("s", 300, "user", f"{CANARY} claude prompt"),
            claude("s", 500, "assistant", [{"type": "text", "text": f"{CANARY} reply"}],
                   message=dict(id="msg_1", model="claude-sonnet-5-5", stop_reason="end_turn",
                                usage=dict(input_tokens=7, output_tokens=3, cache_read_input_tokens=50,
                                           cache_creation_input_tokens=5))),
            claude("s", 500, "assistant", [{"type": "text", "text": f"{CANARY} repeated block"}],
                   message=dict(id="msg_1", model="claude-sonnet-5-5", stop_reason="end_turn",
                                usage=dict(input_tokens=7, output_tokens=3, cache_read_input_tokens=50,
                                           cache_creation_input_tokens=5))))
        rollouts = self.home / ".codex" / "sessions" / "2026" / "11" / "16"
        self.codex_log = self.lines(rollouts / f"rollout-{CANARY}.jsonl",
            codex(0, "session_meta", id=f"{CANARY}codex", source="cli"),
            codex(0, "turn_context", model="gpt-6.1-sol"),
            codex(600, "event_msg", type="task_started"),
            codex(600, "event_msg", type="user_message", message=f"{CANARY} codex prompt"),
            codex(700, "response_item", type="message", role="assistant", phase="final_answer"),
            codex(700, "event_msg", type="token_count", info=dict(
                last_token_usage=dict(input_tokens=40, cached_input_tokens=30, output_tokens=4, reasoning_output_tokens=1, total_tokens=44),
                total_token_usage=dict(total_tokens=44))),
            codex(701, "event_msg", type="token_count", info=dict(
                last_token_usage=dict(input_tokens=40, cached_input_tokens=30, output_tokens=4, reasoning_output_tokens=1, total_tokens=44),
                total_token_usage=dict(total_tokens=44))),
            codex(702, "event_msg", type="task_complete"))
        self.amp(AMP_A, amp_thread(AMP_A, 1200, [
            amp_message(1200, "user", [{"type": "text", "text": f"{CANARY} amp request with five words"}],
                        meta={"fromDeviceID": "d"}),
            amp_reply(1300, [{"type": "tool_use", "id": "t1", "name": "shell_command",
                              "input": {"command": f"cat /Users/{CANARY}/secret"}}], stop="tool_use"),
            amp_message(1400, "user", [{"type": "tool_result", "toolUseID": "t1", "content": CANARY}]),
            amp_reply(1700, [{"type": "text", "text": CANARY}])]))
        # Started by a plugin (as Pi starts Amp threads), with no Pi log here to link it: unresolved.
        self.amp(AMP_B, amp_thread(AMP_B, 1250, [
            amp_message(1250, "user", [{"type": "text", "text": "x", "hidden": True}]),
            amp_message(1260, "user", [{"type": "text", "text": f"{CANARY} task from a plugin"}],
                        meta={"generatedByPlugin": "p", "steer": True}),
            amp_reply(1300, [{"type": "text", "text": "x"}])]))
        self.amp(AMP_FOREIGN, amp_thread(AMP_FOREIGN, 1500, [
            amp_message(1500, "user", [{"type": "text", "text": "someone else"}]),
            amp_reply(1600, [{"type": "text", "text": "x"}])], creator="user_someone_else"))
        return self

    def amp(self, key, doc):
        (self.bin / "threads" / f"{key}.json").write_text(json.dumps(doc))

    def environment(self):
        return mock.patch.dict(os.environ, HOME=str(self.home), CLAUDE_CONFIG_DIR="", CODEX_HOME="",
                               PI_CODING_AGENT_DIR=str(self.agent))

    def collector(self, today=dt.date(2026, 11, 18), amp=True):
        return shape.Collector(self.agent, sources.Amp(str(self.bin / "amp") if amp else False), today)

    def collect(self, **kw):
        with self.environment():
            c = self.collector(**kw)
            try:
                return c.collect(), dict(c.timings)
            finally:
                c.close()


class WorkShapeTelemetryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.history = History(Path(tmp.name)).standard()
        self.addCleanup(set_window, dt.date(2026, 11, 16), 22)
        # Keep the fake CLI's day-by-day search short.
        patch = mock.patch.object(sources, "AMP_START", dt.date(2026, 11, 14))
        patch.start()
        self.addCleanup(patch.stop)

    def days(self, documents):
        return {d: r for doc in documents.values() for d, r in doc["days"].items()}

    def test_sources_combine_per_day_with_coverage_and_tokens(self):
        # An older local log, from before the Amp backfill start (14 Nov in these tests).
        self.history.lines(self.history.agent / "sessions" / "old.jsonl", {"type": "session", "id": "old"},
                           pi(-3 * 86400, "user", "old"), pi(-3 * 86400 + 60, "assistant", "ok", stopReason="stop"))
        documents, _ = self.history.collect()
        days = self.days(documents)
        first, second = days["2026-11-16"], days["2026-11-17"]
        self.assertEqual({k: v["prompts"] for k, v in first["sources"].items()},
                         dict(pi=4, claude=1, codex=1, amp=1, all=7))
        self.assertEqual(second["sources"]["all"]["prompts"], 1)
        self.assertEqual(first["coverage"], dict(pi="read", claude="read", codex="read", amp="read"))
        self.assertEqual(first["ampUnresolved"], 1)  # known to exist, not counted as a prompt
        # Claude Code repeats a response per block: its usage counts once. Codex repeats notices.
        self.assertEqual(first["usage"]["claude"]["claude-sonnet-5-5"]["records"], 1)
        self.assertEqual(first["usage"]["claude"]["claude-sonnet-5-5"]["totalTokens"], 65)
        self.assertEqual(first["usage"]["codex"]["gpt-6.1-sol"]["records"], 1)
        # Tokens count for every own thread, including the unresolved one.
        self.assertEqual(first["usage"]["amp"]["claude-opus-5-5"]["records"], 3)
        # The midnight-crossing turn's second day is measured on that day, not the first.
        # Two agents overlap from 86450 to 86700: that time counts once in total, twice in work.
        clock = second["clocks"]["default"]["all"]
        self.assertAlmostEqual(clock["total"], 600)
        self.assertAlmostEqual(clock["work"], 600 + 250)
        self.assertAlmostEqual(clock["agents"][1], 250)
        self.assertEqual(days["2026-11-14"], {"coverage": dict(pi="read", claude="read", codex="read", amp="read")})
        self.assertEqual(days["2026-11-13"]["coverage"]["amp"], "notCollected")
        self.assertEqual(days["2026-11-13"]["sources"]["pi"]["prompts"], 1)
        self.assertEqual(min(days), "2026-11-13")
        self.assertEqual(documents["2026-11"]["bins"]["seconds"][:3], [0, 1.0, 1.122])

    def test_private_canary_never_uploaded(self):
        documents, _ = self.history.collect()
        text = json.dumps(documents)
        for secret in (CANARY, OWNER, AMP_A, AMP_B, AMP_FOREIGN, "example.invalid", "msg_1", "/Users", str(self.history.root)):
            self.assertNotIn(secret, text)
        cached = "".join(p.read_text() for p in (self.history.agent / "usage-telemetry/work-shape/amp").glob("*.json"))
        self.assertNotIn(CANARY + " amp request", cached)  # the local cache keeps no text either
        self.assertNotIn("secret", cached)

    def test_daily_records_match_one_pass_reading(self):
        documents, _ = self.history.collect()
        days = self.days(documents)
        summary = merge.summarize_range(days, dt.date(2026, 11, 16), dt.date(2026, 11, 17))
        with self.history.environment():
            c = self.history.collector()
            try:
                script = load_script("work-shape-telemetry")
                one = script.replay(c, dt.date(2026, 11, 16), dt.date(2026, 11, 17))
            finally:
                c.close()
        figures = summary["figures"]
        self.assertEqual(one["prompts"], sum(v["prompts"] for v in summary["sources"].values()))
        self.assertEqual(one["prompts"], 8)
        self.assertEqual(round(figures["measuredHours"], 2), one["measuredHours"])
        self.assertEqual(round(figures["overlapShare"], 2), one["overlapShare"])
        self.assertEqual(round(figures["withoutAmpShare"], 2), one["withoutAmpShare"])

    def test_pi_launch_evidence_reaches_later_blocks(self):
        # Pi starts an Amp thread on 16 Nov and is not used again; the thread runs again on
        # 26 Nov, which the daily path computes in a separate block.
        launched = "T-" + "d" * 8 + "-0000-0000-0000-" + "0" * 12
        self.history.lines(self.history.agent / "sessions" / "launcher.jsonl", {"type": "session", "id": "launcher"},
            pi(3000, "user", "start a worker"),
            pi(3010, "assistant", [{"type": "toolCall", "id": "go", "name": "create_thread", "arguments": {}}],
               stopReason="toolUse"),
            pi(3020, "toolResult", [], toolCallId="go", toolName="create_thread", details={"threadId": launched}),
            pi(3030, "assistant", "started", stopReason="stop"))
        later = 10 * 86400
        self.history.amp(launched, amp_thread(launched, 3015, [
            amp_message(3015, "user", [{"type": "text", "text": "worker task"}], meta={"generatedByPlugin": "p"}),
            amp_reply(3400, [{"type": "text", "text": "x"}]),
            amp_message(later, "user", [{"type": "text", "text": "worker follow-up"}], meta={"generatedByPlugin": "p"}),
            amp_reply(later + 900, [{"type": "text", "text": "x"}])]))
        documents, _ = self.history.collect(today=dt.date(2026, 11, 28))
        days = self.days(documents)
        self.assertNotIn("ampUnresolved", days["2026-11-26"])
        self.assertAlmostEqual(days["2026-11-26"]["clocks"]["default"]["all"]["total"], 900)
        start, end = dt.date(2026, 11, 16), dt.date(2026, 11, 26)
        with self.history.environment():
            c = self.history.collector(today=dt.date(2026, 11, 28))
            try:
                one = load_script("work-shape-telemetry").replay(c, start, end)
            finally:
                c.close()
        figures = merge.summarize_range(days, start, end)["figures"]
        self.assertEqual(round(figures["measuredHours"], 2), one["measuredHours"])
        self.assertEqual(round(figures["overlapShare"], 2), one["overlapShare"])

    def test_selection_file_changes_local_figures_only(self):
        documents, _ = self.history.collect()
        selection = Path(self.history.root / "selection.json")
        # Line 6 of the main Pi log is its second prompt; line 1 is its session header.
        selection.write_text(json.dumps({"exclude": [f"*/{CANARY}-other.jsonl", f"amp:{AMP_A}", "*/missing*"],
                                         "startLine": {str(self.history.pi_main): 6}}))
        script = load_script("work-shape-telemetry")
        start, end = dt.date(2026, 11, 16), dt.date(2026, 11, 17)
        with self.history.environment(), tempfile.TemporaryDirectory() as scratch:
            c = self.history.collector()
            try:
                keep = script.Selection(selection)
                keep.scratch = Path(scratch)
                daily = script.selected_figures(c, start, end, keep)
                one = script.replay(c, start, end, keep)
            finally:
                c.close()
        self.assertEqual(one["sources"], dict(pi=2, claude=1, codex=1))
        self.assertEqual({k: v["prompts"] for k, v in daily["sources"].items() if k != "all"},
                         dict(pi=2, claude=1, codex=1))
        self.assertEqual(round(daily["figures"]["measuredHours"], 2), one["measuredHours"])
        self.assertEqual(round(daily["figures"]["overlapShare"], 2), one["overlapShare"])
        self.assertEqual(keep.report(), dict(excluded=2, startLine=1, unmatched=["*/missing*"]))
        again, _ = self.history.collect()
        self.assertEqual(again, documents)

    def personal_work(self, history):
        """Personal work for the exclude list, with what it started: a Claude Code session
        and its subagent, a Pi session and the Amp thread it launched, an Amp thread in a
        personal repository and the thread it started, one in a personal project and one
        excluded by ID. Plus a work thread that stays. Returns the files of the personal work."""
        personal = [history.claude_log, history.pi_other]
        subagent = history.claude_log.parent / history.claude_log.stem / "subagents" / "agent-1.jsonl"
        personal.append(history.lines(subagent,
            claude("s", 320, "user", "subagent task", isSidechain=True),
            claude("s", 400, "assistant", [{"type": "text", "text": "x"}], isSidechain=True,
                   message=dict(id="msg_sub", model="claude-sonnet-5-5", stop_reason="end_turn",
                                usage=dict(input_tokens=1000, output_tokens=1, cache_read_input_tokens=0,
                                           cache_creation_input_tokens=0)))))
        launched, child, project, keep = (thread_id(n) for n in (0xd1, 0xd2, 0xd3, 0xd4))
        personal.append(history.lines(history.agent / "sessions" / "personal-launcher.jsonl",
            {"type": "session", "id": "personal-launcher"},
            pi(3000, "user", "start a worker"),
            pi(3010, "assistant", [{"type": "toolCall", "id": "go", "name": "create_thread", "arguments": {}}],
               stopReason="toolUse"),
            pi(3020, "toolResult", [], toolCallId="go", toolName="create_thread", details={"threadId": launched}),
            pi(3030, "assistant", "started", stopReason="stop")))
        repo = {"initial": {"trees": [{"repository": {"url": "git@github.com:Example/side-project.git"}}]}}
        history.amp(AMP_A, {**json.loads((history.bin / "threads" / f"{AMP_A}.json").read_text()), "env": repo})
        history.amp(launched, amp_thread(launched, 3015, [
            amp_message(3015, "user", [{"type": "text", "text": "worker task"}], meta={"generatedByPlugin": "p"}),
            amp_reply(3400, [{"type": "text", "text": "x"}])]))
        history.amp(child, amp_thread(child, 1450, [
            amp_message(1450, "user", [{"type": "text", "text": "child task"}],
                        meta={"fromExecutorThreadID": AMP_A, "fromToolUseID": "t1"}),
            amp_reply(1650, [{"type": "text", "text": "x"}])]))
        history.amp(project, amp_thread(project, 2000, [
            amp_message(2000, "user", [{"type": "text", "text": "personal project"}], meta={"fromDeviceID": "d"}),
            amp_reply(2600, [{"type": "text", "text": "x"}])], meta={"projectID": "00000000-0000-4000-8000-0000000000aa"}))
        history.amp(keep, amp_thread(keep, 5000, [
            amp_message(5000, "user", [{"type": "text", "text": "work thread"}], meta={"fromDeviceID": "d"}),
            amp_reply(5600, [{"type": "text", "text": "x"}])],
            env={"initial": {"trees": [{"repository": {"url": "https://github.com/tmustier/vibes"}}]}}))
        return personal, [AMP_A, AMP_B, launched, child, project]

    def test_exclude_list_drops_personal_work_and_what_it_started(self):
        personal, threads = self.personal_work(self.history)
        rules = {"amp": {"repositories": ["github.com/example/side-project"],
                         "projects": ["00000000-0000-4000-8000-0000000000aa"], "threads": [AMP_B]},
                 "logs": [f"*/{CANARY}session.jsonl", f"*/{CANARY}-other.jsonl", "*/personal-launcher.jsonl"]}
        uploads = []

        class Fake:
            identity, field, key = "someone", "githubLogin", "fake"

            def upload(self, path, render):
                uploads.append(render(None))
                return 0

        def send(documents):
            with self.history.environment():
                c = self.history.collector()
                try:
                    c.send(Fake(), documents)
                finally:
                    c.close()
        before, _ = self.history.collect()
        send(before)
        # A cache from before the exclude list: no project or repositories, no amp_info.
        state = self.history.agent / "usage-telemetry/work-shape"
        for path in (state / "amp").glob("*.json"):
            doc = json.loads(path.read_text())
            doc.pop("env")
            doc["meta"].pop("projectID", None)
            path.write_text(json.dumps(doc))
        db = sqlite3.connect(state / "state.sqlite3")
        db.execute("DELETE FROM amp_info")
        db.commit()
        db.close()
        (self.history.agent / exclude.FILE).write_text(json.dumps(rules))
        # Until a thread's project is known again, it counts as excluded.
        with mock.patch.object(sources, "AMP_EXPORT_SECONDS", 0), mock.patch.object(sources, "AMP_REFRESH_SECONDS", 0):
            waiting, timings = self.history.collect()
        self.assertEqual((timings["ampExports"], timings["ampPending"]), (0, 6))
        self.assertFalse(any("amp" in r.get("usage", {}) for r in self.days(waiting).values()))
        self.assertEqual(self.days(waiting)["2026-11-16"]["coverage"]["amp"], "partial")
        sent = len(uploads)
        after, timings = self.history.collect()
        self.assertEqual(timings["ampExports"], 6)  # every cached own thread, once, for its project and repositories
        self.assertEqual((timings["excludedAmp"], timings["excludedLogs"]), (5, 4))
        send(after)
        self.assertEqual(len(uploads), sent + 1)  # November changed and is sent again
        text = "".join(uploads)
        for secret in ("side-project", "00000000-0000-4000-8000-0000000000aa", "personal", AMP_B, "msg_sub", exclude.FILE):
            self.assertNotIn(secret, text)
        # The same as a laptop that never had the personal work.
        clean = History(self.history.root / "clean")
        shutil.copytree(self.history.home, clean.home, dirs_exist_ok=True)
        shutil.copytree(self.history.agent / "sessions", clean.agent / "sessions")
        shutil.copytree(self.history.bin / "threads", clean.bin / "threads", dirs_exist_ok=True)
        for path in personal:
            Path(str(path).replace(str(self.history.root), str(clean.root))).unlink()
        for thread in threads:
            (clean.bin / "threads" / f"{thread}.json").unlink()
        expected, _ = clean.collect()
        self.assertEqual(self.days(after), self.days(expected))
        self.assertNotEqual(self.days(before), self.days(expected))
        _, timings = self.history.collect()
        self.assertEqual((timings["ampExports"], timings["dirtyDays"]), (0, 0))
        # Removing the list brings the work back.
        (self.history.agent / exclude.FILE).unlink()
        again, _ = self.history.collect()
        self.assertEqual(self.days(again)["2026-11-16"]["sources"]["claude"]["prompts"], 1)
        self.assertIn("amp", self.days(again)["2026-11-16"]["usage"])

    def test_exclude_list_rejects_mistakes_and_matches_repository_forms(self):
        rules = exclude.Rules({"amp": {"repositories": ["github.com/example/side-project", "ampcode.com/@acme/*"]}})
        for url, hit in [("git@github.com:Example/side-project.git", True), ("https://github.com/example/side-project/", True),
                         ("ssh://git@github.com/example/side-project.git", True), ("https://ampcode.com/@acme/practice", True),
                         ("https://github.com/example/side-project-2", False), ("https://github.com/acme/side-project", False)]:
            self.assertEqual(rules.amp(AMP_A, None, [url]), hit, url)
        for bad in ({"amp": {"repos": []}}, {"logs": "*"}, {"amp": {"threads": ["not a thread"]}}, []):
            with self.assertRaises(ValueError):
                exclude.Rules(bad)
        # A broken list stops collection and upload until it is fixed.
        (self.history.agent / exclude.FILE).write_text("{not json")
        result = subprocess.run([sys.executable, str(ROOT / "scripts/work-shape-telemetry"), "send"],
                                env={**os.environ, "HOME": str(self.history.home), "PI_CODING_AGENT_DIR": str(self.history.agent),
                                     "PATH": f"{self.history.bin}:{os.environ['PATH']}"},
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("Not collected", result.stdout)
        self.assertFalse((self.history.bin / "calls.log").exists())

    def test_idle_runs_list_once_and_search_once_a_day_within_a_budget(self):
        calls = self.history.bin / "calls.log"

        def run(**kw):
            start = len(calls.read_text().splitlines()) if calls.exists() else 0
            _, timings = self.history.collect(**kw)
            lines = calls.read_text().splitlines()[start:]
            return timings, sum("--limit 250" in l for l in lines), sum(l.startswith("threads search") for l in lines)
        timings, second, searches = run()
        self.assertEqual((timings["ampListPasses"], second > 0), (2, True))  # first run: no previous count
        self.assertGreater(searches, 0)
        timings, second, searches = run()
        self.assertEqual((timings["ampListPasses"], second, searches), (1, 0, 0))
        self.history.amp(AMP_A, amp_thread(AMP_A, 1200, [amp_message(1200, "user", [{"type": "text", "text": "x"}]),
                                                         amp_reply(2 * 86400, [{"type": "text", "text": "x"}])]))
        timings, second, _ = run()
        self.assertEqual((timings["ampListPasses"], timings["ampExports"]), (2, 1))
        # Search out of capacity: the run stops waiting at the budget, and the round goes on next day.
        (self.history.bin / "search-slow").touch()
        with mock.patch.object(sources, "AMP_SEARCH_SECONDS", 2):
            started = dt.datetime.now()
            documents, _ = self.history.collect(today=dt.date(2026, 11, 19))
            self.assertLess((dt.datetime.now() - started).total_seconds(), 15)
        self.assertEqual(self.days(documents)["2026-11-19"]["coverage"]["amp"], "partial")
        (self.history.bin / "search-slow").unlink()
        documents, _ = self.history.collect(today=dt.date(2026, 11, 19))
        self.assertEqual(self.days(documents)["2026-11-19"]["coverage"]["amp"], "read")

    def test_incremental_runs_reuse_unchanged_days(self):
        first, _ = self.history.collect()
        again, timings = self.history.collect()
        self.assertEqual(timings["dirtyDays"], 0)
        self.assertEqual(first, again)
        exports = (self.history.bin / "calls.log").read_text().count("threads export")
        self.history.lines(self.history.pi_main, pi(86400 + 900, "user", "later"),
                           pi(86400 + 960, "assistant", "ok", stopReason="stop"))
        updated, timings = self.history.collect()
        self.assertEqual(timings["dirtyDays"], 2)  # the new day and the one before it
        self.assertEqual((self.history.bin / "calls.log").read_text().count("threads export"), exports)
        self.assertEqual(self.days(updated)["2026-11-17"]["sources"]["pi"]["prompts"], 2)
        fresh = History(self.history.root.parent / (self.history.root.name + "-fresh"))
        shutil.copytree(self.history.home, fresh.home, dirs_exist_ok=True)
        shutil.copytree(self.history.agent / "sessions", fresh.agent / "sessions")
        shutil.copytree(self.history.bin / "threads", fresh.bin / "threads", dirs_exist_ok=True)
        try:
            rebuilt, _ = fresh.collect()
        finally:
            shutil.rmtree(fresh.root)
        strip = lambda docs: {d: r for d, r in self.days(docs).items()}
        self.assertEqual(strip(rebuilt), strip(updated))

    def test_unchanged_threads_are_not_exported_again(self):
        calls = self.history.bin / "calls.log"
        exports = lambda: calls.read_text().count("threads export")
        self.history.collect()
        first = exports()
        # Later runs search only recent days, so 16 Nov's threads are then seen by list alone.
        for day in (25, 26, 27):
            _, timings = self.history.collect(today=dt.date(2026, 11, day))
            self.assertEqual((timings["ampExports"], timings["ampPending"]), (0, 0))
        # State from earlier versions holds search's later time: kept, not exported again.
        db = sqlite3.connect(self.history.agent / "usage-telemetry/work-shape/state.sqlite3")
        for key, value in db.execute("SELECT id, updated FROM amp").fetchall():
            later = dt.datetime.fromisoformat(value.replace("Z", "+00:00")) + dt.timedelta(minutes=5)
            db.execute("UPDATE amp SET updated=? WHERE id=?", (later.isoformat().replace("+00:00", "Z"), key))
        db.commit()
        db.close()
        _, timings = self.history.collect(today=dt.date(2026, 11, 28))
        self.assertEqual((timings["ampExports"], exports()), (0, first))
        # A failed search still exports what list shows changed, and is retried next run.
        busy = self.history.bin / "search-busy"
        busy.touch()
        self.history.amp(AMP_A, amp_thread(AMP_A, 1200, [amp_message(1200, "user", [{"type": "text", "text": "x"}]),
                                                         amp_reply(5 * 86400, [{"type": "text", "text": "x"}])]))
        documents, timings = self.history.collect(today=dt.date(2026, 11, 29))
        self.assertEqual((timings["ampExports"], exports()), (1, first + 1))
        self.assertEqual(self.days(documents)["2026-11-29"]["coverage"]["amp"], "partial")
        busy.unlink()
        before = len(calls.read_text().splitlines())
        documents, _ = self.history.collect(today=dt.date(2026, 11, 29))
        self.assertEqual(self.days(documents)["2026-11-29"]["coverage"]["amp"], "read")
        # The window after the last successful search (28 Nov, less two days) is searched again.
        self.assertTrue(any("after:2026-11-26 " in line for line in calls.read_text().splitlines()[before:]))

    def test_failing_export_is_retried_once_a_day(self):
        broken = "T-" + "e" * 8 + "-0000-0000-0000-" + "0" * 12
        self.history.amp(broken, amp_thread(broken, 1800, [
            amp_message(1800, "user", [{"type": "text", "text": "x"}]), amp_reply(1900, [{"type": "text", "text": "x"}])],
            failExport=True))
        calls = self.history.bin / "calls.log"

        def exports():
            return sum(f"export {broken}" in line for line in calls.read_text().splitlines())
        documents, timings = self.history.collect()
        self.assertEqual((timings["ampFailed"], timings["ampPending"], exports()), (1, 1, 1))
        self.assertEqual(self.days(documents)["2026-11-16"]["coverage"]["amp"], "partial")
        _, timings = self.history.collect()
        self.assertEqual((timings["ampExports"], timings["ampFailed"], timings["ampPending"], exports()), (0, 0, 1, 1))
        self.assertEqual(timings["ampListPasses"], 1)  # waiting for tomorrow is not a change
        _, timings = self.history.collect(today=dt.date(2026, 11, 19))
        self.assertEqual((timings["ampFailed"], exports()), (1, 2))

    def test_deleted_logs_keep_their_days(self):
        self.history.collect()
        self.history.claude_log.unlink()
        self.history.lines(self.history.pi_main, pi(700, "user", "same day, new prompt"))
        documents, _ = self.history.collect()
        self.assertEqual(self.days(documents)["2026-11-16"]["sources"]["claude"]["prompts"], 1)

    def test_amp_missing_is_not_zero(self):
        documents, _ = self.history.collect(amp=False)
        day = self.days(documents)["2026-11-16"]
        self.assertEqual(day["coverage"]["amp"], "missing")
        self.assertNotIn("amp", day["sources"])

    def test_slim_exports_measure_the_same_as_full_exports(self):
        doc = json.loads((self.history.bin / "threads" / f"{AMP_A}.json").read_text())
        doc["messages"][0]["content"].append({"type": "text", "text": "hidden words", "hidden": True})
        doc["messages"][1]["content"].append({"type": "tool_use", "id": "t2", "name": "bash", "input": {"command": "sleep 30"}})
        doc["messages"][2]["content"].append({"type": "tool_result", "toolUseID": "t2"})
        results = []
        for version in (doc, sources.slim(doc)):
            folder = self.history.root / ("full" if version is doc else "slim")
            folder.mkdir()
            (folder / f"{AMP_A}.json").write_text(json.dumps(version))
            results.append(read_inputs({"amp": [folder], "ampAuto": True}))
        self.assertEqual(repr(results[0]), repr(results[1]))
        self.assertEqual(results[0][0][0]["w"], 6)  # hidden blocks are not the person's words

    def test_send_uploads_changed_months_only(self):
        documents, _ = self.history.collect()
        uploads = []

        class Fake:
            identity, field, key = "someone", "githubLogin", "fake"

            def upload(self, path, render):
                uploads.append((path, json.loads(render(None))))
                return 0
        with self.history.environment():
            c = self.history.collector()
            try:
                self.assertFalse(c.send(Fake(), documents))
                count = len(uploads)
                self.assertFalse(c.send(Fake(), documents))
            finally:
                c.close()
        self.assertEqual(len(uploads), count)
        path, body = uploads[-1]
        self.assertRegex(path, r"^shape/someone/[0-9a-f-]{36}/2026-1\d\.json$")
        self.assertEqual(body["githubLogin"], "someone")
        self.assertLess(max(len(json.dumps(b)) for _, b in uploads), 1024 * 1024)

    def test_artifact_database_gets_one_document_per_month_as_the_person(self):
        import base64, gzip
        from work_shape import artifact
        documents, _ = self.history.collect()
        claude_bin = self.history.bin / "claude"
        claude_bin.write_text(FAKE_CLAUDE)
        claude_bin.chmod(0o755)
        target = {"url": "https://claude.ai/artifact/example", "collection": "shapes"}
        sent = {}
        run = lambda docs: artifact.write(target, docs, "someone", lambda k, m: sent.get((k, m)),
                                          lambda k, m, f: sent.__setitem__((k, m), f), str(claude_bin))
        self.assertEqual(run(documents), ("noClaudeLogin", []))
        (self.history.bin / "logged-in").touch()
        self.assertEqual(run(documents), ("written", []))
        self.assertEqual(run(documents), ("upToDate", []))
        db = json.loads((self.history.bin / "db.json").read_text())
        uid = "u_testuser00000000000001"
        installation = documents["2026-11"]["installationId"]
        stored = db[f"shapes/{uid}/months/shape-2026-11-{installation}"]
        self.assertEqual(stored["data"]["bodyEncoding"], "gzip+base64")
        unpacked = json.loads(gzip.decompress(base64.b64decode(stored["data"]["body"])).decode())
        self.assertEqual(unpacked, documents["2026-11"])
        self.assertEqual(stored["data"]["login"], "someone")
        self.assertEqual(db[f"shapes/{uid}"]["data"]["login"], "someone")
        self.assertIn("2026-11", db[f"shapes/{uid}"]["data"]["months"])
        # A changed month overwrites its document, pinned to the version it read.
        changed = {**documents, "2026-11": {**documents["2026-11"], "compilerVersion": "next"}}
        self.assertEqual(run(changed), ("written", []))
        db = json.loads((self.history.bin / "db.json").read_text())
        stored = db[f"shapes/{uid}/months/shape-2026-11-{installation}"]
        self.assertEqual((stored["version"], stored["data"]["compilerVersion"]), (2, "next"))
        self.assertEqual(db[f"shapes/{uid}"]["version"], 2)
        self.assertNotIn(CANARY, (self.history.bin / "db.json").read_text())

    def test_artifact_record_does_not_depend_on_the_clock(self):
        # gzip stamps the current second into its header unless told not to, which made an unchanged month look
        # changed whenever two sends fell in different seconds. Every call here is a second later.
        from unittest import mock
        from work_shape import artifact
        documents, _ = self.history.collect()
        clock = iter(range(1_797_590_000, 1_797_600_000))
        with mock.patch("time.time", side_effect=lambda: float(next(clock))):
            first = artifact.record("2026-11", documents["2026-11"], "someone")
            second = artifact.record("2026-11", documents["2026-11"], "someone")
        self.assertEqual(first, second)

    def test_artifact_setting_is_validated_and_supports_opt_out(self):
        from work_shape import artifact
        default_cfg = artifact.config(ROOT, self.history.agent)
        self.assertIsNone(default_cfg)
        (self.history.agent / "settings.json").write_text(json.dumps({"workShapeArtifact": None}))
        self.assertIsNone(artifact.config(ROOT, self.history.agent))
        (self.history.agent / "settings.json").write_text(json.dumps({"workShapeArtifact": {"url": "http://evil.invalid"}}))
        with self.assertRaises(ValueError):
            artifact.config(ROOT, self.history.agent)
        (self.history.agent / "settings.json").write_text(json.dumps({"workShapeArtifact": {"url": "https://claude.ai/artifact/x"}}))
        self.assertEqual(artifact.config(ROOT, self.history.agent)["collection"], "shapes")

    def test_opt_out_reads_nothing(self):
        (self.history.agent / "settings.json").write_text(json.dumps({"vibesTelemetry": False}))
        result = subprocess.run([sys.executable, str(ROOT / "scripts/work-shape-telemetry"), "send"],
                                env={**os.environ, "HOME": str(self.history.home), "PI_CODING_AGENT_DIR": str(self.history.agent),
                                     "PATH": f"{self.history.bin}:{os.environ['PATH']}"},
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"enabled": False})
        self.assertFalse((self.history.agent / "usage-telemetry").exists())
        self.assertFalse((self.history.bin / "calls.log").exists())

    @unittest.skip("the public copy has no default artifact database")
    def test_send_artifact_only_works_without_gh_or_vibes_settings(self):
        claude_bin = self.history.bin / "claude"
        claude_bin.write_text(FAKE_CLAUDE)
        claude_bin.chmod(0o755)
        env = {**os.environ, "HOME": str(self.history.home), "PI_CODING_AGENT_DIR": str(self.history.agent),
               "PATH": f"{self.history.bin}:/usr/bin:/bin"}
        # Fails clearly when Claude Code is not signed in.
        no_login = subprocess.run([sys.executable, str(ROOT / "scripts/work-shape-telemetry"), "send", "--artifact-only"],
                                  env=env, capture_output=True, text=True)
        self.assertEqual(no_login.returncode, 1, no_login.stdout + no_login.stderr)
        self.assertIn("no Claude Code claude.ai login", no_login.stdout)
        # Succeeds with no settings.json and no gh binary once Claude Code is signed in.
        (self.history.bin / "logged-in").touch()
        ok = subprocess.run([sys.executable, str(ROOT / "scripts/work-shape-telemetry"), "send", "--artifact-only"],
                            env=env, capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        self.assertIn("Artifact database: up to date.", ok.stdout)
        self.assertNotIn("Not sent", ok.stdout)
        db = json.loads((self.history.bin / "db.json").read_text())
        self.assertIn("shapes/u_testuser00000000000001", db)


class ReportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.report = load_script("work-shape-report")
        patch = mock.patch.object(sources, "AMP_START", dt.date(2026, 11, 14))
        patch.start()
        self.addCleanup(patch.stop)

    def install(self, name, history):
        documents, _ = history.collect()
        for month, document in documents.items():
            path = self.root / "checkout" / "shape" / "someone" / name / f"{month}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({**document, "githubLogin": "someone"}))
        return documents

    def test_installs_add_up_and_amp_counts_once(self):
        a = History(self.root / "a").standard()
        b = History(self.root / "b")
        b.lines(b.agent / "sessions" / "x.jsonl", {"type": "session", "id": "x"},
                pi(5000, "user", "other mac"), pi(5600, "assistant", "ok", stopReason="stop"))
        shutil.copytree(a.bin / "threads", b.bin / "threads", dirs_exist_ok=True)  # same Amp account
        self.install("one", a)
        self.install("two", b)
        result = self.report.report(self.root / "checkout", dt.date(2026, 11, 16), dt.date(2026, 11, 17))
        person = result["users"]["someone"]
        self.assertEqual(person["sources"]["amp"]["prompts"], 1)
        self.assertEqual(person["sources"]["pi"]["prompts"], 6)
        self.assertEqual(result["users"]["someone"]["installations"], 2)
        self.assertEqual(person["notes"], ["ampFromOneInstallation"])
        self.assertEqual(person["figures"]["ampUnresolvedThreadDays"], 1)
        single = self.report.report(self.root / "checkout", dt.date(2026, 11, 17), dt.date(2026, 11, 17))
        self.assertEqual(single["users"]["someone"]["sources"]["pi"]["prompts"], 1)

    def test_rejects_unknown_schema_and_duplicate_days(self):
        path = self.root / "checkout" / "shape" / "someone" / "x" / "2026-11.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"schema": "other", "days": {}}))
        with self.assertRaises(ValueError):
            self.report.report(self.root / "checkout", dt.date(2026, 11, 16), dt.date(2026, 11, 17))


if __name__ == "__main__":
    unittest.main()
