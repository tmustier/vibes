"""Second destination: the Agent work patterns artifact's shared database, written as the person.

Uses Claude Code's ArtifactData tool through `claude mcp serve`, so the write runs with the
person's own claude.ai login and the artifact's own access rules. Off until `workShapeArtifact`
is set (personal settings.json first, then settings.template.json). Without a Claude Code login
the write is skipped and recorded, never retried as an upload failure.

One database document per installation and month: {schema, month, installationId, login,
compilerVersion, body}, where body is the month's upload document as a JSON string, so its
nested lists and day keys need no database-specific shape. See docs/usage-telemetry.md.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import threading

# agent-default (not a user rule): 2026-12-15. The database's per-user collection.
DEFAULT_COLLECTION = "data/users/me"
# agent-default (not a user rule): 2026-12-15. Leave room under the 1 MiB document and batch caps.
MAX_DOCUMENT = 900 * 1024
TIMEOUT = 120  # agent-default (not a user rule): 2026-12-15. One MCP call.
SEGMENT = re.compile(r"[A-Za-z0-9_.~:@+-]+")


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
        raise ValueError("workShapeArtifact.collection must be a collection path such as data/users/me")
    return {"url": url, "collection": collection}


def record(month, document, login):
    body = json.dumps(document, sort_keys=True, separators=(",", ":"), allow_nan=False)
    data = {"schema": document["schema"], "month": month, "installationId": document["installationId"],
            "login": login, "compilerVersion": document.get("compilerVersion"), "body": body}
    if len(json.dumps(data).encode()) > MAX_DOCUMENT:
        raise ValueError(f"work-shape month {month} is too large for one database document")
    return data


def doc_id(month, installation):
    return f"shape-{month}-{installation}"


class Unavailable(RuntimeError):
    """No Claude Code, or no claude.ai login: skip, do not retry hourly."""


class Mcp:
    """A minimal stdio MCP client for `claude mcp serve`."""

    def __init__(self, binary=None):
        binary = binary or shutil.which("claude")
        if not binary:
            raise Unavailable("Claude Code is not installed")
        self.process = subprocess.Popen([binary, "mcp", "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True)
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

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()


def version_of(text):
    """The document version from a read_db get result, or None when the document is absent."""
    try:
        found = json.loads(text)
    except ValueError:
        found = None
    stack = [found]
    while stack:
        value = stack.pop()
        if isinstance(value, dict):
            if "version" in value and isinstance(value["version"], (str, int)):
                return value["version"]
            stack.extend(value.values())
        elif isinstance(value, list):
            stack.extend(value)
    match = re.search(r'"?version"?\s*[:=]\s*"?([A-Za-z0-9_.:-]+)', text)
    return match[1] if match else None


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
        for month, data, key, fingerprint in pending:
            name = doc_id(month, data["installationId"])
            base = {"url": target["url"], "collection": target["collection"], "doc_id": name}
            error, text = client.tool({"action": "read_db", "db_op": "get", **base})
            current = None if error else version_of(text)
            arguments = {"action": "write_db", "db_op": "set", **base, "data": data}
            if current is not None:
                arguments["if_version"] = current
            error, _ = client.tool(arguments)
            if error:
                failed.append(month)
            else:
                mark(key, month, fingerprint)
                written.add(month)
    except (RuntimeError, ValueError, OSError):
        failed.extend(m for m, *_ in pending if m not in written)
    finally:
        client.close()
    return "written", sorted(set(failed))
