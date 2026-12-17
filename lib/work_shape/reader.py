"""Local-only read_inputs(spec) -> (prompts, main, workers), for person 'self'.

spec maps keys to lists of explicit local files or directories. Directories include
*.jsonl recursively (exceptions below); files never imply sibling reads.
  pi         Pi session JSONL. Include workers under <parent stem>/ with a
             matching parentSession header. Standalone forks are main sessions.
  claude     Claude Code JSONL (workers from parent Agent/Task results).
  desktop    Same schema, labeled desktop; takes precedence over claude.
  chat       claude.ai conversations.json array; dated human messages only.
  chatgpt    ChatGPT conversations.json or conversations-NNN.json arrays.
             Count dated, visible user text across branches. No reply timing.
  amp        Native JSON from amp threads export, one file per thread. A folder
             selects *.json directly inside it. Include your own workers.
  ampParents Optional local {child_thread_id: parent_thread_id} for links not
             already recorded in the exports or Pi create_thread results.
  ampJobs    Reviewed job IDs. Include with descendants only in the automation view.
  ampMain    Explicitly reviewed direct thread IDs. Without evidence, a thread
             is unresolved, never automatically treated as a human prompt.
  ampExpected  IDs approved for export. This alone never verifies discovery.
  ampUsage   Optional path to your study check JSON or independent usage CSV.
  ampLaunchLogs  Optional Pi files or directories used for launch evidence
             only. They do not add prompts to the sample.
  piJobs     Separate paths for reviewed unattended Pi runs, not personal projects.
  codex      Interactive rollouts: completed UserMessage items or legacy
             user_message events. Include *.jsonl.zst with Python 3.14 or later.
             Excludes exec jobs and subagent sessions.
  cowork, antigravity, other    Normalized JSONL only, not native exports.
  normalized                   Same, with required h (any of the above harnesses).

Normalized: one metadata-only object per human prompt, e.g.
{"h":"cowork","session":"a","timestamp":"2026-11-16T01:00:00Z","words":4}
Optional: link (bool), delegate (nonnegative count), model (string), intervals
([[start,end], ...] of recorded execution intervals, not gaps between messages).
Use ISO timestamps (naive = UTC). For equal timestamps in one session, add
ordinal (unique nonnegative integer per submission). No inferred intervals.

Output is in seconds since Nov 16 2026 UTC, before Dec 8 exclusive. Count recorded
turns starting in the window, using in-window events regardless of length.
Amp times are elapsed, not CPU activity. No timing from chat or missing evidence. Missing link/tool observations set linkKnown/toolsKnown false. Human
filtering and dedup are heuristic: native event IDs, or matching timestamps and
content, plus identical whitespace-normalized human text at the same timestamp across Claude
sources (prefer local). Use normalized only for otherwise uncovered activity.
Invalid JSON or normalized schema raises ValueError. No transcript text returned.
"""
from .turns import _TurnLinks

import datetime as dt
import hashlib
import json
import os
import re
from collections import Counter, defaultdict
from pathlib import Path


_INPUT_ZERO = dt.datetime(2026, 11, 16, tzinfo=dt.timezone.utc)
_INPUT_LIMIT = 22 * 86400
_INPUT_KEYS = ('desktop', 'claude', 'chat', 'chatgpt', 'pi', 'codex', 'cowork', 'antigravity', 'other')
_FILE_BLOCK = re.compile(r'<(file|skill) name=.*?</\1>\s*', re.S)
_MACHINE = re.compile(
    r'^(?:<[/!\w]|\[pinet\]|\[Orca:|::|/\w+(?:$|\s)|Task notification|'
    r'This session is being continued|You are (?:a|an|the)\b|A background subagent|'
    r'New (?:Pinet|Slack messages)|User attached|\[Request interrupted|Local command|'
    r'\[Image|# AGENTS.md|\[(?:Auto|This is|Queued|Attached)|Background task|'
    r'Pinet steering|⚠️ SECURITY GUARDRAILS|RALPH LOOP|─{5}|Mid-run steering|'
    r'Queued follow-up from the parent|Task:|Subagent updates above|Inspect subagent updates|'
    r'Here is a note offered by a side agent|\[(?:subagent|system|cron|schedule|heartbeat))', re.I)


# Explicit follow-up events. Passive UI notices and mid-run steering do not
# open a second run. The event itself never contributes any time.
_PI_RESUME = {'wake', 'amp-orb-update', 'codex-shell-completion', 'ralph-loop',
              'subagent-notify', 'subagent-incremental-child-notify',
              'subagent_supervisor_request', 'subagent_control_notice',
              'subagent_steering_notice', 'wut-watchdog'}


def _input_time(stamp):
    if not isinstance(stamp, str):
        raise ValueError('Expected an ISO timestamp')
    instant = dt.datetime.fromisoformat(stamp.replace('Z', '+00:00'))
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=dt.timezone.utc)
    seconds = round((instant - _INPUT_ZERO).total_seconds(), 3)
    return seconds if 0 <= seconds < _INPUT_LIMIT else None


def _input_paths(paths, source):
    def matches(name):
        if source == 'chatgpt':
            return re.fullmatch(r'conversations(?:-\d+)?\.json', name)
        if source == 'chat':
            return name == 'conversations.json'
        return name.endswith('.jsonl') or (source == 'codex' and name.endswith('.jsonl.zst'))

    def fail(error):
        raise error

    selected = set()
    for item in paths:
        path = Path(item).expanduser()
        if path.is_file():
            selected.add(path.resolve())
        elif path.is_dir():
            for base, _, names in os.walk(path, onerror=fail):
                for name in names:
                    if matches(name):
                        file = Path(base, name)
                        if not file.is_symlink() and file.is_file():
                            selected.add(file.resolve())
        else:
            raise ValueError('Expected a local file or directory')
    # A nested worker can repeat its parent's messages; let the main log claim them first.
    return sorted(selected, key=lambda file: (len(file.parts), file))


class _ArchiveError(ValueError):
    """Fixed diagnostics only. Do not include input paths or decompressor output."""


def _codex_rows(path, live=False):
    if path.suffix != '.zst':
        with path.open(encoding='utf-8-sig') as file:
            yield from _input_rows(file, live)
        return
    try:
        from compression import zstd
    except ImportError:
        raise _ArchiveError('Compressed Codex rollouts require Python 3.14 with compression.zstd. '
                            'Alternatively, decompress the selected files locally first.') from None
    try:
        with zstd.open(path, 'rt', encoding='utf-8-sig') as file:
            yield from _input_rows(file)
    except (EOFError, zstd.ZstdError):
        raise _ArchiveError('Could not decompress a Codex rollout. Check the selected archives.') from None


def _input_rows(file, live=False):
    for line in file:
        # live: an agent may be writing this log now, so a last line without a newline is unfinished.
        if line.strip() and (not live or line.endswith('\n')):
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError('Expected a JSONL object')
            yield row


def _input_text(content):
    if isinstance(content, str):
        return content
    return '\n'.join(b['text'] for b in content if b.get('type') == 'text' and b.get('text'))


def _fingerprint(value):
    return hashlib.sha256(value.encode()).digest()


def _new_prompt(h, sid, t, text):
    return dict(person='self', sid=sid, h=h, t=t, day=int(t // 86400), w=len(text.split()),
                link=bool(re.search('https?://', text)), tools=Counter(), seconds=0,
                model=None, firstModel=None, lastModel=None, multi=False, finish=None)


def _model_attempt(q, model, finish, content):
    if model and model != '<synthetic>':
        q['firstModel'] = q['firstModel'] or model
        q['lastModel'] = model
        q['finish'] = finish
        if content:
            q['model'] = q['model'] or model
            q['multi'] |= q['model'] != model


def _tool_kind(block):
    name = block.get('name', '').lower()
    args = block.get('arguments') or block.get('input') or {}
    if name == 'subagent' and (args.get('agent') or args.get('workflow')) and not args.get('action'):
        return 'delegate'
    return 'delegate' if name in ('task', 'agent', 'create_thread') else 'other'


# Match a command, not the word "sleep" in prose, a search term or a filename.
# If a shell script mixes waiting and work there is no clock for the parts.
_PAUSE = re.compile(r'(?:^|[;&|(\n])\s*(?:(?:do|then|else|exec|command)\s+)?'
                    r'(?:(?:/usr)?/bin/)?(?:sleep|wait)(?=[\s;&|)]|$)')


def _wait_kind(name, args):
    name = (name or '').lower()
    args = args if isinstance(args, dict) else {}
    if name in ('wait_for_threads','wait','wait_agent','bg_wait','ask_user',
                'ask_user_question','askuserquestion','request_user_input'):
        return 'wait'
    if name == 'contact_supervisor' and args.get('reason') in ('need_decision','interview_request'):
        return 'wait'
    if name == 'manage_amp' and args.get('topic') in ('boxes','orbs'):
        return 'mixed'
    if name in ('shell_command','shell','bash','exec_command','commandexecution'):
        cmd = args.get('command') or args.get('cmd') or ''
        if isinstance(cmd, list):
            cmd = cmd[-1] if '-c' in cmd or '-lc' in cmd else ' '.join(cmd)
        if _PAUSE.search(str(cmd)):
            if re.fullmatch(r'\s*(?:(?:/usr)?/bin/)?(?:sleep\s+[\d.shmd]+|wait)\s*;?\s*', str(cmd)):
                return 'wait'
            return 'mixed'
    return None


def _trigger(meta, opening):
    # Event notifications that only steer a running agent do not start a run.
    return bool(meta.get('scheduleID') or meta.get('automationType') == 'schedule'
                or (not opening and (meta.get('fromAutomation') or meta.get('automationType'))))


def _amp_triggers(doc, edges, automatic):
    """Build a graph of launch / relay calls. Resolve across files, in either order."""
    cause = None
    for i, m in enumerate(doc['messages']):
        blocks = m.get('content') or []
        if not isinstance(blocks,list):
            blocks = []
        if m.get('role') == 'user' and not any(b.get('type') == 'tool_result' for b in blocks):
            meta = m.get('meta') or {}
            if meta.get('steer'):
                continue
            cause = True if _trigger(meta, i==0) else (meta.get('fromExecutorThreadID'),meta.get('fromToolUseID'))
        elif m.get('role') == 'assistant' and cause:
            for b in blocks:
                if b.get('type') != 'tool_use' or not b.get('id'):
                    continue
                key = (doc['id'], b['id'])
                if cause is True:
                    automatic.add(key)
                elif all(cause):
                    edges[cause].add(key)


def _propagate(edges, automatic, jobs):
    todo = list(automatic) + [key for key in edges if key[0] in jobs]
    while todo:
        for child in edges.get(todo.pop(), ()):
            if child not in automatic:
                automatic.add(child)
                todo.append(child)
    return automatic


def _amp_turns(doc, worker, evidence=None, extra=None, job=False, triggers=(), jobs=(), log=None):
    """Keep complete turns and the confirmed part of interrupted turns.

    Never bridge a missing tool result. A mixed batch has a common result
    timestamp, not separate durations, so that part remains unmeasured.
    """
    prompts, periods = [], []
    if (doc.get('meta') or {}).get('imported'):
        return prompts, periods
    current = None
    if extra is None:
        extra = []
    inherited = job
    if evidence is None:
        evidence = Counter()

    def record(end):
        if start >= end:
            return
        if pieces and pieces[-1][1] == start:
            pieces[-1] = (pieces[-1][0], end)
        else:
            pieces.append((start, end))

    def finish(final=False):
        nonlocal current
        if current is None:
            return
        if 'directParts' in current:
            current['directParts'] = pieces
        credited = pieces if cutoff is None else [(a,min(b,cutoff)) for a,b in pieces if a<cutoff]
        if log is not None:
            log.append((initial,opening,current,pieces,launches,automatic,cutoff))
        if pieces:
            current['seconds'] = sum(b-a for a,b in credited)
            (extra if automatic else periods).extend(pieces)
            if not automatic:
                evidence['complete' if final else 'partial'] += 1
        if not automatic:
            evidence['mixed'] += mixed
        current = None

    for index,msg in enumerate(doc['messages']):
        role = msg.get('role')
        if role not in ('user', 'assistant'):
            continue
        meta = msg.get('meta') or {}
        blocks = msg.get('content') or []
        if isinstance(blocks,str):
            blocks = [dict(type='text',text=blocks)]
        results = [x for x in blocks if x.get('type') == 'tool_result']
        t = _input_time(msg['createdAt']) if msg.get('createdAt') else None
        if role == 'user' and not results:
            automated = meta.get('fromAutomation') or meta.get('automationType') or meta.get('scheduleID')
            relay = meta.get('fromExecutorThreadID') or meta.get('generatedByPlugin') or meta.get('fromSubagentToolUseID')
            visible = [b for b in blocks if not b.get('hidden')]
            foreign = meta.get('fromUserID') and meta['fromUserID'] != doc.get('creatorUserID')
            if not worker and (foreign or meta.get('spaceSlackChannelsEvent') or (not visible and not automated)):
                finish()
                continue
            # Worker openings and agent relays are not human submissions. A
            # later client message can start a new request in the same thread.
            client = any(meta.get(k) for k in ('fromDeviceID','fromExecutorClient','fromReviewWidget'))
            direct = not worker or (index > 0 and client and visible and not inherited
                        and not foreign and not meta.get('spaceSlackChannelsEvent'))
            if meta.get('steer') and current is not None:
                # No separate reply boundary. Keep measuring confirmed activity,
                # but stop crediting steps and new launches to this request.
                if not pending:
                    interrupted = True
                if direct and not automated and not relay and t is not None:
                    prompts.append(_new_prompt('amp', 0, t, _input_text(visible)))
                    prompts[-1].update(toolsKnown=False, steering=True)
                    evidence['steering'] += 1
                    if cutoff is None:
                        cutoff = last
                        if 'directParts' in current:
                            current['creditEnd'] = cutoff
                continue
            finish()
            source = (meta.get('fromExecutorThreadID'),meta.get('fromToolUseID'))
            triggered = _trigger(meta,index==0) or source in triggers or source[0] in jobs
            if index == 0:
                inherited = job or triggered
            automatic = inherited or triggered
            if t is None or (not automatic and not worker and (relay or automated)):
                continue
            human = direct and not (automatic or relay or automated)
            current = _new_prompt('amp', 0, t, _input_text(visible) if human else '')
            if human:
                if worker:
                    current['directParts'] = []
                prompts.append(current)
            initial,opening,launches = index==0,meta,[]
            cutoff = None
            pending, pieces = set(), []
            start = last = t
            mixed = 0
            interrupted = False
            continue
        if current is None:
            continue
        if t is None or t < last:
            finish()
            continue
        last = t
        if results:
            got = {b.get('toolUseID') for b in results}
            if not got <= pending:
                finish()
                continue
            pending -= got
            if not pending:
                if mixed_batch:
                    mixed += 1
                # A result timestamp can reflect a later client reconnect.
                # Amp exports give no separate clock for tool execution.
                start = t
                interrupted = False
            continue
        state = msg.get('state') or {}
        stop = state.get('stopReason')
        if pending or state.get('type') != 'complete' or stop not in ('tool_use', 'end_turn'):
            finish()
            continue
        if cutoff is None:
            _model_attempt(current, (msg.get('usage') or {}).get('model'), stop, blocks)
        if stop == 'tool_use':
            calls = [b for b in blocks if b.get('type') == 'tool_use']
            pending = {b.get('id') for b in calls}
            launches.extend((call, cutoff is not None) for call in pending if call)
            if not pending or None in pending:
                finish()
                continue
            if cutoff is None:
                current['tools'].update(_tool_kind(b) for b in calls)
            waits = [_wait_kind(b.get('name'), b.get('input')) for b in calls]
            mixed_batch = 'mixed' in waits or (any(waits) and not all(waits))
            if not interrupted:
                record(t)
            start = t
            continue
        if not interrupted:
            record(t)
        finish(True)
    finish()
    return prompts, periods


def _amp_launches(events, paths, created):
    """Use Pi launch results, including nested calls. A mention or status check
    alone is not a launch. Join exact returned IDs, or corroborate a batch
    with the launching session's later roster and matching creation events.
    """
    by_id = defaultdict(set)
    ids = re.compile(rb'T-[a-fA-F0-9-]{36}')
    for path in _input_paths(paths, 'pi'):
        calls, batches, roster = {}, [], set()
        session = path.stem
        with path.open('rb') as file:
            for raw in file:
                if not any(k in raw for k in (b'"session"', b'create_thread', b'T-', b'amp ')):
                    continue
                if not raw.strip():
                    continue
                e = json.loads(raw)
                if e.get('type') == 'session':
                    session = e.get('id') or path.stem
                    continue
                m = e.get('message')
                if not isinstance(m, dict) or not e.get('timestamp'):
                    continue
                instant = dt.datetime.fromisoformat(e['timestamp'].replace('Z', '+00:00')).timestamp()*1000
                if m.get('role') == 'assistant' and isinstance(m.get('content'), list):
                    for b in m['content']:
                        if not isinstance(b, dict) or b.get('type') != 'toolCall':
                            continue
                        args = str(b.get('arguments', ''))
                        if b.get('name') == 'create_thread' or re.search(r'create_thread|amp (?:-o|--orb|-[a-z]*x|threads (?:new|start))', args):
                            if b.get('id'):
                                calls[b['id']] = (instant, b.get('name'))
                if m.get('role') != 'toolResult':
                    continue
                nested = (m.get('nestedCalls') or {}).get('calls') or []
                roster.update((x.get('arguments') or {}).get('threadId') for x in nested
                              if x.get('name') in ('get_thread_status', 'stop_tracking_thread', 'send_thread_message'))
                call = calls.get(m.get('toolCallId'))
                if call is None:
                    continue
                a, name = call
                if name == 'codemode' and nested and not any(x.get('name') in ('create_thread','bash') for x in nested):
                    continue
                # IDs in nested arguments can be old thread references. Only
                # actual returned values are evidence of a new launch.
                output = json.dumps([m.get('details'),m.get('content')]).encode()
                for key in {x.decode() for x in ids.findall(output)} & created.keys():
                    if a <= created[key][0] <= instant:
                        by_id[key].add(session)
                        events.links.bind(('orb',key), ('pi-call',session,m.get('toolCallId')))
                        if name == 'bash':
                            events.blocked[key] = (instant / 1000 - _INPUT_ZERO.timestamp())
                starts = [x for x in nested if x.get('name') == 'create_thread']
                if starts:
                    batches.append((a, instant, starts, m.get('toolCallId')))
        for a, b, starts, call_id in batches:
            cohort = {key for key in roster & created.keys() if a <= created[key][0] <= b}
            titles = {(x.get('arguments') or {}).get('title') for x in starts} - {None, ''}
            all_ok = all(x.get('status') == 'ok' for x in starts)
            if len(cohort) == len(starts) and (all_ok or (len(titles) == len(starts) and
                    titles == {created[key][1] for key in cohort})):
                for key in cohort:
                    by_id[key].add(session)
                    events.links.bind(('orb',key), ('pi-call',session,call_id))
    for key, sessions in by_id.items():
        if len(sessions) == 1:
            events.amp_links.setdefault(key, events.sid('pi', next(iter(sessions))))


# Openings that show a thread was started by software, not typed by its owner.
_AMP_LAUNCHED = ('fromExecutorThreadID', 'fromToolUseID', 'fromSubagentToolUseID', 'generatedByPlugin',
                 'fromAutomation', 'automationType', 'scheduleID')


def _amp_direct(doc):
    """Without a manual review: a root thread whose opening has no launch, plugin or
    schedule evidence is the owner's own conversation. Workers, jobs and threads linked
    from a Pi launch are decided before this is asked."""
    opening = next((m for m in doc['messages'] if m.get('role') == 'user'), None)
    if opening is None:
        return False
    meta = opening.get('meta') or {}
    foreign = meta.get('fromUserID') and meta['fromUserID'] != doc.get('creatorUserID')
    return not foreign and not any(meta.get(k) for k in _AMP_LAUNCHED)


def _worker_model(doc):
    models = {(m.get('usage') or {}).get('model') for m in doc['messages']
              if m.get('role') == 'assistant' and m.get('createdAt') and _input_time(m['createdAt']) is not None}
    models.discard(None)
    return 'mixed' if len(models)>1 else next(iter(models), 'missing')


class _AmpConfiguration(ValueError):
    """Safe, fixed diagnostics. Do not echo any private input."""


def _amp_inputs(events, spec):
    """Read only selected files. Resolve parents even when children appear first."""
    files = set()
    paths = spec.get('amp', [])
    if not isinstance(paths, list):
        raise ValueError('Expected Amp export paths')
    for item in paths:
        if not isinstance(item, (str, os.PathLike)) or not str(item).strip():
            raise ValueError('Expected Amp export paths')
        path = Path(item).expanduser()
        if path.is_dir():
            files.update(p.resolve() for p in path.glob('*.json') if p.is_file() and not p.is_symlink())
        else:
            files.add(path.resolve())
    def keys(field):
        values = spec.get(field, [])
        if not isinstance(values,list) or any(not isinstance(v,str) or not v for v in values):
            raise _AmpConfiguration('Invalid Amp ID list')
        return set(values)

    parents = dict(spec.get('ampParents', {}))
    if any(not isinstance(v,str) or not v for v in parents.values()):
        raise _AmpConfiguration('Invalid Amp parent')
    jobs, direct, expected = keys('ampJobs'), keys('ampMain'), keys('ampExpected')
    records, created, owners = {}, {}, set()
    edges, automatic = defaultdict(set), set()
    for path in sorted(files):
        try:
            doc = json.loads(path.read_bytes())
            key = doc['id']
            if not isinstance(key, str) or not key or not isinstance(doc['messages'],list):
                raise ValueError()
            for msg in doc['messages']:
                if not isinstance(msg,dict) or not isinstance(msg.get('meta') or {},dict):
                    raise ValueError()
                if isinstance(msg.get('content'),list) and not all(isinstance(b,dict) for b in msg['content']):
                    raise ValueError()
                if msg.get('createdAt'):
                    _input_time(msg['createdAt'])
        except (OSError,ValueError,OverflowError,KeyError,TypeError,AttributeError):
            events.review['invalid'].append(str(path))
            continue
        if doc.get('creatorUserID'):
            owners.add(doc['creatorUserID'])
        if key in records:
            if doc != json.loads(records[key].read_bytes()):
                raise _AmpConfiguration('Conflicting copies of one Amp thread')
            continue
        records[key] = path
        if isinstance(doc.get('created'),(int,float)):
            created[key] = (doc['created'], doc.get('title'))
        if not doc['messages']:
            continue
        _amp_triggers(doc, edges, automatic)
        initial = doc['messages'][0].get('meta') or {}
        if initial.get('automationType') == 'schedule' or initial.get('scheduleID'):
            jobs.add(key)
        if initial.get('fromExecutorThreadID'):
            parent = initial['fromExecutorThreadID']
            if parents.setdefault(key, parent) != parent:
                raise _AmpConfiguration('Conflicting Amp parent evidence')
    if len(owners)>1:
        raise _AmpConfiguration('Mixed Amp accounts')
    if 'ampExpected' in spec and records.keys()-expected:
        raise _AmpConfiguration('Unapproved Amp exports')
    if created:
        _amp_launches(events, spec.get('ampLaunchLogs', []) + spec.get('pi', []) + spec.get('piJobs', []), created)
    jobs.update(key for key,sid in events.amp_links.items() if sid in events.pi_jobs)
    if direct & (jobs | parents.keys() | events.amp_links.keys()):
        raise _AmpConfiguration('A reviewed main thread has contrary evidence')
    events.review['missing'] = sorted(expected-records.keys())
    events.listed = len(expected) if 'ampExpected' in spec else None
    if 'ampUsage' in spec:
        from .inventory import usage_matches
        reference, total = usage_matches(Path(spec['ampUsage']).expanduser(), records)
        events.usage = (total, total-len(reference.keys() & records.keys()))
    _propagate(edges, automatic, jobs)
    for key,path in records.items():
        doc = json.loads(path.read_bytes())
        root, seen = key, set()
        job = key in jobs
        # A separately reviewed job is a new origin, not concurrent work
        # in the conversation that set its schedule.
        while root in parents and not job:
            if root in seen:
                raise _AmpConfiguration('Circular Amp parent links')
            seen.add(root)
            root = parents[root]
            job |= root in jobs
        if job:
            events.review['jobs'].append(key)
        if (doc.get('meta') or {}).get('imported'):
            events.review['imported'].append(key)
            continue
        if not job and not any(m.get('createdAt') and _input_time(m['createdAt']) is not None
                   for m in doc['messages'] if m.get('role') in ('user','assistant')):
            events.review['noEvents'].append(key)
            continue
        linked = root in events.amp_links and (not job or events.amp_links[root] in events.pi_jobs)
        worker = job or key != root or linked
        if not worker and key not in direct and not (spec.get('ampAuto') and _amp_direct(doc)):
            events.review['unresolved'].append(key)
            continue
        sid = events.amp_links[root] if linked else events.sid('amp', root)
        try:
            evidence=Counter()
            extra = []
            log = []
            prompts, periods = _amp_turns(doc, worker, evidence, extra,
                job or root in events.automatic_orbs, automatic, jobs, log)
            model = _worker_model(doc) if worker else None
            if any(a<end for (_,end),(a,_) in zip(periods,periods[1:])):
                raise ValueError()
        except (ValueError,OverflowError,KeyError,TypeError,AttributeError):
            events.review['invalid'].append(str(path))
            continue
        stream = (sid, 'amp', events.sid('amp', key)) if worker else sid
        if extra:
            origin = (sid, 'amp-root', sid) if job and key==root and not linked else stream
            events.automatic[origin].extend(extra)
        if job:
            continue
        events.links.amp(key, log, worker, events.blocked.get(root,0) if sid in events.main else 0)
        events.evidence.update(evidence)
        if worker:
            stop = events.blocked.get(root,0) if sid in events.main else 0
            if stop:
                periods = [(max(a,stop),b) for a,b in periods if b>stop]
            for q in prompts:
                q['sid'] = stream[2]
                # Direct replies are already in the worker's clock. Keep
                # them separately for the main-only view, never add twice.
                q['directParts'] = [(max(a,stop),b) for a,b in q.get('directParts',[]) if b>stop]
                end = q.pop('creditEnd', _INPUT_LIMIT)
                q['seconds'] = sum(min(b,end)-a for a,b in q['directParts'] if a<end)
                events.add(q)
            events.workers[stream] = periods
            events.worker_models[model] += 1
            events.review['workers'].append(key)
        elif prompts:
            for q in prompts:
                q['sid'] = sid
                events.add(q)
            events.main[sid] = periods
            events.review['main'].append(key)
        else:
            events.review['unresolved'].append(key)


def _union(intervals):
    out = []
    for a,b in sorted(intervals):
        if out and a < out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1],b))
        elif a < b:
            out.append((a,b))
    return out


def _record(active, q, prev, t, waiting=False, duration=None):
    # Prefer a recorded duration to elapsed time between a request and its
    # matching reply. Do not count overlapping tool calls twice in one agent.
    if not waiting and t > prev:
        start = max(prev, t - duration / 1000) if isinstance(duration, (int, float)) else prev
        if start < t:
            active.append((start, t))
            q['seconds'] += t - start
    return max(prev, t)


class _LocalEvents:
    def __init__(self):
        self.links = _TurnLinks()
        self.prompts = []
        self.main = {}
        self.workers = {}
        self.sessions = {}
        self.seen = set()
        self.mirrors = defaultdict(list)
        self.pi_parents = {}
        self.pi_jobs = set()
        self.automatic_runs = set()
        self.automatic_orbs = set()
        self.automatic_agents = set()
        self.pi_workers = []
        self.amp_links = {}
        self.blocked = {}
        self.evidence = Counter()
        self.automatic = defaultdict(list)
        self.worker_models = Counter()
        self.listed = self.usage = None
        self.review = {k:[] for k in ('main','workers','unresolved','missing','jobs','imported','noEvents','invalid')}
        self.launches = {}
        self.claude_workers = {}
        self.async_starts = {}

    def sid(self, family, session):
        return self.sessions.setdefault((family, session), len(self.sessions))

    def duplicate(self, key):
        if key in self.seen:
            return True
        self.seen.add(key)
        return False

    def mirror(self, h, text, t):
        matches = self.mirrors[_fingerprint(' '.join(text.split()))]
        if any(source != h and t == time for source, time in matches):
            return True
        matches.append((h, t))
        return False

    def add(self, q):
        self.prompts.append(q)
        return self.main.setdefault(q['sid'], [])

    def claude_worker(self, e, sid, t, blocks, content, automatic):
        for b in blocks:
            if b.get('type') == 'tool_use' and b.get('name') in ('Agent', 'Task'):
                self.launches[b['id']] = (sid, t, automatic)
        result = e.get('toolUseResult')
        if isinstance(result, dict) and result.get('agentId'):
            tool = next((b.get('tool_use_id') for b in blocks if b.get('tool_use_id') in self.launches), None)
            if tool:
                parent, launch, scheduled = self.launches[tool]
                agent = result['agentId']
                self.links.bind(('claude',agent),('cc-call',parent,tool))
                if scheduled:
                    self.automatic_agents.add(agent)
                _, active = self.claude_workers.setdefault(agent, (parent, []))
                if result.get('status') == 'async_launched':
                    self.async_starts.setdefault(agent, t)
                if result.get('status') == 'completed' and result.get('totalDurationMs') and not active:
                    start = max(launch, t - result['totalDurationMs'] / 1000)
                    if start < t:
                        active.append((start, t))
        if e.get('type') != 'user':
            return
        text = _input_text(content).lstrip()
        if not text.startswith('<task-notification>'):
            return
        ident = re.search(r'<task-id>([^<]+)</task-id>', text)
        duration = re.search(r'<duration_ms>(\d+)</duration_ms>', text)
        if ident and duration and ident[1] in self.async_starts:
            start = self.async_starts[ident[1]]
            _, active = self.claude_workers[ident[1]]
            end = min(t, start + int(duration[1]) / 1000)
            if not active and start < end:
                active.append((start, end))

    def session(self, h, path, rows, unattended=False):
        claude = h != 'pi'
        parent = None
        sid = None
        q = None
        active = []
        automatic = unattended
        resume = can_run = False
        worker_active = active
        origin = None
        session_key = path.stem
        seen_messages = set()
        requests = {}
        calls_by_id = {}
        for e in rows:
            if claude and e.get('type') == 'api-request' and e.get('id') and e.get('timestamp'):
                requests[e['id']] = _input_time(e['timestamp'])
                continue
            if claude and e.get('type') == 'system' and e.get('subtype') in ('turn_duration','scheduled_task_fire'):
                # A duration includes any waits in the turn. It is an end
                # marker, not additional work after the last recorded step.
                q = None
                continue
            if not claude and e.get('type') == 'session':
                session_key = e.get('id') or path.stem
                sid = self.sid(h, session_key)
                if e.get('parentSession'):
                    stem = Path(e['parentSession']).stem
                    if stem in path.parent.parts:
                        parent = stem
                        unattended |= self.pi_parents.get(stem) in self.pi_jobs
                        unattended |= any((stem, part) in self.automatic_runs for part in path.parent.parts)
                continue
            if not claude and e.get('customType')=='pi-codex-goal' and e.get('type')=='custom':
                data = e.get('data') or {}
                goal = data.get('goal') or {}
                if data.get('source')=='tool' and goal.get('goalId') and q and origin:
                    self.links.goals.setdefault((sid,goal['goalId']),origin)
                continue
            if (not claude and sid is not None and e.get('type')=='custom_message'
                    and (e.get('customType') in _PI_RESUME or (e.get('customType')=='pi-codex-goal'
                         and (e.get('details') or {}).get('kind')=='continuation')) and e.get('timestamp')):
                cause = self.links.notice(e,sid)
                t = _input_time(e['timestamp'])
                if t is None or (q is not None and can_run) or self.duplicate(('pi-notice', t, e.get('id'))):
                    continue
                origin = cause
                q = _new_prompt(h, sid, t, '')
                automatic = resume = can_run = True
                prev = t
                calls_by_id.clear()
                stream = (self.pi_parents[parent], 'pi', sid) if parent in self.pi_parents else sid
                active = self.automatic[stream]
                continue
            m = e.get('message')
            if (e.get('type') not in ('message', 'assistant', 'user') or e.get('isSidechain')
                    or not isinstance(m, dict) or not e.get('timestamp')):
                continue
            t = _input_time(e['timestamp'])
            if t is None:
                continue
            family = 'claude' if claude else 'pi'
            if sid is None:
                sid = self.sid(family, e.get('sessionId') or path.stem)
            role = m.get('role')
            content = m.get('content') or []
            blocks = content if isinstance(content, list) else []
            event_id = e.get('uuid') if claude else e.get('id')
            key = event_id if claude and event_id else (t, event_id or _fingerprint(json.dumps(m, sort_keys=True)))
            if self.duplicate((family, key)):
                if role == 'user' and not any(b.get('type') == 'tool_result' for b in blocks):
                    q = None
                continue
            if claude:
                self.claude_worker(e, sid, t, blocks, content, automatic)
            if role == 'user' and any(b.get('type') == 'tool_result' for b in blocks):
                role = 'toolResult'
            if role == 'user':
                text = _FILE_BLOCK.sub('', _input_text(content)).strip()
                q = None
                resume = (claude and e.get('turnOrigin')=='task_notification') or (
                    not claude and not parent and text.startswith('RALPH LOOP'))
                automatic = unattended or resume or e.get('turnOrigin') == 'scheduled'
                if not parent and not automatic and (not text or e.get('isMeta') or _MACHINE.match(text)
                                   or (claude and (e.get('turnOrigin') == 'sdk' or self.mirror(h, text, t)))):
                    continue
                q = _new_prompt(h, sid, t, text)
                q['toolsKnown'] = False
                calls_by_id.clear()
                if automatic:
                    ident = re.search(r'<task-id>([^<]+)</task-id>',text) if claude and resume else None
                    origin = ('claude',ident[1]) if ident and not unattended else None
                    if h=='pi' and unattended:
                        self.pi_jobs.add(sid)
                    stream = (self.pi_parents[parent],'pi',sid) if parent in self.pi_parents else sid
                    active = self.automatic[stream]
                elif not parent:
                    origin = ('prompt',id(q))
                    active = self.add(q)
                else:
                    origin = ('pi-worker',sid)
                    active = worker_active
                prev, can_run = t, True
                continue
            if not q or role not in ('assistant', 'toolResult'):
                continue
            duration = m.get('durationMs')
            waiting = False
            if role == 'assistant':
                mid = m.get('id')
                continued = claude and mid and mid in seen_messages
                if mid:
                    seen_messages.add(mid)
                if not can_run and not continued:
                    continue
                q.pop('toolsKnown', None)
                finish = m.get('stopReason') or m.get('stop_reason')
                _model_attempt(q, m.get('model'), finish, content)
                calls = [b for b in blocks if b.get('type') in ('toolCall', 'tool_use')]
                q['tools'].update(_tool_kind(b) for b in calls)
                for call in calls:
                    if call.get('id'):
                        calls_by_id[call['id']] = (call, t)
                        node = ('cc-call',sid,call['id']) if claude else ('pi-call',session_key,call['id'])
                        self.links.bind(node,origin)
                can_run = finish not in ('aborted','error','stop','end_turn','stop_sequence') and (
                    finish in ('toolUse', 'tool_use') or bool(calls))
                if claude:
                    start = requests.get(e.get('requestRef'))
                    if start is not None:
                        prev = max(prev, start)
                    elif (e.get('requestRef') or resume) and not continued and duration is None:
                        waiting = True
                elif duration is None and isinstance(m.get('timestamp'), (float,int)):
                    prev = max(prev, m['timestamp']/1000 - _INPUT_ZERO.timestamp())
                elif resume and duration is None:
                    waiting = True
            elif not can_run:
                continue
            result = e.get('toolUseResult')
            details = m.get('details') or {}
            if role == 'toolResult' and m.get('toolName') == 'create_thread' and isinstance(details, dict) and details.get('threadId'):
                self.amp_links[details['threadId']] = sid
                self.links.bind(('orb',details['threadId']),origin)
                if automatic:
                    self.automatic_orbs.add(details['threadId'])
            if role == 'toolResult':
                # Tool dispatch and result delivery alone cannot time a tool.
                refs = ([b.get('tool_use_id') for b in blocks if b.get('type')=='tool_result']
                        if claude else [m.get('toolCallId')])
                for ref in refs:
                    call, start = calls_by_id.pop(ref, ({}, prev))
                    name = call.get('name') or m.get('toolName')
                    if (not claude and name=='subagent' and isinstance(details,dict)
                            and _tool_kind(call)=='delegate'):
                        children = (details.get('workflowChildren') or {}).get('children') or []
                        for run in [details, *children]:
                            if isinstance(run,dict) and run.get('runId'):
                                self.links.bind(('run',run['runId']),origin)
                                if automatic:
                                    self.automatic_runs.add((path.stem, run['runId']))
                    kind = _wait_kind(name, call.get('arguments') or call.get('input'))
                    if kind or (name == 'subagent' and isinstance(details,dict)
                                and details.get('mode') in ('single','parallel','chain')):
                        waiting = True
                    if claude:
                        prev = max(prev, start)
                        if (ref and not call) or (isinstance(result,dict) and result.get('totalDurationMs')):
                            waiting = True
                if isinstance(details,dict) and isinstance(details.get('durationMs'),(int,float)):
                    duration = details['durationMs'] if duration is None else duration
                if duration is None:
                    waiting = True
                nested = m.get('nestedCalls') or {}
                for inner in nested.get('calls',[]):
                    if _wait_kind(inner.get('name'),inner.get('arguments')):
                        waiting = True
            before = len(active)
            prev = _record(active, q, prev, t, waiting, duration)
            if origin and len(active)>before:
                self.links.portions.append((origin, ('pi',sid) if parent else None, active[before:]))
        if parent and worker_active and not unattended:
            self.pi_workers.append((parent, sid, worker_active))
            for part in path.parent.parts:
                if ('run',part) in self.links.edges:
                    self.links.bind(('pi-worker',sid),('run',part))
        elif not parent and not claude and sid is not None:
            self.pi_parents[path.stem] = sid

    def chat(self, conversations):
        if not isinstance(conversations, list):
            raise ValueError('Expected conversations array')
        for conversation in conversations:
            session = conversation.get('uuid') or conversation.get('id') or _fingerprint(json.dumps(conversation))
            sid = self.sid('chat', session)
            for m in conversation['chat_messages']:
                if m.get('sender') != 'human' or not m.get('created_at'):
                    continue
                t = _input_time(m['created_at'])
                text = (m.get('text') or _input_text(m.get('content') or [])).strip()
                if t is None or not text:
                    continue
                key = m.get('uuid') or (t, _fingerprint(text))
                if self.duplicate(('claude', key)) or self.mirror('chat', text, t):
                    continue
                q = _new_prompt('chat', sid, t, text)
                q['toolsKnown'] = False
                self.add(q)

    def chatgpt(self, conversations):
        if not isinstance(conversations, list):
            raise ValueError('Expected a ChatGPT conversations array')
        for conversation in conversations:
            session = conversation.get('conversation_id') or conversation.get('id')
            if not session:
                raise ValueError('Missing ChatGPT conversation ID')
            # A regenerated answer can share an ancestor. Visit each node once,
            # including user edits on branches other than the current one.
            for node_id, node in conversation['mapping'].items():
                m = node.get('message') or {}
                content = m.get('content') or {}
                meta = m.get('metadata') or {}
                if ((m.get('author') or {}).get('role') != 'user'
                        or meta.get('is_visually_hidden_from_conversation')
                        or meta.get('is_user_system_message')
                        or content.get('content_type') not in ('text', 'multimodal_text')):
                    continue
                stamp = m.get('create_time')
                if stamp is None:
                    continue
                if isinstance(stamp, (int,float)):
                    stamp = dt.datetime.fromtimestamp(stamp, dt.timezone.utc).isoformat()
                t = _input_time(stamp)
                text = '\n'.join(x for x in content['parts'] if isinstance(x, str)).strip()
                if t is None or not text or self.duplicate(('chatgpt', m.get('id') or node_id)):
                    continue
                q = _new_prompt('chatgpt', self.sid('chatgpt', session), t, text)
                q['toolsKnown'] = False
                self.add(q)

    def codex(self, path, rows):
        session = path.with_suffix('').stem if path.suffix == '.zst' else path.stem
        q = model = None
        waits = set()
        # A rollout can mirror one submission in two formats. Prefer typed
        # completions for that turn, never response_item context injections.
        entries = []
        completed = set()
        typed = set()
        turn = 0
        for e in rows:
            p = e.get('payload') or {}
            if e.get('type') == 'event_msg':
                if p.get('type') == 'task_started':
                    turn += 1
                if p.get('type') == 'item_completed':
                    if (p.get('item') or {}).get('type') == 'UserMessage':
                        completed.add(turn)
                    elif isinstance(p.get('started_at_ms'),int):
                        typed.add(turn)
            entries.append((turn,e))
        for turn,e in entries:
            kind, p = e.get('type'), e.get('payload') or {}
            if kind == 'session_meta':
                source = p.get('source')
                if (source in ('subagent','exec') or p.get('originator') == 'codex_exec'
                        or (isinstance(source, dict) and 'subagent' in source)):
                    return
                session = p.get('id') or session
                continue
            if kind == 'turn_context':
                model = p.get('model')
                continue
            if kind not in ('event_msg', 'response_item') or not e.get('timestamp'):
                continue
            t = _input_time(e['timestamp'])
            if t is None:
                continue
            typ = p.get('type')
            item = p.get('item') or {}
            modern = typ == 'item_completed' and item.get('type') == 'UserMessage'
            if kind == 'event_msg' and (modern or typ == 'user_message'):
                if not modern and turn in completed:
                    continue
                text = (_input_text(item.get('content') or []) if modern else p.get('message') or '').strip()
                text = re.sub(r'^<system_instruction>.*?</system_instruction>\s*', '', text, flags=re.S)
                q = None
                identity = (item.get('id') if modern else None) or (t, _fingerprint(text))
                if not text or self.duplicate(('codex', session, identity)):
                    continue
                q = _new_prompt('codex', self.sid('codex', session), t, text)
                q['toolsKnown'] = False
                active = self.add(q)
                prev = t
                continue
            if kind == 'event_msg' and typ == 'task_started':
                q = None
                waits.clear()
            if not q:
                continue
            if turn in typed and kind == 'event_msg' and typ == 'item_completed':
                # These rolls also carry response_item copies. Use only the
                # measured item windows, never the gaps or a second copy.
                start = p.get('started_at_ms')
                if not isinstance(start,int):
                    continue
                a = max(q['t'], round(start/1000 - _INPUT_ZERO.timestamp(),3))
                it = item.get('type')
                if it in ('UserMessage','UserInput','Plan') or _wait_kind(it,item):
                    continue
                if it == 'McpToolCall' and _wait_kind(item.get('tool'),item.get('arguments')):
                    continue
                if it in ('AgentMessage','Reasoning'):
                    _model_attempt(q, model, item.get('phase'), True)
                duration = item.get('duration')
                if isinstance(duration,dict) and 'secs' in duration:
                    t = min(t, a + duration['secs'] + duration.get('nanos',0)/1e9)
                if a < t:
                    active.append((a,t))
                continue
            waiting = False
            finished = kind == 'event_msg' and typ in ('task_complete', 'turn_complete', 'turn_aborted')
            if finished:
                q['finish'] = typ
            elif kind == 'event_msg':
                if typ not in ('agent_message', 'agent_reasoning'):
                    continue
                _model_attempt(q, model, p.get('phase'), True)
            elif typ in ('function_call', 'custom_tool_call'):
                name = p.get('name')
                args = p.get('arguments') or p.get('input') or {}
                if isinstance(args,str):
                    try: args = json.loads(args)
                    except ValueError: args = {}
                if _wait_kind(name,args) and p.get('call_id'):
                    waits.add(p['call_id'])
                q['tools']['delegate' if name == 'spawn_agent' else 'other'] += 1
                _model_attempt(q, model, 'tool_use', True)
            elif typ in ('function_call_output', 'custom_tool_call_output'):
                # Legacy delivery timestamps do not time tool execution.
                waiting = True
            elif typ == 'reasoning' or (typ == 'message' and p.get('role') == 'assistant'):
                _model_attempt(q, model, p.get('phase'), True)
            else:
                continue
            if kind == 'response_item':
                q.pop('toolsKnown', None)
            if turn not in typed:
                if finished and typ=='turn_aborted':
                    waiting = True
                if finished and isinstance(p.get('duration_ms'), (int,float)):
                    # A whole task duration is not an extra step after a final reply.
                    if q['seconds'] or waits or typ=='turn_aborted':
                        waiting = True
                    else:
                        prev = max(prev, t-p['duration_ms']/1000)
                prev = _record(active, q, prev, t, waiting)
            if finished or (turn not in typed and p.get('phase')=='final_answer'):
                q = None
        if typed and ('codex',session) in self.sessions:
            sid = self.sessions['codex',session]
            prompts = [m for m in self.prompts if m['sid']==sid]
            if not prompts:
                return
            merged = self.main[sid] = _union(self.main[sid])
            for m in prompts:
                m['seconds'] = 0
            j = 0
            for a,b in merged:
                while j+1<len(prompts) and prompts[j+1]['t']<=a:
                    j+=1
                while j+1<len(prompts) and prompts[j+1]['t']<b:
                    prompts[j]['seconds']+=prompts[j+1]['t']-a
                    j+=1
                    a=prompts[j]['t']
                prompts[j]['seconds']+=b-a

    def normalized(self, source, row):
        h = row.get('h', source)
        session, words = row['session'], row['words']
        delegate = row.get('delegate', 0)
        if (row.keys() - {'session', 'timestamp', 'words', 'h', 'link', 'model', 'delegate', 'intervals', 'ordinal'}
                or type(row.get('ordinal', 0)) != int or row.get('ordinal', 0) < 0
                or h not in _INPUT_KEYS or source not in (h, 'normalized')
                or type(session) not in (int, str) or session == ''
                or type(words) != int or words < 0 or type(delegate) != int or delegate < 0
                or not isinstance(row.get('link', False), bool) or not isinstance(row.get('model', ''), str)
                or not isinstance(row.get('intervals', []), list)):
            raise ValueError('Invalid normalized record')
        t = _input_time(row['timestamp'])
        if t is None or self.duplicate(('normalized', h, session, t, row.get('ordinal', 0))):
            return
        q = _new_prompt(h, self.sid(h, session), t, '')
        q.update(w=words, link=row.get('link', False), linkKnown='link' in row, toolsKnown='delegate' in row)
        if delegate:
            q['tools']['delegate'] = delegate
        _model_attempt(q, row.get('model'), None, True)
        active = self.add(q)
        for pair in row.get('intervals', []):
            if not isinstance(pair, list) or len(pair) != 2:
                raise ValueError('Expected a pair of timestamps')
            a, b = map(_input_time, pair)
            if a is not None and b is not None:
                if not t <= a < b:
                    raise ValueError('Invalid normalized interval')
                _record(active, q, a, b)
                self.links.portions.append((('prompt',id(q)),None,[(a,b)]))

    def finish(self):
        counts = Counter()
        for stem, child, active in self.pi_workers:
            sid = self.pi_parents.get(stem)
            if sid in self.main:
                self.workers[sid, 'pi', child] = active
        for agent,(sid, active) in self.claude_workers.items():
            if agent in self.automatic_agents:
                self.automatic[sid, 'claude', agent] = active
            elif sid in self.main:
                self.links.portions.append((('claude',agent),('claude',agent),active))
                self.workers[sid, 'claude', counts[sid]] = active
                counts[sid] += 1
        for periods in (*self.main.values(), *self.workers.values()):
            periods.sort()
            if any(a < end for (_, end), (a, _) in zip(periods, periods[1:])):
                raise ValueError('Overlapping intervals in one session')
        self.links.apply(self.prompts, _union)
        self.prompts.sort(key=lambda q: q['t'])
        return self.prompts, self.main, self.workers


def read_inputs(spec, audit=None):
    """Read only the requested sources, keeping source text out of diagnostics."""
    keys = _INPUT_KEYS + ('normalized','piJobs')
    if not isinstance(spec, dict) or spec.keys() - set(keys) - {'amp', 'ampParents', 'ampJobs', 'ampMain', 'ampExpected', 'ampLaunchLogs', 'ampUsage', 'ampAuto', 'skipUnreadable'}:
        raise ValueError('Expected a mapping of supported source keys')
    events = _LocalEvents()
    # Telemetry reads every log on a Mac: one damaged file is counted, not fatal.
    unreadable = Counter() if spec.get('skipUnreadable') else None
    for source in ('piJobs',) + keys[:-1]:
        paths = spec.get(source, [])
        h = 'pi' if source=='piJobs' else source
        if not isinstance(paths, list) or any(not isinstance(p, (str, os.PathLike)) or not str(p).strip() for p in paths):
            raise ValueError('Expected a list of explicit input paths for ' + h)
        def read(path):
            if h == 'codex':
                events.codex(path, _codex_rows(path, unreadable is not None))
                return
            with path.open(encoding='utf-8-sig') as file:
                if h == 'chat':
                    events.chat(json.load(file))
                elif h == 'chatgpt':
                    events.chatgpt(json.load(file))
                elif h in ('pi', 'claude', 'desktop'):
                    events.session(h, path, _input_rows(file, unreadable is not None), source=='piJobs')
                else:
                    for row in _input_rows(file):
                        events.normalized(h, row)
        try:
            for path in _input_paths(paths, h):
                if unreadable is None:
                    read(path)
                    continue
                try:
                    read(path)
                except (OSError, ValueError, OverflowError, KeyError, TypeError, AttributeError):
                    unreadable[h] += 1
        except _ArchiveError:
            raise
        except (OSError, ValueError, OverflowError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError('Cannot read ' + h + ' input (' + type(exc).__name__ + ')') from None
    if any(k.startswith('amp') and k != 'ampAuto' for k in spec):
        try:
            _amp_inputs(events, spec)
        except _AmpConfiguration:
            raise
        except (OSError, ValueError, OverflowError, KeyError, TypeError, AttributeError) as exc:
            raise ValueError('Cannot read Amp input (' + type(exc).__name__ + ')') from None
    if audit is not None:
        audit.update(review=events.review, evidence=events.evidence, workerModels=events.worker_models,
                     listed=events.listed, usage=events.usage, automatic=events.automatic,
                     sessions=events.sessions, unreadable=unreadable)
    return events.finish()
