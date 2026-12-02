#!/usr/bin/env python3
"""One-off, local Apple Journal extraction. Writes review artifacts, never a live DB.

Observed format: Entries/*.html with pageHeader/title/bodyText divs and
Resources/<attachment UUID>.json containing url or mediaURL/albumName/artistName.
Only Apple Music attachments are candidates. No journal text is sent to a service.
"""
import os
os.umask(0o077)

import argparse
import csv
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sqlite3
import unicodedata
from datetime import datetime, timezone
from urllib.parse import urlparse, parse_qs, unquote
from zoneinfo import ZoneInfo

class JournalHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.divs = []
        self.parts = {'pageHeader': [], 'title': [], 'bodyText': []}
        self.assets = []
        self.links = []
        self.blocked = 0
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ('script', 'style'): self.blocked += 1
        if tag == 'div':
            classes = attrs.get('class', '').split()
            self.divs.append(classes)
            if 'gridItem' in classes and attrs.get('id'):
                self.assets.append({'id': attrs['id'], 'classes': classes})
        if tag == 'a' and attrs.get('href'): self.links.append(attrs['href'])
        if tag == 'br' and self.in_notes(): self.parts['bodyText'].append('\n')
    def handle_endtag(self, tag):
        if tag in ('script', 'style'): self.blocked = max(0, self.blocked - 1)
        if tag in ('p', 'li', 'blockquote') and self.in_notes(): self.parts['bodyText'].append('\n')
        if tag == 'div' and self.divs: self.divs.pop()
    def in_notes(self):
        return any('bodyText' in c for c in self.divs) and not any('gridItem' in c for c in self.divs)
    def handle_data(self, value):
        if self.blocked: return
        for key in ('pageHeader', 'title'):
            if any(key in c for c in self.divs): self.parts[key].append(value)
        if self.in_notes(): self.parts['bodyText'].append(value)
    def text(self, key):
        # Remove attachment zero-width placeholders, preserve paragraph breaks.
        value = ''.join(self.parts[key]).replace('\u200b', '').replace('\xa0', ' ')
        return '\n'.join(line.strip() for line in value.splitlines() if line.strip()).strip()

def safe_file(root, path):
    target = path.resolve()
    if not target.is_relative_to(root.resolve()): raise ValueError('Resource path escapes export directory')
    if target.stat().st_size > 10_000_000: raise ValueError('Unexpectedly large metadata/HTML file')
    return target

def music_id(url):
    parsed = urlparse(url)
    if parsed.scheme != 'https' or parsed.hostname != 'music.apple.com': return None
    parts = parsed.path.rstrip('/').split('/')
    if 'album' not in parts or not parts[-1].isdigit(): return None
    song = parse_qs(parsed.query).get('i', [None])[0]
    return (song if song and song.isdigit() else parts[-1], 'song' if song else 'album')

def identity(record):
    normalize = lambda s: unicodedata.normalize('NFKC', s).strip().lower()
    return json.dumps([record['kind'], normalize(record['artist']), normalize(record['title']), normalize(record['album']) if record['kind'] == 'song' else ''], ensure_ascii=False, separators=(',', ':'))

def extract(root, catalog, zone):
    candidates, skipped = [], []
    for path in sorted((root / 'Entries').glob('*.html')):
        raw = safe_file(root, path).read_text(encoding='utf-8')
        parser = JournalHTML(); parser.feed(raw)
        music, other = {}, []
        for asset in parser.assets:
            if not re.fullmatch(r'[A-Fa-f0-9-]{36}', asset['id']): continue
            metadata_path = root / 'Resources' / (asset['id'] + '.json')
            metadata = json.loads(safe_file(root, metadata_path).read_text()) if metadata_path.exists() else {}
            url = metadata.get('mediaURL', metadata.get('url', ''))
            key = music_id(url)
            if key:
                artwork_files = [str(p.relative_to(root)) for p in (root/'Resources').glob(asset['id']+'.*') if p.suffix.lower() in ('.heic','.jpeg','.jpg','.png')]
                music[key] = {'url': url, 'metadata': metadata, 'local_artwork': artwork_files}
            else: other.append(asset['classes'])
        for url in parser.links:
            key = music_id(url)
            if key and key not in music: music[key] = {'url': url, 'metadata': {}, 'local_artwork': []}
        if not music:
            # Do not reproduce unrelated personal prose in the generated report.
            skipped.append({'source_file': str(path.relative_to(root)), 'reason':'No Apple Music attachment or album link', 'entry_date':parser.text('pageHeader')})
            continue
        original_date = parser.text('pageHeader')
        try:
            day = datetime.strptime(original_date, '%A, %B %d, %Y').date().isoformat()
            # The export contains dates only. Noon is an explicit proposed convention,
            # not a claim that the original journal entry was written at this time.
            proposed = datetime.fromisoformat(day+'T12:00:00').replace(tzinfo=ZoneInfo(zone)).astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        except ValueError: day, proposed = '', None
        for (catalog_id, kind), info in music.items():
            local = info['metadata']; remote = catalog.get(catalog_id, {})
            title = local.get('albumName') if kind == 'album' else remote.get('trackName')
            title = title or remote.get('collectionName' if kind == 'album' else 'trackName', '')
            artist = local.get('artistName') or remote.get('artistName', '')
            album = local.get('albumName') or remote.get('collectionName', '')
            notes = parser.text('bodyText')
            flags = []
            if not title or not artist: flags.append('missing_catalog_metadata')
            if len(music) > 1: flags.append('multiple_albums_share_one_note')
            if other: flags.append('mixed_non_music_attachments')
            if not proposed: flags.append('unparsed_date')
            if not notes: flags.append('no_written_review')
            candidate = {'source_file': str(path.relative_to(root)), 'source_sha256': hashlib.sha256(raw.encode()).hexdigest(), 'source_title':parser.text('title'), 'original_date':day, 'original_date_label':original_date, 'date_precision':'day', 'timestamp_policy':f'Proposed noon in {zone}; original clock time is not exported', 'status':'needs_review' if flags else 'ready', 'review_flags':flags, 'approved':False,
                'record':{'genre':remote.get('primaryGenreName',''), 'kind':kind,'title':title,'artist':artist,'album':album,'notes':notes,'artwork_url':remote.get('artworkUrl100','').replace('100x100bb','600x600bb'),'music_url':info['url'],'catalog_id':catalog_id,'created_at':proposed,'updated_at':proposed},
                'local_artwork':info['local_artwork']}
            if title and artist: candidate['identity_key'] = identity(candidate['record'])
            candidates.append(candidate)
    groups = {}
    for candidate in candidates:
        if candidate.get('identity_key'): groups.setdefault(candidate['identity_key'], []).append(candidate)
    # User approved merging these two specific reviews. Other duplicates remain flagged.
    approved_sources = {'Entries/2026-02-23.html', 'Entries/2026-02-26_(1).html'}
    for group in groups.values():
        if len(group)>1:
            if len(group) == 2 and {c['source_file'] for c in group} == approved_sources:
                first, second = sorted(group, key=lambda c: c['original_date'])
                first['record']['notes'] = f"{first['original_date']}: {first['record']['notes']}\n\n{second['original_date']}: {second['record']['notes']}"
                first['record']['updated_at'] = second['record']['updated_at']
                first['merged_sources'] = [{'source_file': c['source_file'], 'source_sha256': c['source_sha256'], 'original_date': c['original_date']} for c in (first, second)]
                candidates.remove(second)
            else:
                for candidate in group:
                    candidate['status']='needs_review'; candidate['review_flags'].append('duplicate_album_reviews_require_merge')
    return candidates, skipped

def validate_schema(candidates, migration):
    """Dry-run on an isolated in-memory SQLite DB, including retry safety."""
    db = sqlite3.connect(':memory:'); 
    for file in sorted(migration.parent.glob('*.sql')): db.executescript(file.read_text())
    db.execute("INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES('migration-preview','preview@example.test','admin','2026-01-01','2026-01-01')")
    ready = [c for c in candidates if c['status']=='ready']
    for _ in range(2):
        for c in ready:
            r = c['record']
            db.execute('INSERT INTO entries(id,user_id,kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,identity_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,identity_key) DO NOTHING', (c['source_sha256']+'-'+r['catalog_id'],'migration-preview',r['kind'],r['title'],r['artist'],r['album'],r['notes'],r['artwork_url'],r['music_url'],r['catalog_id'],r['genre'],c['identity_key'],r['created_at'],r['updated_at']))
    actual = db.execute('SELECT count(*) FROM entries').fetchone()[0]
    assert actual==len(ready), 'Dry-run duplicate handling failed'
    for c in ready:
        row = db.execute('SELECT notes,created_at,updated_at FROM entries WHERE identity_key=?', (c['identity_key'],)).fetchone()
        assert row == (c['record']['notes'], c['record']['created_at'], c['record']['updated_at'])
    db.close()
    return {'validated_records':len(ready),'notes_and_dates_preserved':True,'retry_did_not_duplicate':True,'database':'isolated in-memory SQLite; no application data written'}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('export',type=Path);p.add_argument('--output',type=Path,default=Path('private/apple-journal'))
    p.add_argument('--catalog-cache',type=Path);p.add_argument('--timezone',default='America/Chicago')
    args=p.parse_args(); catalog={}
    if args.catalog_cache:
        for r in json.loads(args.catalog_cache.read_text()).get('results',[]):
            key = r.get('trackId') if r.get('wrapperType')=='track' else r.get('collectionId')
            if key: catalog[str(key)]=r
    candidates,skipped=extract(args.export,catalog,args.timezone)
    validation=validate_schema(candidates,Path(__file__).resolve().parents[1]/'migrations/0001_initial.sql')
    summary={'source_entries':len(list((args.export/'Entries').glob('*.html'))),'music_entries':len({source['source_file'] for c in candidates for source in c.get('merged_sources', [c])}),'candidate_records':len(candidates),'ready_records':sum(c['status']=='ready' for c in candidates),'needs_review_records':sum(c['status']=='needs_review' for c in candidates),'excluded_entries':len(skipped),'imported_records':0,'date_policy':f'Date-only export; proposed timestamps at noon in {args.timezone}', 'validation':validation}
    out=args.output;out.mkdir(parents=True,exist_ok=True)
    for name,data in [('candidates.json',candidates),('excluded.json',skipped),('summary.json',summary),('catalog-ids.json',sorted(set(c['record']['catalog_id'] for c in candidates)))]:
        target=out/name;target.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n');target.chmod(0o600)
    with (out/'review.csv').open('w',newline='') as f:
        writer=csv.writer(f);writer.writerow(['status','date','artist','title','genre','notes','review_flags','source_file'])
        for c in candidates:
            # Guard spreadsheet formula interpretation while keeping JSON text exact.
            safe=lambda v: "'"+v if v.startswith(('=','+','-','@','\t','\r')) else v
            writer.writerow([safe(str(x)) for x in [c['status'],c['original_date'],c['record']['artist'],c['record']['title'],c['record']['genre'],c['record']['notes'],', '.join(c['review_flags']),c['source_file']]])
    esc=html.escape
    rows=[]
    for c in sorted(candidates,key=lambda c:c['original_date'],reverse=True):
        r=c['record'];source=(args.export/c['source_file']).resolve().as_uri()
        title=r['title'] or '(catalog metadata needed)'
        rows.append(f'<article><div class="meta">{esc(c["original_date"])} · {esc(c["status"])}</div><h2>{esc(title)}</h2><h3>{esc(r["artist"] or "Artist unresolved")} · {esc(r["genre"] or "Genre not available")}</h3><p>{esc(r["notes"])}</p><div class="flags">{esc(", ".join(c["review_flags"]))}</div><a href="{esc(r["music_url"])}" target="_blank" rel="noreferrer">Apple Music</a> · <a href="{esc(source)}">Original entry</a></article>')
    review='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Apple Journal music extraction — private review</title><style>body{font:16px/1.6 system-ui;margin:40px auto;max-width:850px;padding:0 20px;background:#f7f8f4;color:#25332e}h1{font:36px Georgia}h2{font:26px Georgia;margin:5px 0}h3{font-weight:500;margin:5px 0;color:#58704c}article{background:white;border:1px solid #dfe4db;padding:24px;margin:20px 0;border-radius:8px}p{white-space:pre-wrap}.meta{font-size:13px;color:#66735e}.flags{color:#9c492b;font-size:14px}a{color:#365e3e}</style>'
    review+=f'<h1>Music from your journal.</h1><p>{summary["music_entries"]} music entries · {summary["ready_records"]} ready records · {summary["needs_review_records"]} needing review · {len(skipped)} unrelated entries excluded.</p><p>Private extraction preview. Nothing has been imported. Notes remain local. Dates contain no original clock time; proposed database timestamps use noon in {esc(args.timezone)}. Metadata lookups use only catalog IDs. Review entries with flags before any import.</p>'+''.join(rows)+'</html>'
    (out/'review.html').write_text(review);(out/'review.html').chmod(0o600)
    print(json.dumps(summary,indent=2));print(f'Review: {out / "review.html"}')
if __name__=='__main__':main()
