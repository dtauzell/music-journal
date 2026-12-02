#!/usr/bin/env python3
"""Prepare a reviewable D1 SQL import; never connects to or changes a database."""
import os
os.umask(0o077)

import argparse, json, hashlib, uuid
from pathlib import Path

def sql(value):
    if '\x00' in value: raise ValueError('NUL is not supported in SQL text')
    return "'" + value.replace("'", "''") + "'"

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--candidates',type=Path,default=Path('private/apple-journal/candidates.json'))
    p.add_argument('--email',required=True,help='Email address of an authorized account')
    p.add_argument('--output',type=Path,default=Path('private/apple-journal/import.sql'))
    args=p.parse_args()
    email=args.email.strip().lower()
    if email.count('@') != 1 or any(c.isspace() for c in email): p.error('Enter an authorized account email')
    candidates=json.loads(args.candidates.read_text())
    ready=[c for c in candidates if c['status']=='ready' and not c['review_flags']]
    seen=set(); rows=[]
    for c in ready:
        r=c['record']; key=c['identity_key']
        if key in seen: raise ValueError('Duplicate identity in ready candidates')
        seen.add(key)
        if not all(r.get(k) for k in ('title','artist','created_at','updated_at')): raise ValueError('Incomplete candidate')
        entry_id=str(uuid.uuid5(uuid.NAMESPACE_URL,'music-journal-import:'+email+':'+c['source_sha256']+':'+r['catalog_id']))
        values=[entry_id,r['kind'],r['title'],r['artist'],r['album'],r['notes'],r['artwork_url'],r['music_url'],r['catalog_id'],r.get('genre',''),key,r['created_at'],r['updated_at']]
        rows.append('INSERT INTO entries (id,user_id,kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,identity_key,created_at,updated_at) SELECT '+sql(values[0])+',id,'+','.join(map(sql,values[1:]))+' FROM authorized_accounts WHERE email='+sql(email)+' AND enabled=1 ON CONFLICT(user_id,identity_key) DO NOTHING;')
    # Existing entries keep their notes and manually chosen genres.
    for c in ready:
        genre=c['record'].get('genre','')
        if genre:
            rows.append('UPDATE entries SET genre='+sql(genre)+' WHERE genre=\'\' AND identity_key='+sql(c['identity_key'])+' AND user_id IN (SELECT id FROM authorized_accounts WHERE email='+sql(email)+' AND enabled=1);')
    content='-- REVIEW BEFORE EXECUTION. Existing notes and nonempty genres are never overwritten.\n-- Verify the intended enabled account exists and back up D1 first.\n-- Date-only entries use the proposed noon timestamps in the preview.\n'+'\n'.join(rows)+'\n'
    args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(content);args.output.chmod(0o600)
    print(json.dumps({'proposed_records':len(ready),'excluded_for_review':len(candidates)-len(ready),'email':email,'sql_file':str(args.output),'sha256':hashlib.sha256(content.encode()).hexdigest(),'executed':False},indent=2))
if __name__=='__main__': main()
