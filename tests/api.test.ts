import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { TestRuntime as Miniflare } from './runtime'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
let mf:InstanceType<typeof Miniflare>, db:any
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const origin='http://localhost'
const record={kind:'album',title:'Kind of Blue',artist:'Miles Davis',notes:'Listen for the space.',artwork_url:'https://example.com/cover.jpg'}
async function call(path:string,method='GET',body?:unknown,auth='admin-session',headers:Record<string,string>={}) {
  return mf.dispatchFetch(origin+path,{method,redirect:'manual',headers:{'Content-Type':'application/json',Origin:origin,...(auth?{Cookie:`mj_session=${auth}`} : {}),...headers},body:body===undefined?undefined:JSON.stringify(body)})
}
beforeAll(async()=>{
  mf=new Miniflare({modules:true,scriptPath:'.test/worker.js',compatibilityDate:'2025-11-25',d1Databases:['DB'],bindings:{APP_ORIGIN:origin,DEV_AUTH:'true'}})
  db=await mf.getD1Database('DB')
  // exec handles multi-statement SQL, including the last-administrator trigger.
  for (const file of readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort()) await db.exec(readFileSync('migrations/'+file,'utf8').replaceAll('\n',' '))
  for(const [id,role] of [['admin','admin'],['alice','user'],['bob','user']]){
    await db.prepare('INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES(?,?,?,?,?)').bind(id,`${id}@example.com`,role,new Date().toISOString(),new Date().toISOString()).run()
    await db.prepare('INSERT INTO sessions VALUES(?,?,?)').bind(digest(`${id}-session`),id,Date.now()+86400000).run()
  }
})
afterAll(async()=>{await mf?.dispose()})
describe('private journal API',()=>{
  it('lists OpenRouter activity only for the signed-in account',async()=>{
    await db.prepare('INSERT INTO openrouter_calls(id,user_id,requested_at,model,requested_model,cost,result,error) VALUES(?,?,?,?,?,?,?,?)').bind('call-alice','alice','2026-12-25T10:00:00.000Z','deepseek/model','~deepseek/model',0.001,'{"ok":true}','').run()
    await db.prepare('INSERT INTO openrouter_calls(id,user_id,requested_at,model,requested_model,cost,result,error) VALUES(?,?,?,?,?,?,?,?)').bind('call-bob','bob','2026-12-25T11:00:00.000Z','vision/model','vision/model',null,'','HTTP 404').run()
    const alice=await (await call('/api/openrouter/calls','GET',undefined,'alice-session')).json() as any
    const bob=await (await call('/api/openrouter/calls','GET',undefined,'bob-session')).json() as any
    expect(alice.calls.map((row:any)=>row.id)).toEqual(['call-alice'])
    expect(alice.calls[0]).toMatchObject({model:'deepseek/model',cost:0.001,result:'{"ok":true}',error:''})
    expect(bob.calls.map((row:any)=>row.id)).toEqual(['call-bob'])
  })
  it('stores, lists, edits, and deletes records only for their owner',async()=>{
    const payload={artist:'Nina Simone',title:'Pastel Blues',label:'Philips',catalog_number:'PHS 600-187',barcode:'0077771234567',year:1965,country:'US',format:'Vinyl',genre:'Jazz',cover_url:'https://example.com/pastel.jpg',media_condition:'VG+',sleeve_condition:'VG',notes:'First copy'}
    const created=await call('/api/records','POST',payload,'alice-session');expect(created.status).toBe(201);const {record}=await created.json() as any
    expect(record.genre).toBe('Jazz')
    const listed=await (await call('/api/records','GET',undefined,'alice-session')).json() as any
    expect(listed.records).toHaveLength(1)
    expect(listed.genres).toEqual(['Jazz'])
    const byGenre=await (await call('/api/records?genre=Jazz','GET',undefined,'alice-session')).json() as any
    expect(byGenre.records).toHaveLength(1)
    expect(byGenre.genres).toEqual(['Jazz'])
    const otherGenre=await (await call('/api/records?genre=Rock','GET',undefined,'alice-session')).json() as any
    expect(otherGenre.records).toHaveLength(0)
    expect(otherGenre.genres).toEqual(['Jazz'])
    for(const who of ['bob-session','admin-session']){expect((await (await call('/api/records','GET',undefined,who)).json() as any).records).toHaveLength(0);expect((await call(`/api/records/${record.id}`,'PUT',{...payload,notes:'not yours'},who)).status).toBe(404);expect((await call(`/api/records/${record.id}`,'DELETE',undefined,who)).status).toBe(404)}
    const edited=await (await call(`/api/records/${record.id}`,'PUT',{...payload,notes:'Second listen'},'alice-session')).json() as any;expect(edited.record.notes).toBe('Second listen')
    expect((await call(`/api/records/${record.id}`,'DELETE',undefined,'alice-session')).status).toBe(200)
    expect((await (await call('/api/records','GET',undefined,'alice-session')).json() as any).records).toHaveLength(0)
  })
  it('exports journal entries and vinyl records only for the signed-in account', async () => {
    const payload={artist:'Nina Simone',title:'Pastel Blues',label:'Philips',catalog_number:'PHS 600-187',barcode:'0077771234567',year:1965,country:'US',format:'Vinyl',genre:'Jazz',cover_url:'https://example.com/pastel.jpg',media_condition:'VG+',sleeve_condition:'VG',notes:'First copy'}
    const {record:owned}=await (await call('/api/records','POST',payload,'alice-session')).json() as any
    await call('/api/records','POST',{...payload,title:'Other copy'},'bob-session')
    const alice=await (await call('/api/export','GET',undefined,'alice-session')).json() as any
    const bob=await (await call('/api/export','GET',undefined,'bob-session')).json() as any
    expect(alice.records).toHaveLength(1)
    expect(alice.records[0]).toMatchObject({id:owned.id,artist:'Nina Simone',title:'Pastel Blues',genre:'Jazz',notes:'First copy',review_id:null})
    expect(bob.records.map((row:any)=>row.title)).toEqual(['Other copy'])
    const admin=await (await call('/api/export','GET',undefined,'admin-session')).json() as any
    expect(admin.records).toEqual([])
  })
  it('validates record fields',async()=>{
    expect((await call('/api/records','POST',{artist:'',title:'Missing artist'},'alice-session')).status).toBe(400)
  })
  it('requires authentication and has a non-authenticated config endpoint',async()=>{
    expect((await call('/api/entries','GET',undefined,'')).status).toBe(401)
    expect((await call('/api/config','GET',undefined,'')).status).toBe(200)
  })
  it('isolates entries, exports, edits, and deletion across users, even admins',async()=>{
    const response=await call('/api/entries','POST',record,'alice-session'); expect(response.status).toBe(201)
    const {entry}=await response.json() as any
    for(const who of ['bob-session','admin-session']){
      const list=await (await call('/api/entries','GET',undefined,who)).json() as any; expect(list.entries).toHaveLength(0)
      const exported=await (await call('/api/export','GET',undefined,who)).json() as any; expect(exported.entries).toHaveLength(0)
      expect((await call(`/api/entries/${entry.id}`,'PUT',{...record,notes:'stolen'},who)).status).toBe(404)
      expect((await call(`/api/entries/${entry.id}`,'DELETE',undefined,who)).status).toBe(404)
    }
    expect((await call('/api/entries','POST',record,'bob-session')).status).toBe(201)
    const own=await (await call(`/api/entries/${entry.id}`,'PUT',{...record,notes:'Changed note'},'alice-session')).json() as any
    expect(own.entry.notes).toBe('Changed note'); expect(own.entry.created_at).toBe(entry.created_at)
  })
  it('stores, filters, edits, and exports genres per user',async()=>{
    const made=await (await call('/api/entries','POST',{...record,title:'Genre test',genre:'Jazz'},'alice-session')).json() as any
    let listing=await (await call('/api/entries?genre=Jazz','GET',undefined,'alice-session')).json() as any
    expect(listing.entries.map((e:any)=>e.id)).toContain(made.entry.id); expect(listing.genres).toContain('Jazz')
    expect((await (await call('/api/entries?genre=Jazz','GET',undefined,'admin-session')).json() as any).entries).toHaveLength(0)
    await call(`/api/entries/${made.entry.id}`,'PUT',{...record,title:'Genre test',genre:'Fusion'},'alice-session')
    const exported=await (await call('/api/export','GET',undefined,'alice-session')).json() as any
    expect(exported.entries.find((e:any)=>e.title==='Genre test').genre).toBe('Fusion')
  })
  it('returns consistent totals with metadata enabled or omitted across filters', async () => {
    for (const filter of ['', '&kind=album', '&genre=Fusion', '&q=Changed%20note', '&q=unmatched']) {
      const full = await (await call('/api/entries?metadata=1' + filter, 'GET', undefined, 'alice-session')).json() as any
      const lean = await (await call('/api/entries?metadata=0' + filter, 'GET', undefined, 'alice-session')).json() as any
      expect(lean.total).toBe(full.total)
      expect(lean.entries).toEqual(full.entries)
      expect(lean).not.toHaveProperty('stats')
      expect(lean).not.toHaveProperty('genres')
      expect(full.stats.total).toBeGreaterThanOrEqual(full.total)
    }
    const empty = await (await call('/api/entries')).json() as any
    expect(empty.stats).toEqual({total:0, albums:0, songs:0, with_notes:0})
    expect((await call('/api/entries?sort=__proto__')).status).toBe(200)
  })
  it('handles concurrent duplicate captures without overwriting notes or dates',async()=>{
    const a=await (await call('/api/entries','POST',{...record,title:'Blue Train'},'alice-session')).json() as any
    const replies=await Promise.all(Array.from({length:4},()=>call('/api/capture','POST',{...record,title:'  BLUE TRAIN ',notes:'do not overwrite'},'alice-session')))
    for(const r of replies) { expect(r.status).toBe(200); const data=await r.json() as any; expect(data.created).toBe(false); expect(data.entry.notes).toBe(record.notes); expect(data.entry.id).toBe(a.entry.id); expect(data.entry.updated_at).toBe(a.entry.updated_at) }
  })
  it('supports search, type filtering, sort, update, and deletion',async()=>{
    const created=await (await call('/api/entries','POST',{...record,kind:'song',title:'So What',album:'Kind of Blue',notes:'Modal harmony'},'alice-session')).json() as any
    const list=await (await call('/api/entries?q=modal&kind=song&sort=artist','GET',undefined,'alice-session')).json() as any
    expect(list.entries).toHaveLength(1); expect(list.entries[0].id).toBe(created.entry.id)
    expect((await call(`/api/entries/${created.entry.id}`,'DELETE',undefined,'alice-session')).status).toBe(200)
    expect((await call(`/api/entries/${created.entry.id}`,'DELETE',undefined,'alice-session')).status).toBe(404)
  })
  it('rejects missing fields, hostile URLs, excessive notes, bad JSON and large bodies',async()=>{
    expect((await call('/api/entries','POST',{title:'Missing artist'})).status).toBe(400)
    expect((await call('/api/entries','POST',{...record,music_url:'javascript:alert(1)'})).status).toBe(400)
    expect((await call('/api/entries','POST',{...record,notes:'x'.repeat(50001)})).status).toBe(400)
    expect((await call('/api/entries','POST',{...record,notes:'x'.repeat(90000)})).status).toBe(413)
    expect((await mf.dispatchFetch(origin+'/api/entries',{method:'POST',headers:{Origin:origin,Cookie:'mj_session=admin-session'},body:'{' })).status).toBe(400)
  })
  it('accepts the other loopback hostname only on the configured local port',async()=>{
    const r=await mf.dispatchFetch('http://localhost/auth/dev',{method:'POST',headers:{Origin:'http://127.0.0.1','Content-Type':'application/json'},body:'{}'});expect(r.status).toBe(200)
    const wrong=await mf.dispatchFetch('http://localhost/auth/dev',{method:'POST',headers:{Origin:'http://127.0.0.1:9999','Content-Type':'application/json'},body:'{}'});expect(wrong.status).toBe(403)
    await db.prepare("DELETE FROM sessions WHERE user_id='local-user'").run()
    await db.prepare("DELETE FROM authorized_accounts WHERE id='local-user'").run()
  })
  it('blocks cross-origin and missing-origin cookie writes',async()=>{
    expect((await call('/api/entries','POST',record,'admin-session',{Origin:'https://evil.example'})).status).toBe(403)
    expect((await call('/api/entries','POST',record,'admin-session',{Origin:''})).status).toBe(403)
  })
  it('returns a duplicate conflict instead of destroying data when an edit collides',async()=>{
    const created=await (await call('/api/entries','POST',{...record,title:'Another record'},'bob-session')).json() as any
    expect((await call(`/api/entries/${created.entry.id}`,'PUT',record,'bob-session')).status).toBe(409)
  })
})
describe('tokens and administration',()=>{
  let token:string,tokenId:string,otherId:string
  it('allows only admins to manage authorized accounts',async()=>{
    expect((await call('/api/admin/accounts','GET',undefined,'alice-session')).status).toBe(403)
    expect((await call('/api/admin/accounts','POST',{email:'friend@example.com'},'alice-session')).status).toBe(403)
    const r=await call('/api/admin/accounts','POST',{email:'friend@example.com',role:'user'}); expect(r.status).toBe(201); otherId=((await r.json()) as any).id
    expect((await call('/api/admin/accounts','POST',{email:'FRIEND@example.com'})).status).toBe(409)
  })
  it('creates hashed, capture-only tokens and never lists the secret',async()=>{
    const r=await call('/api/tokens','POST',{name:'My Mac'},'bob-session'); expect(r.status).toBe(201)
    const data=await r.json() as any; token=data.token;tokenId=data.id
    const stored=await db.prepare('SELECT token_hash FROM api_tokens WHERE id=?').bind(tokenId).first() as any
    expect(stored.token_hash).toBe(digest(token));expect(stored.token_hash).not.toBe(token)
    const listed=await (await call('/api/tokens','GET',undefined,'bob-session')).text(); expect(listed).not.toContain(token);expect(listed).not.toContain('token_hash')
    for(const path of ['/api/entries','/api/export','/api/tokens','/api/admin/accounts'])expect((await call(path,'GET',undefined,'',{Authorization:`Bearer ${token}`})).status).toBe(403)
    const captured=await call('/api/capture','POST',{...record,title:'Captured'},'',{Authorization:`Bearer ${token}`,Origin:''}); expect(captured.status).toBe(201); const receipt=await captured.json() as any; expect(Object.keys(receipt.entry)).toEqual(['id'])
    const duplicate=await (await call('/api/capture','POST',{...record,title:'Captured'},'',{Authorization:`Bearer ${token}`})).json() as any; expect(Object.keys(duplicate.entry)).toEqual(['id']); expect(duplicate.created).toBe(false)
  })
  it('does not let another user revoke a token',async()=>{
    await call(`/api/tokens/${tokenId}`,'DELETE',undefined,'alice-session')
    expect((await call('/api/capture','POST',{...record,title:'Captured'},'',{Authorization:`Bearer ${token}`})).status).toBe(200)
  })
  it('revokes tokens and invalidates existing sessions when disabling; retains notes',async()=>{
    expect((await call('/api/admin/accounts/bob','PATCH',{enabled:false,role:'user'})).status).toBe(200)
    expect((await call('/api/entries','GET',undefined,'bob-session')).status).toBe(401)
    expect((await call('/api/capture','POST',record,'',{Authorization:`Bearer ${token}`})).status).toBe(401)
    expect((await db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id=?').bind('bob').first() as any).n).toBe(0)
    expect((await db.prepare('SELECT count(*) AS n FROM entries WHERE user_id=?').bind('bob').first() as any).n).toBeGreaterThan(0)
    await call('/api/admin/accounts/bob','PATCH',{enabled:true,role:'user'})
    expect((await call('/api/entries','GET',undefined,'bob-session')).status).toBe(401)
    expect((await call('/api/capture','POST',record,'',{Authorization:`Bearer ${token}`})).status).toBe(401)
  })
  it('protects the last administrator transactionally and rolls back failed audit writes',async()=>{
    for(const data of [{enabled:false,role:'admin'},{enabled:true,role:'user'}])expect((await call('/api/admin/accounts/admin','PATCH',data)).status).toBe(409)
    expect((await call('/api/me')).status).toBe(200)
    const rows=await (await call('/api/admin/audit')).json() as any;expect(rows.events.length).toBeGreaterThan(0);expect(rows.events.some((r:any)=>r.target_id==='admin')).toBe(false)
    await call(`/api/admin/accounts/${otherId}`,'PATCH',{enabled:true,role:'admin'})
    expect((await call('/api/admin/accounts/admin','PATCH',{enabled:true,role:'user'})).status).toBe(200)
    expect((await call('/api/admin/accounts')).status).toBe(403)
  })
})
describe('login/session defenses',()=>{
  it('does not expose removed OAuth routes',async()=>{
    const r=await call('/auth/callback','GET',undefined,'');expect(r.status).toBe(404)
  })
  it('does not allow local development login on a public hostname',async()=>{
    const r=await mf.dispatchFetch('https://journal.example/auth/dev',{method:'POST',headers:{Origin:origin}});expect(r.status).toBe(404)
  })
  it('uses HttpOnly cookies locally and logout revokes the session',async()=>{
    const r=await call('/auth/dev','POST',{},'');expect(r.status).toBe(200);const cookie=r.headers.get('Set-Cookie')!;expect(cookie).toContain('HttpOnly');expect(cookie).toContain('SameSite=Lax')
    const session=cookie.split(';')[0].split('=')[1];expect((await call('/api/me','GET',undefined,session)).status).toBe(200)
    await call('/auth/logout','POST',{},session);expect((await call('/api/me','GET',undefined,session)).status).toBe(401)
  })
  it('rejects expired sessions',async()=>{
    await db.prepare('INSERT INTO sessions VALUES(?,?,?)').bind(digest('expired'),'alice',Date.now()-1).run()
    expect((await call('/api/me','GET',undefined,'expired')).status).toBe(401)
  })
})

it('rejects a stale tab using a different account cookie',async()=>{
  const response=await call('/api/entries','POST',record,'alice-session',{'X-Journal-User':'another-account'})
  expect(response.status).toBe(409)
  expect((await response.json() as any).error).toBe('Account changed. Please sign in again.')
})
