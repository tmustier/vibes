"""Local attribution. Nothing from the graph except counts and durations leaves the reader."""
from collections import defaultdict


class _TurnLinks:
    def __init__(self):
        self.edges = defaultdict(set)
        self.portions = []
        self.goals = {}

    def bind(self, child, parent):
        if child and parent and child != parent:
            self.edges[child].add(parent)

    def notice(self, e, sid):
        tag = e.get('customType')
        details = e.get('details') or {}
        causes = set()
        if tag == 'subagent-notify':
            for run in details.get('runs') or []:
                if not run.get('runId'):
                    return None
                root = ('run',run['runId'])
                causes.add(root)
                for sub in run.get('childRuns') or []:
                    if isinstance(sub,dict) and sub.get('runId'):
                        self.bind(('run',sub['runId']),root)
        elif tag == 'amp-orb-update':
            causes.update(('orb',v.get('threadId')) for v in details.get('threads') or [])
        elif tag == 'pi-codex-goal' and details.get('kind') == 'continuation':
            key = ('goal',sid,details.get('goalId'))
            self.bind(key,self.goals.get(key[1:]))
            return key
        if not causes:
            return None
        # Only attribute a batched callback when every cause resolves to the same request.
        key = ('notice',sid,e.get('id'),e.get('timestamp'))
        self.edges[key].update(causes)
        return key

    def amp(self, key, log, worker, boundary):
        for initial,meta,q,pieces,calls,automatic,cutoff in log:
            source = (meta.get('fromExecutorThreadID'),meta.get('fromToolUseID'))
            if meta.get('scheduleID') or meta.get('automationType') == 'schedule':
                continue
            if meta.get('fromSubagentToolUseID'):
                origin = ('tool',key,meta['fromSubagentToolUseID'])
            elif automatic:
                continue
            elif all(source):
                origin = ('tool',*source)
            elif not worker or 'directParts' in q:
                origin = ('prompt',id(q))
            elif initial:
                origin = ('orb',key)
            else:
                # A later instruction in the same orb is not evidence of the same task.
                continue
            # A steering message breaks the request path, not the thread path.
            thread = ('thread-only', key, id(q))
            if cutoff is not None:
                self.bind(thread,origin)
            for call, ambiguous in calls:
                self.bind(('tool',key,call),thread if ambiguous else origin)
            spans = [(max(a,boundary),b) for a,b in pieces if b>boundary]
            stream = ('amp',key) if worker and 'directParts' not in q else None
            if cutoff is not None:
                tail = [(max(a,cutoff),b) for a,b in spans if b>cutoff]
                self.portions.append((thread,stream,tail))
                spans = [(a,min(b,cutoff)) for a,b in spans if a<cutoff]
            self.portions.append((origin,stream,spans))

    def apply(self, prompts, union):
        def resolver(field):
            roots = {('prompt',id(q)):q['sid'] if field=='thread' else id(q) for q in prompts}
            def resolve(node):
                if field=='request' and node[0]=='thread-only':
                    return None
                if node not in roots:
                    roots[node] = None  # cycles and missing edges are unresolved
                    targets = {resolve(parent) for parent in self.edges.get(node,())}
                    if len(targets)==1:
                        roots[node] = targets.pop()
                return roots[node]
            return resolve
        resolve, conversation = resolver('request'), resolver('thread')
        thread_work = defaultdict(list)
        work, workers, returned = defaultdict(list),defaultdict(set),defaultdict(list)
        worker_parts = defaultdict(lambda: defaultdict(list))
        claimed = set()
        for node,worker,parts in self.portions:
            if not parts or not node:
                continue
            root = resolve(node)
            if root is None:
                sid = conversation(node)
                if sid is not None:
                    thread_work[sid].extend(parts)
                continue
            work[root].extend(parts)
            if worker:
                workers[root].add(worker)
                worker_parts[root][worker].extend(parts)
            elif node[0] != 'prompt':
                returned[root].extend(parts)
        for q in prompts:
            key = id(q)
            if q['sid'] in thread_work:
                q['threadParts'] = union(thread_work.pop(q['sid']))
            # Keep the original request clock in memory even when the main turn
            # ends before a worker. A later submission is not a stop event.
            spans = union((max(q['t'],a),b) for a,b in work.get(key,()) if b>q['t'])
            if spans:
                q['requestParts'] = spans
            if key not in workers and key not in returned:
                continue
            q['taskSeconds'] = sum(b-a for a,b in spans)
            q['linkedWorkers'] = len(workers[key])
            q['workerParts'] = [union(v) for v in worker_parts[key].values()]
            q['uniqueWorkers'] = len(workers[key] - claimed)
            claimed.update(workers[key])
            q['returns'] = returned[key]
            if 'directParts' in q:
                q.setdefault('threadParts', []).extend(spans)
            if q['taskSeconds'] + .001 < q['seconds']:
                raise ValueError('Linked work is missing main agent intervals')
