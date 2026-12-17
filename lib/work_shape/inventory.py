"""Local Amp discovery. This helper calls the signed-in Amp CLI. Its files are for local use.

python3 -I inventory.py usage NAME my-usage.json  # if the study has a reference for you
python3 -I inventory.py index candidates.json --table candidates.tsv [--usage my-usage.json]
python3 -I inventory.py select candidates.tsv work approved.json
python3 -I inventory.py export approved.json exports failures.json
python3 -I inventory.py review exports review.tsv
python3 -I inventory.py select review.tsv job jobs.json
python3 -I inventory.py parents exports parents.json --jobs jobs.json
python3 -I inventory.py review exports roots.tsv --unresolved private.json
python3 -I inventory.py select roots.tsv main main.json

Index collects metadata only, not transcripts. Keep only your own approved work IDs
in approved.json, a list starting with a thread you know you created. Its creator
is the owner check for the other exports. Exclude personal and foreign IDs locally.
Use a separate export folder; only put your own approved thread exports there.
Parents records exact child matches. Time alone is not a link.
"""
import argparse
import csv
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess

START = dt.date(2026, 11, 16)
END = dt.date(2026, 12, 8)
THREAD = re.compile(r'T-[a-fA-F0-9-]{36}')


def usage_reference(path):
    """Independent single-person usage CSV, not the output of thread discovery."""
    import csv
    result, owners = {}, set()
    with path.open(encoding='utf-8-sig',newline='') as f:
        for row in csv.DictReader(f):
            if not '2026-11-16' <= dt.date.fromisoformat(row['Date']).isoformat() < '2026-12-08':
                continue
            owners.add(row['Person'].strip())
            key = row['Thread ID'].strip()
            if not re.fullmatch(r'T-[a-fA-F0-9-]{36}',key):
                raise ValueError('Invalid usage record')
            hint = row.get('Role','')
            result[key] = hint if hint in ('job','worker') else 'review'
    if len(owners)!=1 or '' in owners or not result:
        raise ValueError('Use a nonempty usage CSV for one person in this period')
    return result


def study_digest(person, role, key):
    import hashlib
    return hashlib.sha256(f'work-patterns/2:{person}:{role}:{key}'.encode()).hexdigest()


def usage_matches(path, keys):
    """Return known IDs with role hints and the independent total, including unseen IDs."""
    if path.suffix.lower() != '.json':
        reference = usage_reference(path)
        return reference, len(reference)
    data = json.loads(path.read_bytes())
    if data.get('schema') != 'work-patterns/2/amp-check':
        raise ValueError('Expected a study check from inventory.py usage')
    person = data['person']
    digests = set(data['checks'])
    if not digests or not all(re.fullmatch('[0-9a-f]{64}', d) for d in digests):
        raise ValueError('Invalid study checks')
    matched = {key: role for key in keys for role in ('job', 'worker', 'review')
               if study_digest(person, role, key) in digests}
    return matched, len(digests)


def amp(*args):
    # agent-default (not a user rule): 2026-12-13. CLI timeout, not a run boundary.
    r = subprocess.run(['amp', 'threads', *args, '--json'], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    if r.returncode:
        raise RuntimeError('Amp lookup failed. Check the work account and retry. No complete result.')
    rows = json.loads(r.stdout)
    if not isinstance(rows, list) or not all(THREAD.fullmatch(row['id']) for row in rows):
        raise ValueError('Unexpected Amp response. Check the CLI format.')
    return rows


def table(path, rows):
    # Local review, no transcript text. Neutralize spreadsheet formula prefixes.
    def cell(v):
        value=' '.join(str(v or '').split())
        return "'"+value if value.startswith(('=','+','-','@')) else value
    with path.open('x',encoding='utf-8',newline='') as f:
        writer=csv.writer(f,delimiter='\t',lineterminator='\n')
        writer.writerow(('decision','id','date UTC','period','evidence','title'))
        for key,date,period,evidence,title in rows:
            writer.writerow(('',key,date,period,cell(evidence),cell(title)))
    print('Private table written for local processing.')


def select(path, decision, bulk=None):
    if bulk and (decision,bulk) not in {('work','listed'),('work','window'),('job','jobs')}:
        raise ValueError('Invalid bulk approval')
    chosen=[]
    with path.open(encoding='utf-8-sig',newline='') as f:
        for row in csv.DictReader(f,delimiter='\t'):
            label=row['decision'].strip().lower()
            if label not in ('','work','skip','main','job'):
                raise ValueError('Unknown decision. Check the private table.')
            evidence=row['evidence']
            group=(bulk=='listed' and evidence in ('listed: review','listed: worker','listed: job')
                   or bulk=='window' and evidence=='last update only' and row['period']=='in window'
                   or bulk=='jobs' and evidence=='listed: job')
            if label!=decision and not (not label and group):
                continue
            if not THREAD.fullmatch(row['id']):
                raise ValueError('Invalid selected ID')
            chosen.append(row['id'])
    print('Selected:',len(set(chosen)))
    return list(dict.fromkeys(chosen))


def review(folder, out, unresolved):
    subset=set(json.loads(unresolved.read_bytes())['unresolved']) if unresolved else None
    rows=[];bad=0
    for path in sorted(folder.glob('*.json')):
        if path.is_symlink():continue
        try:
            doc=json.loads(path.read_bytes());key=doc['id']
            if not THREAD.fullmatch(key):raise ValueError()
            if subset is not None and key not in subset:continue
            messages=doc['messages']
            first=messages[0] if messages else {}
            initial=first.get('meta') or {}
            flags=[k for k in ('fromExecutorThreadID','generatedByPlugin','fromAutomation','scheduleID',
                               'fromSubagentToolUseID') if initial.get(k)]
            dates=[]
            for m in messages:
                if m.get('createdAt') and m.get('role') in ('user','assistant'):
                    day=dt.datetime.fromisoformat(m['createdAt']).astimezone(dt.timezone.utc).date()
                    if START<=day<END:dates.append(day)
                if m.get('role')!='user':continue
                meta=m.get('meta') or {}
                if meta.get('fromUserID') and meta['fromUserID']!=doc.get('creatorUserID'):continue
                for name in ('fromDeviceID','fromExecutorClient','fromReviewWidget'):
                    if meta.get(name):flags.append(name)
                if (m.get('userState') or {}).get('localRunnerIDs'):flags.append('local runner context')
            if initial.get('automationType')=='schedule':flags.append('scheduled')
            if (doc.get('meta') or {}).get('imported'):flags.append('imported')
            rows.append((key,str(min(dates)) if dates else '', 'in window' if dates else 'no dated events in window',
                         ', '.join(sorted(set(flags))) or 'origin unknown',doc.get('title')))
        except (ValueError,KeyError,AttributeError,TypeError,OverflowError,OSError):
            bad+=1
    print('Exports not readable for review:',bad)
    table(out,rows)


def candidates(metadata, reference, checked=False):
    # Keep later updates for review: these conversations may have started earlier.
    rows=[]
    for key in metadata.keys() | reference.keys():
        date,title=metadata.get(key,('',''))
        period='unknown' if not date else 'before' if date<str(START) else 'later' if date>=str(END) else 'in window'
        if key not in metadata:
            reason='usage only: check owner'
        elif key in reference:
            reason='listed: '+reference[key]
        elif period=='before':
            continue
        else:
            reason='not in usage' if checked or reference else 'last update only'
        rows.append((key,date,period,reason,title))
    # Put exceptions first. Sorting never approves a row.
    return sorted(rows,key=lambda r:(r[3] in ('listed: worker','listed: job'),r[3],r[2]=='in window',r[1],r[0]))


def discover(table_path=None, usage=None):
    # Offset pagination can duplicate and omit rows across page boundaries. Do
    # not stop at an old entry: the list isn't strictly sorted by update date.
    found = set()
    metadata = {}
    def remember(page):
        for row in page:
            key=row['id']
            stamp=(row.get('updatedAt') or row.get('updated') or '')[:10]
            previous=metadata.get(key,('',''))
            metadata[key]=(max(previous[0],stamp),row.get('title') or previous[1])
            found.add(key)
    for size in (500, 250):  # agent-default (not a user rule): 2026-12-13. Two page sizes for independent boundaries.
        offset = 0
        previous = None
        while True:
            page = amp('list', '--include-archived', '--limit', str(size), '--offset', str(offset))
            if not page:
                break
            current = {row['id'] for row in page}
            if previous == current:
                raise RuntimeError('Amp repeated a whole page. Inventory incomplete.')
            previous = current
            remember(page)
            offset += len(page)
    print('Distinct IDs from full lists:', len(found))
    # Search also indexes archived virtual sessions omitted by list. Search is
    # capped by the service at 100, even when --limit is set to 500. An update
    # after the period can belong to a thread with earlier work.
    saturated = 0
    today = dt.datetime.now(dt.timezone.utc).date()
    day = START
    while day <= today:
        following = day + dt.timedelta(days=1)
        for archived in ('true', 'false'):
            query = f'author:me after:{day} before:{following} archived:{archived}'
            rows = amp('search', query, '--limit', '100')
            saturated += len(rows) >= 100
            remember(rows)
        day = following
    print('Distinct candidates across all dates:', len(found), 'searches at result limit:', saturated)
    print('Not proof of completeness. Reconcile with your own usage records and local launches.')
    reference, total = usage_matches(usage, found) if usage else ({}, 0)
    if usage:
        missing = total - len(reference.keys() & found)
        print('Independent records:',total,'not found by CLI:',missing)
        if missing == total:
            print('No matches. Check your selected name and Amp account before exporting.')
        if missing and usage.suffix.lower() == '.json':
            print('The built-in check counts missing threads but cannot recover their IDs. Check local launches or your own usage CSV.')
    else:
        print('Discovery unverified. No independent usage record supplied.')
    if table_path:
        rows=candidates(metadata,reference,checked=bool(usage))
        table(table_path,rows)
        from collections import Counter
        print('Private review groups:',dict(Counter(r[3] for r in rows)))
        print('By last update:',dict(Counter(r[2] for r in rows)))
    return sorted(found)


def export_threads(approved, folder):
    if not isinstance(approved, list) or not approved or not all(THREAD.fullmatch(k) for k in approved):
        raise ValueError('Supply an approved work ID list, starting with a known thread you created.')
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if folder.is_symlink() or folder.stat().st_mode & 0o077:
        raise ValueError('Use a private directory')
    keys = list(dict.fromkeys(approved))
    if any(p.stem not in keys or p.is_symlink() or p.stat().st_mode & 0o077 for p in folder.glob('*.json')):
        raise ValueError('Unexpected files in export folder')

    def fetch(key, owner):
        dest = folder / (key+'.json')
        try:
            cached = dest.is_file()
            if cached:
                raw = dest.read_bytes()
            else:
                # agent-default (not a user rule): 2026-12-13. Limit a stalled CLI, not a measured run.
                result = subprocess.run(['amp','threads','export',key], stdin=subprocess.DEVNULL,
                                        capture_output=True, timeout=120)
                if result.returncode:
                    return None
                raw = result.stdout
            doc = json.loads(raw)
            creator = doc.get('creatorUserID')
            if (doc.get('id') != key or not creator or owner and creator != owner
                    or not isinstance(doc.get('messages'),list)):
                return None
            if not cached:
                with dest.open('xb') as file:
                    file.write(raw)
            return creator
        except (ValueError, AttributeError, subprocess.TimeoutExpired):
            return None
    owner = fetch(keys[0],None)
    if not owner:
        raise ValueError('Could not validate your first approved export')
    # agent-default (not a user rule): 2026-12-13. Limit concurrent CLI reads.
    with ThreadPoolExecutor(max_workers=4) as pool:
        failures = [k for k,v in zip(keys[1:],pool.map(lambda k:fetch(k,owner),keys[1:])) if not v]
    print('Approved:',len(keys),'verified:',len(keys)-len(failures),'failed or wrong owner:',len(failures))
    return failures


def parent_links(folder, jobs=()):
    created, last, pending, known = {}, {}, set(), {}
    for path in sorted(folder.glob('*.json')):
        if path.is_symlink():
            continue
        try:
            doc = json.loads(path.read_bytes())
            key = doc['id']
            if not THREAD.fullmatch(key):
                raise ValueError('Invalid export ID')
            messages = doc['messages']
            if not messages:
                continue
            meta = messages[0].get('meta') or {}
            start = doc['created']
            if not isinstance(start,(int,float)):raise ValueError()
            stop = max([start] + [dt.datetime.fromisoformat(m['createdAt']).timestamp()*1000
                                 for m in messages if len(messages)>1 and m.get('createdAt')])
            if meta.get('fromExecutorThreadID'):
                known[key] = meta['fromExecutorThreadID']
            elif key not in jobs and (meta.get('generatedByPlugin') or meta.get('fromAutomation')):
                pending.add(key)
            created[key],last[key]=start,stop
        except (ValueError,KeyError,AttributeError,TypeError,OverflowError,OSError):
            print('Skipped an invalid export. Run the private review to check it.')
    # An index for possible parents only. Query single-message launches as
    # well: a launcher can have no reply. Only trust positive server evidence.
    asked = set()
    links = {}
    full = 0
    for child in sorted(pending, key=created.get):
        if child in links:
            continue
        possible = (k for k in created if k != child and k not in asked and
                    created[k] <= created[child] and (last[k] == created[k] or created[child] <= last[k]))
        for key in sorted(possible, key=created.get, reverse=True):
            asked.add(key)
            try:
                rows = amp('search', f'author:me parent:{key}', '--limit', '100')
            except (RuntimeError,ValueError,subprocess.TimeoutExpired):
                print('Parent search incomplete. Retaining',len(links),'matches. Retry with a new filename.')
                return links
            full += len(rows) >= 100
            for row in rows:
                c = row['id']
                if c in pending:
                    if c in links and links[c] != key:
                        raise ValueError('Conflicting server parents. Review locally.')
                    links[c] = key
            if child in links:
                break
    print('Native links:', len(known), 'additional parent matches:', len(links),
          'unresolved plugin or automation origins:', len(pending-links.keys()), 'capped searches:', full)
    return links


# The page builder fills this with one-way checks, never source IDs, dates or titles.
STUDY = {}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    cmd = parser.add_subparsers(dest='step', required=True)
    usage=cmd.add_parser('usage',help='Write your independent study check for both index and report.py')
    usage.add_argument('person',type=str.lower,choices=sorted(STUDY))
    usage.add_argument('out',type=Path)
    index=cmd.add_parser('index')
    index.add_argument('out',type=Path)
    index.add_argument('--table',type=Path)
    index.add_argument('--usage',type=Path,help='Study check JSON or single-person usage CSV with Person, Date, Thread ID and optional Role')
    r=cmd.add_parser('review')
    r.add_argument('folder',type=Path)
    r.add_argument('out',type=Path)
    r.add_argument('--unresolved',type=Path)
    s=cmd.add_parser('select')
    s.add_argument('table',type=Path)
    s.add_argument('decision',choices=['work','main','job'])
    s.add_argument('out',type=Path)
    s.add_argument('--bulk',choices=['listed','window','jobs'],help='Select a group within the requested work scope. Explicit decisions override it.')
    export = cmd.add_parser('export')
    export.add_argument('approved',type=Path)
    export.add_argument('folder',type=Path)
    export.add_argument('out',type=Path)
    p = cmd.add_parser('parents')
    p.add_argument('folder', type=Path)
    p.add_argument('out', type=Path)
    p.add_argument('--jobs', type=Path, help='Private JSON list of confirmed scheduled jobs')
    args = parser.parse_args()
    if args.step == 'usage':
        if args.out.suffix.lower() != '.json':
            parser.error('Use a .json output filename')
        result = dict(schema='work-patterns/2/amp-check', person=args.person, checks=STUDY[args.person])
        print('Independent usage records:', len(result['checks']))
    elif args.step == 'index':
        result = discover(args.table,args.usage)
    elif args.step == 'review':
        review(args.folder,args.out,args.unresolved)
        return
    elif args.step == 'select':
        result = select(args.table,args.decision,args.bulk)
    elif args.step == 'export':
        result = export_threads(json.loads(args.approved.read_bytes()),args.folder)
    else:
        jobs = set(json.loads(args.jobs.read_bytes())) if args.jobs else set()
        result = parent_links(args.folder,jobs)
    with args.out.open('x') as file:
        json.dump(result, file)
    print('Private local inventory only. Do not upload this file.')


if __name__ == '__main__':
    main()
