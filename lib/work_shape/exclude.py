"""The local exclude list: personal work that work-shape telemetry leaves out. Never uploaded.

<agent>/work-shape-exclude.json:

  {"amp": {"repositories": [url or glob, ...], "projects": [project ID, ...], "threads": [thread ID, ...]},
   "logs": [glob, ...]}

Every key is optional. Repository URLs match a thread's repositories without scheme, user,
".git" or case, so "github.com/me/notes" matches "git@github.com:Me/notes.git"; globs work.
Log globs match a local log's full path as replay --select's do (fnmatch, "*" also matches "/",
"~" expanded). The collector also drops what excluded work started (see Collector.excluded).
"""
from __future__ import annotations

import fnmatch
import json
import os
from pathlib import Path
import re

FILE = "work-shape-exclude.json"
_THREAD = re.compile(r"T-[0-9a-fA-F-]{36}")


def repository(url):
    """A comparable form of a repository URL: host/path, lower case."""
    value = url.strip().lower()
    value = re.sub(r"^[a-z+]+://", "", value)
    value = re.sub(r"^[^@/]+@", "", value)
    value = re.sub(r"^([^/:]+):(?!\d+/)", r"\1/", value)  # scp form, git@host:owner/repo
    value = value.rstrip("/")
    return value[:-4] if value.endswith(".git") else value


def thread(value):
    return "T-" + value[2:].lower()


class Rules:
    def __init__(self, value):
        if not isinstance(value, dict) or value.keys() - {"amp", "logs"}:
            raise ValueError("it has only amp and logs")
        amp = value.get("amp", {})
        if not isinstance(amp, dict) or amp.keys() - {"repositories", "projects", "threads"}:
            raise ValueError("amp has only repositories, projects and threads")
        lists = {"logs": value.get("logs", []), **{k: amp.get(k, []) for k in ("repositories", "projects", "threads")}}
        for name, items in lists.items():
            if not isinstance(items, list) or not all(isinstance(i, str) and i.strip() for i in items):
                raise ValueError(f"{name} is a list of strings")
        threads = set()
        for item in lists["threads"]:
            match = _THREAD.search(item)
            if not match:
                raise ValueError(f"not an Amp thread ID: {item}")
            threads.add(thread(match.group(0)))
        self.logs = [os.path.expanduser(g) for g in lists["logs"]]
        self.repositories = [repository(r) for r in lists["repositories"]]
        self.projects = {p.strip().lower() for p in lists["projects"]}
        self.threads = threads

    @property
    def scoped(self):
        """Whether a thread's repositories and project decide anything."""
        return bool(self.repositories or self.projects)

    def log(self, path):
        return any(fnmatch.fnmatchcase(path, g) for g in self.logs)

    def amp(self, key, project, repositories):
        return (thread(key) in self.threads or (project or "").lower() in self.projects
                or any(fnmatch.fnmatchcase(repository(r), g) for r in repositories for g in self.repositories))


def load(agent: Path):
    """Rules from <agent>/work-shape-exclude.json, or None without the file. Raises ValueError
    for a file that does not parse, so nothing is collected or sent while it is wrong."""
    path = agent / FILE
    if not path.is_file():
        return None
    try:
        return Rules(json.loads(path.read_text()))
    except (OSError, ValueError) as error:
        raise ValueError(f"{path}: {error}") from None
