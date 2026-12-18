"""Second destination: the Agent work patterns artifact's shared database, written as the person.

Uses Claude Code's ArtifactData tool through `claude mcp serve` (with CLAUDE_CODE_ARTIFACT=1),
so the write runs with the person's own claude.ai login and the artifact's own access rules.
Configured by `workShapeArtifact` (personal settings.json first, then settings.template.json;
set to null in personal settings.json to opt out). Without a Claude Code login the write is
skipped and recorded, never retried as an upload failure.

Under a shared `{self}` prefix collection such as `shapes`:
- Monthly documents live at `shapes/<uid>/months/shape-<YYYY-MM>-<installationId>` with
  gzip+base64 `body` so large months stay well below the 256 KiB per-document cap.
- One index document at `shapes/<uid>` lists the person's login, months and updatedAt so the
  page discovers every contributor without prior knowledge of their user ID.
See docs/usage-telemetry.md.
"""
from __future__ import annotations

import base64
import datetime as dt
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading

# agent-default (not a user rule): 2026-12-18. Shared-read, self-write prefix collection (`shapes/{self}`).
DEFAULT_COLLECTION = "shapes"
# agent-default (not a user rule): 2026-12-18. Headroom under Claude Artifact DB's 256 KiB document cap.
MAX_DOCUMENT = 220 * 1024
TIMEOUT = 120  # agent-default (not a user rule): 2026-12-15. One MCP call.
SEGMENT = re.compile(r"[A-Za-z0-9_.~:@+-]+")
UID = re.compile(r"^u_[A-Za-z0-9_-]{8,64}$")


def config(root: Path, agent: Path):
    """None when off; otherwise {"url", "collection"}. Raises ValueError on a malformed setting."""
    def read(path):
        return json.loads(path.read_text()) if path.is_file() else {}
    personal = read(agent / "settings.json")
    value = personal["workShapeArtifact"] if "workShapeArtifact" in personal else read(
        root / "settings.template.json").get("workShapeArtifact")
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {"url", "collection"}:
        raise ValueError("workShapeArtifact must be null or {url, collection}")
    url, collection = value.get("url"), value.get("collection", DEFAULT_COLLECTION)
    if not isinstance(url, str) or not re.fullmatch(r"https://claude\.ai/[A-Za-z0-9/_.-]+", url):
        raise ValueError("workShapeArtifact.url must be the artifact's https://claude.ai/ link")
    parts = collection.split("/") if isinstance(collection, str) else []
    if not parts or len(parts) % 2 == 0 or len(parts) > 15 or not all(SEGMENT.fullmatch(p) and p not in (".", "..") for p in parts):
        raise ValueError("workShapeArtifact.collection must be a collection path such as shapes")
    return {"url": url, "collection": collection}


def record(month, document, login):
    raw = json.dumps(document, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    # mtime=0: gzip otherwise stamps the current second into the header, so an unchanged month would get a new
    # fingerprint every second and be rewritten on every send.
    body = base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode("ascii")
    data = {"schema": document["schema"], "month": month, "installationId": document["installationId"],
            "login": login, "compilerVersion": document.get("compilerVersion"),
            "bodyEncoding": "gzip+base64", "body": body}
    if len(json.dumps(data, separators=(",", ":")).encode()) > MAX_DOCUMENT:
        raise ValueError(f"work-shape month {month} is too large for one database document")
    return data


def doc_id(month, installation):
    return f"shape-{month}-{installation}"


class Unavailable(RuntimeError):
    """No Claude Code, or no claude.ai login: skip, do not retry hourly."""


class Mcp:
    """A minimal stdio MCP client for `claude mcp serve` with artifact tools enabled."""

    def __init__(self, binary=None):
        binary = binary or shutil.which("claude")
        if not binary:
            raise Unavailable("Claude Code is not installed")
        env = dict(os.environ)
        # Match lib/claude-artifacts/extension.ts: Bun cannot verify claude.ai with Node's --use-openssl-ca,
        # and Claude Code only exposes ArtifactData over MCP when CLAUDE_CODE_ARTIFACT=1.
        opts = [o for o in env.get("NODE_OPTIONS", "").split() if o and o != "--use-openssl-ca"]
        if opts:
            env["NODE_OPTIONS"] = " ".join(opts)
        else:
            env.pop("NODE_OPTIONS", None)
        env["CLAUDE_CODE_ARTIFACT"] = "1"
        self.process = subprocess.Popen([binary, "mcp", "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True, env=env)
        self.next = 0
        self.call("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                 "clientInfo": {"name": "vibes-work-shape", "version": "1"}})
        self.notify("notifications/initialized")
        tools = {t.get("name") for t in self.call("tools/list", {}).get("tools", [])}
        if "ArtifactData" not in tools:
            self.close()
            raise Unavailable("Claude Code has no claude.ai login with artifact access")

    def notify(self, method):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "method": method}) + "\n")
        self.process.stdin.flush()

    def call(self, method, params):
        self.next += 1
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.next, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        timer = threading.Timer(TIMEOUT, self.process.kill)
        timer.start()
        try:
            while True:
                line = self.process.stdout.readline()
                if not line:
                    raise RuntimeError("claude mcp serve stopped")
                message = json.loads(line)
                if message.get("id") == self.next:
                    break
        finally:
            timer.cancel()
        if "error" in message:
            raise RuntimeError("MCP error " + str(message["error"].get("code")))
        return message.get("result") or {}

    def tool(self, arguments):
        result = self.call("tools/call", {"name": "ArtifactData", "arguments": arguments})
        text = "\n".join(b.get("text", "") for b in result.get("content", []) if isinstance(b, dict))
        return bool(result.get("isError")), text

    def me_id(self, url):
        error, text = self.tool({"action": "list", "url": url, "collection": "data/users/me"})
        if error:
            raise Unavailable("Claude Code has no claude.ai login with artifact access")
        uid = field_of(text, "me_id")
        if not isinstance(uid, str) or not UID.fullmatch(uid):
            raise Unavailable("Could not determine claude.ai user ID for artifact database")
        return uid

    def close(self):
        try:
            self.process.stdin.close()
        except OSError:
            pass
        try:
            self.process.terminate()
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        try:
            self.process.stdout.close()
        except OSError:
            pass


def field_of(text, key):
    """Extract a named JSON field recursively from an ArtifactData text response."""
    try:
        found = json.loads(text)
    except ValueError:
        return None
    stack = [found]
    while stack:
        value = stack.pop()
        if isinstance(value, dict):
            if key in value:
                return value[key]
            stack.extend(value.values())
        elif isinstance(value, list):
            stack.extend(value)
    return None


def version_of(text):
    """The integer document version from an ArtifactData get result, or None when absent."""
    val = field_of(text, "version")
    if isinstance(val, int) and not isinstance(val, bool) and val >= 1:
        return val
    if isinstance(val, str) and val.isdigit() and int(val) >= 1:
        return int(val)
    match = re.search(r'"?version"?\s*[:=]\s*(\d+)', text)
    return int(match[1]) if match and int(match[1]) >= 1 else None


def _upsert(client, url, collection, name, data):
    base = {"url": url, "collection": collection, "doc_id": name}
    error, text = client.tool({"action": "get", **base})
    current = None if error else version_of(text)
    arguments = {"action": "set", **base, "data": data}
    if current is not None:
        arguments["if_version"] = current
    error, _ = client.tool(arguments)
    return not error


def write(target, documents, login, sent, mark, binary=None):
    """Write changed months. sent(key) -> fingerprint or None; mark(key, fingerprint).
    Returns (status, failed months): status is "written", "upToDate" or "noClaudeLogin"."""
    pending = []
    for month, document in sorted(documents.items()):
        data = record(month, document, login)
        fingerprint = hashlib.sha256(json.dumps([target, data], sort_keys=True).encode()).hexdigest()
        key = "artifact:" + hashlib.sha256(json.dumps(target, sort_keys=True).encode()).hexdigest()[:16]
        if sent(key, month) != fingerprint:
            pending.append((month, data, key, fingerprint))
    if not pending:
        return "upToDate", []
    try:
        client = Mcp(binary)
    except Unavailable:
        return "noClaudeLogin", []
    failed, written = [], set()
    try:
        col = target["collection"]
        if "/" in col:
            months_col, index_target = col, None
        else:
            uid = client.me_id(target["url"])
            months_col, index_target = f"{col}/{uid}/months", (col, uid)
        for month, data, key, fingerprint in pending:
            name = doc_id(month, data["installationId"])
            if _upsert(client, target["url"], months_col, name, data):
                mark(key, month, fingerprint)
                written.add(month)
            else:
                failed.append(month)
        if index_target and written:
            idx_col, idx_uid = index_target
            sample = next(iter(documents.values()))
            index_data = {
                "schema": sample["schema"],
                "login": login,
                "months": sorted(documents),
                "updatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            if not _upsert(client, target["url"], idx_col, idx_uid, index_data):
                failed.append("index")
    except Unavailable:
        return "noClaudeLogin", []
    except (RuntimeError, ValueError, OSError):
        failed.extend(m for m, *_ in pending if m not in written)
    finally:
        client.close()
    return "written", sorted(set(failed))
