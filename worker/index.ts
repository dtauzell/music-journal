import { appleEntry, appleSearchUrl, appleLookupUrl, appleMusicReference, exactAppleEntry, type AppleResult } from '../shared/apple-catalog'
import { AppleWebSearchError, searchAppleMusicLink } from './apple-web-search'
import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { albumMusicians, musicianAlbums } from './musicbrainz'
import { suggestCatalogAlbums, RecommendationError } from './recommendations'
import { logOpenRouterCall, openRouterCost, openRouterModel } from './openrouter-log'

type Account = { id: string; email: string; role: 'admin' | 'user'; enabled: number }
type Env = { DB: D1Database; ASSETS: Fetcher; APP_ORIGIN: string; AUTH_PEPPER?: string; OPENROUTER_API_KEY?: string; OPENROUTER_VISION_MODEL?: string; OPENROUTER_VISION_FALLBACK_MODEL?: string; DISCOGS_TOKEN?: string; DEV_APPLE_WEB_SEARCH_FIRST?: string; DEV_AUTH?: string }
type Vars = { user: Account; tokenId?: string }
const app = new Hono<{ Bindings: Env; Variables: Vars }>()
const now = () => new Date().toISOString()
const id = () => crypto.randomUUID()
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
export const hash = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), b => b.toString(16).padStart(2, '0')).join('')
const fail = (status: 400 | 401 | 403 | 404 | 409 | 502 | 503, message: string): never => { throw new HTTPException(status, { message }) }
function devAllowed(env: Env, url: string) {
  if (env.DEV_AUTH !== 'true') return false
  const requestHost = new URL(url).hostname, appHost = new URL(env.APP_ORIGIN).hostname
  const loopback = (host:string) => ['127.0.0.1','localhost'].includes(host)
  const privateHost = (host:string) => {
    const octets=host.split('.').map(Number)
    return octets.length===4 && octets.every(n=>Number.isInteger(n)&&n>=0&&n<=255) &&
      (octets[0]===10 || octets[0]===192&&octets[1]===168 || octets[0]===172&&octets[1]>=16&&octets[1]<=31)
  }
  return loopback(requestHost)&&loopback(appHost) || requestHost===appHost&&privateHost(appHost)
}
const secure = (env: Env) => new URL(env.APP_ORIGIN).protocol === 'https:'
const sessionCookie = (env: Env) => secure(env) ? '__Host-mj_session' : 'mj_session'
const passwordIterations = 100_000
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
const fromBase64Url = (s: string) => Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-s.length%4)%4)), c=>c.charCodeAt(0))
async function derivePassword(password: string, salt: Uint8Array, pepper: string) {
  const pepperKey = await crypto.subtle.importKey('raw',new TextEncoder().encode(pepper),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const peppered = new Uint8Array(await crypto.subtle.sign('HMAC',pepperKey,new TextEncoder().encode(password)))
  const key = await crypto.subtle.importKey('raw',peppered,'PBKDF2',false,['deriveBits'])
  peppered.fill(0)
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:passwordIterations},key,256))
}
function equalBytes(a: Uint8Array,b: Uint8Array) { let diff=a.length^b.length; for(let i=0;i<Math.max(a.length,b.length);i++) diff|=(a[i]||0)^(b[i]||0); return diff===0 }
async function verifyPassword(password: string, stored: string, pepper: string) {
  let salt=new Uint8Array(16),expected=new Uint8Array(32),valid=false
  try { const [scheme,count,saltText,digestText,...rest]=stored.split('$'); if(scheme==='pbkdf2-sha256' && count===String(passwordIterations) && saltText && digestText && !rest.length) { const parsedSalt=fromBase64Url(saltText),parsedDigest=fromBase64Url(digestText); if(parsedSalt.length===16 && parsedDigest.length===32) {salt=parsedSalt;expected=parsedDigest;valid=true} } } catch { /* Malformed/legacy hashes still pay the normal derivation cost. */ }
  const actual=await derivePassword(password,salt,pepper),matches=equalBytes(actual,expected); actual.fill(0); expected.fill(0); return valid && matches
}

app.use('*', async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/auth/')) c.header('Cache-Control', 'no-store')
})
app.use('*', async (c, next) => bodyLimit({ maxSize: c.req.path === '/api/records/identify' ? 3_000_000 : 80_000, onError: c => c.json({ error: 'Request too large' }, 413) })(c, next))
app.use('*', async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    // Bearer authentication is only supported by capture. Cookie writes require exact origin.
    if (!(c.req.path === '/api/capture' && c.req.header('Authorization')?.startsWith('Bearer '))) {
      const origin = c.req.header('Origin')
      let allowed = origin === new URL(c.env.APP_ORIGIN).origin
      // Localhost and 127.0.0.1 name the same loopback interface, but browsers
      // send them as different origins. Only permit configured local ports in dev.
      if (!allowed && origin && devAllowed(c.env, c.req.url)) {
        try {
          const supplied = new URL(origin), app = new URL(c.env.APP_ORIGIN), request = new URL(c.req.url)
          const local = (host: string) => ['localhost', '127.0.0.1'].includes(host) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
          allowed = supplied.origin === origin && supplied.protocol === 'http:' && local(supplied.hostname) &&
            ((app.protocol === 'http:' && supplied.port === app.port) || (request.protocol === 'http:' && supplied.port === request.port))
        } catch { /* Invalid origins are rejected. */ }
      }
      if (!allowed) fail(403, 'Request origin is not allowed')
    }
  }
  await next()
})
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  if (error instanceof z.ZodError) return c.json({ error: error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400)
  if (error instanceof SyntaxError) return c.json({ error: 'Invalid JSON' }, 400)
  if (error.message.includes('last administrator')) return c.json({ error: 'The last administrator must remain active.' }, 409)
  if (error.message.includes('UNIQUE constraint')) return c.json({ error: 'This record already exists.' }, 409)
  console.error('Request failed:', error.message)
  return c.json({ error: 'Something went wrong. Please try again.' }, 500)
})

app.get('/api/config', c => c.json({ devAuth: devAllowed(c.env, c.req.url), passwordAuthConfigured: Boolean(c.env.AUTH_PEPPER && c.env.AUTH_PEPPER.length >= 32) }))
app.post('/auth/login', async c => {
  const data=z.object({email:z.email().trim().max(254).transform(v=>v.toLowerCase()),password:z.string().min(1).max(1024)}).parse(await c.req.json())
  const pepper=c.env.AUTH_PEPPER
  if (typeof pepper !== 'string' || pepper.length < 32) return fail(503,'Password sign-in is not configured. See README.md.')
  const window = Math.floor(Date.now() / 60000)
  const bucket = await hash(c.req.header('CF-Connecting-IP') || 'local')
  const attempts = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM login_attempts WHERE expires_at < ?').bind(Date.now()),
    c.env.DB.prepare('INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`${bucket}:${window}`, Date.now()+120000),
    c.env.DB.prepare('INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`global:${window}`, Date.now()+120000)
  ])
  if (Number((attempts[1].results[0] as {attempts:number}).attempts) > 10 || Number((attempts[2].results[0] as {attempts:number}).attempts) > 300) {
    c.header('Retry-After', '60')
    return c.json({error:'Too many sign-in attempts. Try again in a minute.'},429)
  }
  const account=await c.env.DB.prepare('SELECT * FROM authorized_accounts WHERE email=? COLLATE NOCASE').bind(data.email).first<Account & {password_hash:string}>()
  const passwordValid=await verifyPassword(data.password,account?.password_hash || '',pepper)
  if (!account || account.enabled !== 1 || !passwordValid) return fail(401,'Email or password is incorrect.')
  const token=random(), expires=Date.now()+7*86400000, passwordHash=account.password_hash
  const issued=await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    c.env.DB.prepare('UPDATE authorized_accounts SET last_login_at=? WHERE id=? AND enabled=1 AND password_hash=?').bind(now(),account.id,passwordHash),
    c.env.DB.prepare('INSERT INTO sessions SELECT ?,id,? FROM authorized_accounts WHERE id=? AND enabled=1 AND password_hash=? RETURNING user_id').bind(await hash(token),expires,account.id,passwordHash)
  ])
  if(!issued[2].results.length) fail(401,'Email or password is incorrect.')
  setCookie(c,sessionCookie(c.env),token,{httpOnly:true,secure:secure(c.env),sameSite:'Lax',path:'/',maxAge:7*86400})
  return c.json({ok:true})
})
app.post('/auth/dev', async c => {
  if (!devAllowed(c.env, c.req.url)) fail(404, 'Not found')
  const stamp = now()
  await c.env.DB.prepare("INSERT OR IGNORE INTO authorized_accounts (id,email,role,created_at,updated_at) VALUES ('local-user','local@example.test','admin',?,?)").bind(stamp,stamp).run()
  const token = random()
  await c.env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await hash(token),'local-user',Date.now()+86400000).run()
  setCookie(c, sessionCookie(c.env), token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 86400 })
  return c.json({ ok: true })
})
app.post('/auth/logout', async c => {
  const token = getCookie(c, sessionCookie(c.env))
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hash(token)).run()
  deleteCookie(c, sessionCookie(c.env), { path: '/', secure: secure(c.env) })
  return c.json({ ok: true })
})

app.use('/api/*', async (c, next) => {
  const bearer = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  let account: Account | null = null
  if (bearer) {
    if (c.req.path !== '/api/capture' || c.req.method !== 'POST') fail(403, 'Shortcut tokens can only capture music')
    const token = await c.env.DB.prepare('SELECT a.*, t.id AS token_id FROM api_tokens t JOIN authorized_accounts a ON a.id=t.user_id WHERE t.token_hash=? AND a.enabled=1').bind(await hash(bearer)).first<Account & { token_id: string }>()
    if (token) { account = token; c.set('tokenId', token.token_id) }
  } else {
    const token = getCookie(c, sessionCookie(c.env))
    if (token) account = await c.env.DB.prepare('SELECT a.* FROM sessions s JOIN authorized_accounts a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND a.enabled=1').bind(await hash(token),Date.now()).first<Account>()
  }
  if (!account) fail(401, 'Please sign in to continue')
  const expectedUser = c.req.header('X-Journal-User')
  if (expectedUser && expectedUser !== account!.id) fail(409, 'Account changed. Please sign in again.')
  c.set('user', account!)
  await next()
})
app.get('/api/me', c => { const u = c.get('user'); return c.json({ id: u.id, email: u.email, role: u.role }) })
app.get('/api/openrouter/calls', async c => {
  const { results } = await c.env.DB.prepare('SELECT id,requested_at,model,requested_model,cost,result,error FROM openrouter_calls WHERE user_id=? ORDER BY requested_at DESC LIMIT 100').bind(c.get('user').id).all()
  return c.json({ calls: results })
})

const recordSchema = z.object({
  artist: z.string().trim().min(1).max(300), title: z.string().trim().min(1).max(300),
  label: z.string().trim().max(300).default(''), catalog_number: z.string().trim().max(100).default(''),
  barcode: z.string().trim().max(32).default(''), year: z.number().int().min(1800).max(2200).nullable().default(null),
  country: z.string().trim().max(100).default(''), format: z.string().trim().max(100).default('Vinyl'),
  cover_url: z.string().max(2048).default('').refine(v => !v || /^https:\/\//i.test(v), 'Use an HTTPS cover URL'),
  media_condition: z.string().trim().max(100).default(''), sleeve_condition: z.string().trim().max(100).default(''), notes: z.string().max(50000).default(''),
  discogs_id: z.number().int().positive().nullable().default(null)
})
function prioritizeDiscogsResults<T extends {country:string;title?:string;format?:string}>(items:T[]) {
  const editionRank = (item:T) => {
    const details = `${item.title || ''} ${item.format || ''}`
    return /\b(limited edition|numbered|promo(?:tional)?|test pressing)\b/i.test(details) ? 1 : 0
  }
  return [...items].sort((a,b)=>editionRank(a)-editionRank(b)||Number(b.country==='US')-Number(a.country==='US'))
}
function prioritizeIdentifiedMatches<T extends {country:string;title?:string;format?:string;artist?:string;catalog_number?:string}>(items:T[], identified:{artist:string|null;title:string|null;catalog_number:string|null}) {
  const normalize = (value:string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const editionRank = (item:T) => /\b(limited edition|numbered|promo(?:tional)?|test pressing)\b/i.test(`${item.title||''} ${item.format||''}`) ? 1 : 0
  const rank = (item:T) => {
    const artist=normalize(item.artist||''), title=normalize(item.title||''), catalog=normalize(item.catalog_number||'')
    const wantedArtist=normalize(identified.artist||''), wantedTitle=normalize(identified.title||''), wantedCatalog=normalize(identified.catalog_number||'')
    return Number(Boolean(wantedArtist&&artist===wantedArtist))*4 + Number(Boolean(wantedTitle&&title===wantedTitle))*4 + Number(Boolean(wantedCatalog&&catalog===wantedCatalog))*8
  }
  return [...items].sort((a,b)=>rank(b)-rank(a)||editionRank(a)-editionRank(b)||Number(b.country==='US')-Number(a.country==='US'))
}
app.get('/api/records', async c => {
  const q = (c.req.query('q') || '').trim().slice(0, 200)
  const rows = await c.env.DB.prepare(`SELECT * FROM records WHERE user_id=? AND (?='' OR artist LIKE ? OR title LIKE ? OR label LIKE ? OR catalog_number LIKE ?) ORDER BY artist COLLATE NOCASE, title COLLATE NOCASE, added_at DESC`)
    .bind(c.get('user').id, q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).all()
  return c.json({ records: rows.results })
})
app.post('/api/records', async c => {
  const data = recordSchema.parse(await c.req.json()), stamp = now(), recordId = id(), userId = c.get('user').id
  const record = await c.env.DB.prepare('INSERT INTO records (id,user_id,discogs_id,artist,title,label,catalog_number,barcode,year,country,format,cover_url,media_condition,sleeve_condition,notes,added_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *')
    .bind(recordId,userId,data.discogs_id,data.artist,data.title,data.label,data.catalog_number,data.barcode,data.year,data.country,data.format,data.cover_url,data.media_condition,data.sleeve_condition,data.notes,stamp,stamp).first()
  return c.json({ record }, 201)
})
app.put('/api/records/:id', async c => {
  const data = recordSchema.parse(await c.req.json())
  const record = await c.env.DB.prepare('UPDATE records SET discogs_id=?,artist=?,title=?,label=?,catalog_number=?,barcode=?,year=?,country=?,format=?,cover_url=?,media_condition=?,sleeve_condition=?,notes=?,updated_at=? WHERE id=? AND user_id=? RETURNING *')
    .bind(data.discogs_id,data.artist,data.title,data.label,data.catalog_number,data.barcode,data.year,data.country,data.format,data.cover_url,data.media_condition,data.sleeve_condition,data.notes,now(),c.req.param('id'),c.get('user').id).first()
  if (!record) fail(404, 'Record not found')
  return c.json({ record })
})
app.delete('/api/records/:id', async c => {
  const record = await c.env.DB.prepare('DELETE FROM records WHERE id=? AND user_id=? RETURNING id').bind(c.req.param('id'),c.get('user').id).first()
  if (!record) fail(404, 'Record not found')
  return c.json({ ok: true })
})
app.get('/api/records/search', async c => {
  const query = (c.req.query('q') || '').trim()
  if (query.length < 2 || query.length > 200) return fail(400, 'Enter 2–200 characters to search Discogs.')
  const token = c.env.DISCOGS_TOKEN
  if (!token) return fail(503, 'Discogs search is not configured. Add DISCOGS_TOKEN as a Worker secret.')
  const url = new URL('https://api.discogs.com/database/search')
  url.search = new URLSearchParams({ q: query, type: 'release', format: 'Vinyl', per_page: '50', page: '1' }).toString()
  try {
    const response = await fetch(url, { headers: { Authorization: `Discogs token=${token}`, 'User-Agent': 'MusicJournal/1.0 (personal collection app)', Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    if (response.status === 429) return fail(503, 'Discogs is rate limiting requests. Wait a moment and try again.')
    if (!response.ok) return fail(502, 'Discogs search is unavailable. You can still add a record manually.')
    const body = await response.json() as { results?: Array<{ id?:number; title?:string; year?:number|string; country?:string; label?:string[]; catno?:string; format?:string[]; thumb?:string; resource_url?:string }> }
    const results = (body.results || []).filter(r => Number.isInteger(r.id) && r.title).slice(0,50).map(r => {
      const parts = (r.title || '').split(' - ')
      return { discogs_id:r.id!, artist:parts.length > 1 ? parts.shift()!.trim() : '', title:parts.join(' - ').trim() || r.title!, year:Number(r.year) || null, country:r.country || '', label:(r.label || []).join(', '), catalog_number:r.catno || '', format:(r.format || []).join(', ') || 'Vinyl', cover_url:r.thumb && /^https:\/\//.test(r.thumb) ? r.thumb : '', discogs_url:`https://www.discogs.com/release/${r.id}` }
    })
    return c.json({ results:prioritizeDiscogsResults(results).slice(0,20) })
  } catch (error) {
    if (error instanceof HTTPException) throw error
    return fail(502, 'Discogs search timed out or could not complete. Try again or add the record manually.')
  }
})
app.get('/api/records/barcode', async c => {
  const barcode = (c.req.query('barcode') || '').trim()
  if (!/^\d{8,14}$/.test(barcode)) return fail(400, 'Barcode must contain 8–14 digits.')
  const token = c.env.DISCOGS_TOKEN
  if (!token) return fail(503, 'Discogs search is not configured. Add DISCOGS_TOKEN as a Worker secret.')
  const lookup = async (code:string) => {
    const url = new URL('https://api.discogs.com/database/search')
    url.search = new URLSearchParams({ barcode:code, type:'release', format:'Vinyl', per_page:'50', page:'1' }).toString()
    const response=await fetch(url,{headers:{Authorization:`Discogs token=${token}`,'User-Agent':'MusicJournal/1.0 (personal collection app)',Accept:'application/json'},signal:AbortSignal.timeout(10_000)})
    if(response.status===429) return fail(503,'Discogs is rate limiting requests. Wait a moment and try again.')
    if(!response.ok) return fail(502,'Discogs barcode lookup is unavailable. You can search manually.')
    return await response.json() as {results?:Array<{id?:number;title?:string;year?:number|string;country?:string;label?:string[];catno?:string;format?:string[];thumb?:string}>}
  }
  try {
    let body=await lookup(barcode)
    if(!body.results?.length) { const alternate=barcode.length===12?`0${barcode}`:barcode.startsWith('0')?barcode.slice(1):''; if(alternate) body=await lookup(alternate) }
    const results=(body.results||[]).filter(r=>Number.isInteger(r.id)&&r.title).slice(0,50).map(r=>{const parts=(r.title||'').split(' - ');return {discogs_id:r.id!,artist:parts.length>1?parts.shift()!.trim():'',title:parts.join(' - ').trim()||r.title!,year:Number(r.year)||null,country:r.country||'',label:(r.label||[]).join(', '),catalog_number:r.catno||'',barcode,format:(r.format||[]).join(', ')||'Vinyl',cover_url:r.thumb&&/^https:\/\//.test(r.thumb)?r.thumb:'',discogs_url:`https://www.discogs.com/release/${r.id}`}})
    return c.json({results:prioritizeDiscogsResults(results).slice(0,20)})
  } catch(error) { if(error instanceof HTTPException) throw error; return fail(502,'Discogs barcode lookup timed out or could not complete. Search manually instead.') }
})
app.post('/api/records/identify', async c => {
  const key=c.env.OPENROUTER_API_KEY
  if(!key) return fail(503,'Photo identification needs an OpenRouter API key configured on the server.')
  const data=z.object({image:z.string().max(2_800_000),mime_type:z.enum(['image/jpeg','image/png','image/webp']),view:z.enum(['label','spine','cover']).optional()}).parse(await c.req.json())
  if(!data.image.startsWith('data:'+data.mime_type+';base64,')) return fail(400,'The photo data did not match its image type.')
  const model=c.env.OPENROUTER_VISION_MODEL||'openai/gpt-6-luna'
  const fallbackModel=c.env.OPENROUTER_VISION_FALLBACK_MODEL||'z-ai/glm-5.3-flash:tee'
  const identifiedSchema=z.object({artist:z.string().nullable(),title:z.string().nullable(),label:z.string().nullable(),catalog_number:z.string().nullable()})
  const photoSubject=data.view==='spine'?'spine':data.view==='cover'?'front cover':'center label'
  let identified:z.infer<typeof identifiedSchema>|undefined, finalStatus:number|undefined
  try {
    for(const activeModel of [...new Set([model,fallbackModel])]) {
      const requestedAt=now()
      try {
        const response=await fetch('https://openrouter.ai/api/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json','HTTP-Referer':c.env.APP_ORIGIN,'X-Title':'Music Journal'},body:JSON.stringify({model:activeModel,provider:{zdr:true},usage:{include:true},temperature:0,max_tokens:300,messages:[{role:'user',content:[{type:'text',text:`Read this photo of a vinyl record ${photoSubject}. Return only a JSON object with string or null fields artist, title, label, catalog_number. Copy visible text exactly. Do not guess any unreadable field; use null.`},{type:'image_url',image_url:{url:data.image}}]}]}),signal:AbortSignal.timeout(25_000)})
        if(!response.ok) {
          finalStatus=response.status
          const responseError=(await response.text()).slice(0,1600)
          await logOpenRouterCall({db:c.env.DB,userId:c.get('user').id,requestedAt,requestedModel:activeModel,error:`HTTP ${response.status}: ${responseError}`})
          console.warn('OpenRouter record photo model failed', { status:response.status, model:activeModel })
          if(response.status===401||response.status===403||response.status===402) break
          continue
        }
        let body:{choices?:Array<{message?:{content?:string|Array<{type?:string;text?:string}>}}>}
        try { body=await response.json() as typeof body }
        catch(error) { await logOpenRouterCall({db:c.env.DB,userId:c.get('user').id,requestedAt,requestedModel:activeModel,error:`Invalid JSON response: ${error instanceof Error?error.message:'parse failed'}`});throw error }
        const content=body.choices?.[0]?.message?.content
        const text=typeof content==='string'?content:Array.isArray(content)?content.map(part=>part.text||'').join(' '):''
        const jsonText=text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim()
        try { identified=identifiedSchema.parse(JSON.parse(jsonText)) }
        catch(error) { await logOpenRouterCall({db:c.env.DB,userId:c.get('user').id,requestedAt,requestedModel:activeModel,model:openRouterModel(body,activeModel),cost:openRouterCost(body),result:text,error:error instanceof Error?error.message:'Invalid structured response'});throw error }
        await logOpenRouterCall({db:c.env.DB,userId:c.get('user').id,requestedAt,requestedModel:activeModel,model:openRouterModel(body,activeModel),cost:openRouterCost(body),result:text})
        if(activeModel!==model) console.info('OpenRouter record photo identification used fallback model', { model:activeModel })
        break
      } catch(error) {
        if(!(error instanceof z.ZodError)&&!(error instanceof SyntaxError)) await logOpenRouterCall({db:c.env.DB,userId:c.get('user').id,requestedAt,requestedModel:activeModel,error:error instanceof Error?error.message:'Request failed'})
        console.warn('OpenRouter record photo model did not return usable metadata', { model:activeModel, reason:error instanceof Error?error.name:'unknown' })
      }
    }
    if(!identified) {
      if(finalStatus===401||finalStatus===403) return fail(502,'OpenRouter rejected the API key. Check OPENROUTER_API_KEY in .dev.vars and restart the dev server.')
      if(finalStatus===402) return fail(502,'OpenRouter needs available credits for photo identification.')
      if(finalStatus===429) return fail(502,'Both OpenRouter vision models are rate limited. Wait a moment and try again.')
      if(finalStatus===404) return fail(502,`Neither OpenRouter vision model could run (last tried “${fallbackModel}”). Check the configured model IDs.`)
      return fail(502,'OpenRouter vision models could not identify this photo. Search manually or add the record by hand.')
    }
    const searchTerms=[identified.catalog_number,identified.artist,identified.title].filter((v):v is string=>Boolean(v?.trim())).join(' ').slice(0,200)
    if(searchTerms.length<2) return c.json({identified,results:[]})
    if(!c.env.DISCOGS_TOKEN) return c.json({identified,results:[]})
    const url=new URL('https://api.discogs.com/database/search');url.search=new URLSearchParams({q:searchTerms,type:'release',format:'Vinyl',per_page:'50',page:'1'}).toString()
    const discogs=await fetch(url,{headers:{Authorization:`Discogs token=${c.env.DISCOGS_TOKEN}`,'User-Agent':'MusicJournal/1.0 (personal collection app)',Accept:'application/json'},signal:AbortSignal.timeout(10_000)})
    if(discogs.status===429) return fail(503,'Discogs is rate limiting requests. The photo was read; search the text manually in a moment.')
    if(!discogs.ok) return c.json({identified,results:[]})
    const catalog=await discogs.json() as {results?:Array<{id?:number;title?:string;year?:number|string;country?:string;label?:string[];catno?:string;format?:string[];thumb?:string}>}
    const results=(catalog.results||[]).filter(r=>Number.isInteger(r.id)&&r.title).slice(0,50).map(r=>{const parts=(r.title||'').split(' - ');return {discogs_id:r.id!,artist:parts.length>1?parts.shift()!.trim():'',title:parts.join(' - ').trim()||r.title!,year:Number(r.year)||null,country:r.country||'',label:(r.label||[]).join(', '),catalog_number:r.catno||'',barcode:'',format:(r.format||[]).join(', ')||'Vinyl',cover_url:r.thumb&&/^https:\/\//.test(r.thumb)?r.thumb:'',discogs_url:`https://www.discogs.com/release/${r.id}`}})
    return c.json({identified,results:prioritizeIdentifiedMatches(results,identified).slice(0,20)})
  } catch(error) { if(error instanceof HTTPException) throw error; return fail(502,'Photo identification could not complete. Search manually or add the record by hand.') }
})

const safeUrl = z.string().max(2048).default('').refine(v => !v || (() => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false } })(), 'Use an HTTPS URL')
const entrySchema = z.object({ kind: z.enum(['album','song']).default('album'), title: z.string().trim().min(1).max(300), artist: z.string().trim().min(1).max(300), album: z.string().trim().max(300).default(''), notes: z.string().max(50000).default(''), genre: z.string().trim().max(100).default(''), artwork_url: safeUrl, music_url: safeUrl, catalog_id: z.string().max(100).default('') })
type EntryInput = z.infer<typeof entrySchema>
export function identity(e: EntryInput) { return JSON.stringify([e.kind, e.artist.normalize('NFKC').trim().toLowerCase(), e.title.normalize('NFKC').trim().toLowerCase(), e.kind === 'song' ? e.album.normalize('NFKC').trim().toLowerCase() : '']) }
app.get('/api/year-in-music', async c => {
  const { results } = await c.env.DB.prepare(`
    SELECT *, strftime('%Y', created_at) AS year
    FROM entries WHERE user_id = ? AND kind = 'album'
    ORDER BY year DESC, NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST,
             artist COLLATE NOCASE, title COLLATE NOCASE, id
  `).bind(c.get('user').id).all()
  return c.json({ entries: results })
})

app.get('/api/album-picks', async c => {
  const { results } = await c.env.DB.prepare(`
    WITH albums AS (
      SELECT entries.*, CASE
        WHEN lower(trim(genre)) LIKE '%classical%' THEN 'Classical'
        WHEN lower(trim(genre)) LIKE '%jazz%' OR lower(trim(genre)) = 'bebop' THEN 'Jazz'
        WHEN lower(trim(genre)) LIKE '%rock%' OR lower(trim(genre)) LIKE '%metal%'
          OR lower(trim(genre)) LIKE '%blues%' OR lower(trim(genre)) = 'alternative'
          THEN 'Rock / Metal / Blues'
        WHEN lower(trim(genre)) LIKE '%pop%' THEN 'Pop'
        WHEN lower(trim(genre)) LIKE '%country%' OR lower(trim(genre)) = 'americana' THEN 'Country'
        WHEN lower(trim(genre)) LIKE '%folk%' THEN 'Folk'
        WHEN lower(trim(genre)) LIKE '%hip hop%' OR lower(trim(genre)) LIKE '%hip-hop%'
          OR lower(trim(genre)) = 'rap' THEN 'Hip-Hop / Rap'
        WHEN lower(trim(genre)) LIKE '%r&b%' OR lower(trim(genre)) LIKE '%soul%' THEN 'R&B / Soul'
        WHEN lower(trim(genre)) LIKE '%electronic%'
          OR lower(trim(genre)) IN ('house', 'techno', 'ambient', 'dance') THEN 'Electronic'
        ELSE coalesce(nullif(trim(genre), ''), 'Uncategorized')
      END AS genre_group
      FROM entries WHERE user_id = ? AND kind = 'album'
    ), ranked AS (
      SELECT albums.*, row_number() OVER (PARTITION BY genre_group COLLATE NOCASE ORDER BY random()) AS pick
      FROM albums
    )
    SELECT id, kind, title, artist, album, notes, genre, artwork_url, music_url,
           catalog_id, hearted, created_at, updated_at, genre_group
    FROM ranked WHERE pick = 1 ORDER BY genre_group COLLATE NOCASE
  `).bind(c.get('user').id).all()
  return c.json({ entries: results })
})

app.get('/api/entries', async c => {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(c.req.query('page')) || 1)))
  const userId = c.get('user').id
  const query = (c.req.query('q') || '').trim().slice(0, 200).toLowerCase()
  const kind = ['album', 'song'].includes(c.req.query('kind') || '') ? c.req.query('kind') : ''
  const genre = (c.req.query('genre') || '').trim().slice(0, 100)
  const sorts: Record<string, string> = {
    updated: 'updated_at DESC, id',
    updated_oldest: 'updated_at ASC, id',
    added: 'created_at DESC, id',
    added_oldest: 'created_at ASC, id',
    artist: 'artist COLLATE NOCASE, title COLLATE NOCASE, id',
    title: 'title COLLATE NOCASE, id',
    genre: "NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST, artist COLLATE NOCASE, title COLLATE NOCASE, id"
  }
  const conditions = ['user_id = ?']
  const parameters: string[] = [userId]
  if (query) {
    conditions.push("instr(lower(title || ' ' || artist || ' ' || notes || ' ' || album), ?) > 0")
    parameters.push(query)
  }
  if (kind) {
    conditions.push('kind = ?')
    parameters.push(kind)
  }
  if (genre) {
    conditions.push('genre = ? COLLATE NOCASE')
    parameters.push(genre)
  }
  if (c.req.query('hearted') === '1') conditions.push("kind = 'album' AND hearted = 1")
  const where = conditions.join(' AND ')
  const requestedSort = c.req.query('sort') || 'updated'
  const order = Object.hasOwn(sorts, requestedSort) ? sorts[requestedSort] : sorts.updated
  const includeMetadata = c.req.query('metadata') !== '0'
  const reuseMetadataTotal = includeMetadata && conditions.length === 1
  const queries = [c.env.DB.prepare(`SELECT * FROM entries WHERE ${where} ORDER BY ${order} LIMIT 60 OFFSET ?`).bind(...parameters, (page - 1) * 60)]
  if (!reuseMetadataTotal) {
    queries.push(c.env.DB.prepare(`SELECT count(*) AS total FROM entries WHERE ${where}`).bind(...parameters))
  }
  if (includeMetadata) {
    queries.push(
      c.env.DB.prepare("SELECT count(*) AS total, coalesce(sum(kind='album'),0) AS albums, coalesce(sum(kind='song'),0) AS songs, coalesce(sum(notes!=''),0) AS with_notes FROM entries WHERE user_id=?").bind(userId),
      c.env.DB.prepare("SELECT DISTINCT genre COLLATE NOCASE AS genre FROM entries WHERE user_id=? AND genre != '' ORDER BY genre COLLATE NOCASE").bind(userId)
    )
  }
  // Keep the list and its counts in the same D1 batch snapshot.
  const result = await c.env.DB.batch(queries)
  const metadataIndex = reuseMetadataTotal ? 1 : 2
  const stats = includeMetadata ? result[metadataIndex].results[0] : undefined
  const total = reuseMetadataTotal ? stats : result[1].results[0]
  return c.json({
    entries: result[0].results,
    total: (total as { total: number }).total,
    ...(includeMetadata ? {
      stats,
      genres: result[metadataIndex + 1].results.map(row => (row as { genre: string }).genre)
    } : {}),
    page
  })
})
async function saveEntry(db: D1Database, user: string, data: EntryInput) {
  const stamp = now(), key = identity(data), entryId = id()
  const result = await db.prepare('INSERT INTO entries (id,user_id,kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,identity_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,identity_key) DO NOTHING RETURNING *').bind(entryId,user,data.kind,data.title,data.artist,data.album,data.notes,data.artwork_url,data.music_url,data.catalog_id,data.genre,key,stamp,stamp).first()
  return { entry: result || await db.prepare('SELECT * FROM entries WHERE user_id=? AND identity_key=?').bind(user,key).first(), created: Boolean(result) }
}
app.post('/api/entries/:id/recommendations', async c => {
  const key = c.env.OPENROUTER_API_KEY
  if (!key) return fail(503, 'AI recommendations need an OpenRouter API key configured on the server.')
  const userId = c.get('user').id
  const seed = await c.env.DB.prepare("SELECT title, artist FROM entries WHERE id=? AND user_id=? AND kind='album'")
    .bind(c.req.param('id'), userId).first<{ title: string; artist: string }>()
  if (!seed) return fail(404, 'Album not found.')
  const saved = await c.env.DB.prepare("SELECT title, artist FROM entries WHERE user_id=? AND kind='album'")
    .bind(userId).all<{ title: string; artist: string }>()
  try {
    const albums = await suggestCatalogAlbums(key, seed, saved.results, c.env.DB, userId, query => searchMusic(query, 'album'))
    return c.json({ albums })
  } catch (error) {
    if (error instanceof RecommendationError) return fail(502, error.message)
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      return fail(502, 'The OpenRouter request timed out. Try again.')
    }
    return fail(502, 'Could not complete the OpenRouter request. Try again later.')
  }
})

app.get('/api/entries/:id/musicians', async c => {
  const entry = await c.env.DB.prepare("SELECT title, artist FROM entries WHERE id=? AND user_id=? AND kind='album'")
    .bind(c.req.param('id'), c.get('user').id).first<{ title: string; artist: string }>()
  if (!entry) return fail(404, 'Album not found.')
  try {
    return c.json(await albumMusicians(entry.title, entry.artist))
  } catch {
    return fail(502, 'MusicBrainz is unavailable. Try again in a moment.')
  }
})
app.get('/api/musicbrainz/artists/:id/albums', async c => {
  try {
    const albums = await musicianAlbums(c.req.param('id'))
    const saved = await c.env.DB.prepare("SELECT identity_key FROM entries WHERE user_id=? AND kind='album'")
      .bind(c.get('user').id).all<{ identity_key: string }>()
    const keys = new Set(saved.results.map(entry => entry.identity_key))
    return c.json({ albums: albums.filter(album =>
      !keys.has(identity({ kind: 'album', artist: album.artist, title: album.title, album: '', notes: '', genre: '', artwork_url: '', music_url: '', catalog_id: '' }))
    ).slice(0, 12) })
  } catch {
    return fail(502, 'MusicBrainz is unavailable. Try again in a moment.')
  }
})

app.post('/api/entries', async c => { const result = await saveEntry(c.env.DB,c.get('user').id,entrySchema.parse(await c.req.json())); return c.json(result,result.created ? 201 : 200) })
app.put('/api/entries/:id', async c => {
  const data = entrySchema.parse(await c.req.json())
  const result = await c.env.DB.prepare('UPDATE entries SET kind=?,title=?,artist=?,album=?,notes=?,artwork_url=?,music_url=?,catalog_id=?,genre=?,identity_key=?,updated_at=? WHERE id=? AND user_id=? RETURNING *').bind(data.kind,data.title,data.artist,data.album,data.notes,data.artwork_url,data.music_url,data.catalog_id,data.genre,identity(data),now(),c.req.param('id'),c.get('user').id).first()
  if (!result) fail(404, 'Entry not found')
  return c.json({ entry: result })
})
app.patch('/api/entries/:id/heart', async c => {
  const { hearted } = z.object({ hearted: z.boolean() }).parse(await c.req.json())
  const updated = await c.env.DB.prepare(
    "UPDATE entries SET hearted=? WHERE id=? AND user_id=? AND kind='album' RETURNING hearted"
  ).bind(Number(hearted), c.req.param('id'), c.get('user').id).first()
  if (!updated) return fail(404, 'Album not found.')
  return c.json(updated)
})
app.delete('/api/entries/:id', async c => {
  const r = await c.env.DB.prepare('DELETE FROM entries WHERE id=? AND user_id=? RETURNING id').bind(c.req.param('id'),c.get('user').id).first()
  if (!r) fail(404, 'Entry not found')
  return c.json({ ok: true })
})
app.get('/api/export', async c => {
  const {results} = await c.env.DB.prepare('SELECT kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,hearted,created_at,updated_at FROM entries WHERE user_id=? ORDER BY created_at').bind(c.get('user').id).all()
  c.header('Content-Disposition', 'attachment; filename="music-journal.json"')
  return c.json({ version: 1, exported_at: now(), entries: results })
})

class AppleCatalogError extends Error {
  constructor(message: string, readonly upstreamStatus?: number) {
    super(message)
  }
}

async function fetchAppleCatalog(url: URL): Promise<AppleResult[]> {
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new AppleCatalogError('Apple’s catalog took too long to respond. Try again.')
    }
    throw new AppleCatalogError('The journal server could not connect to Apple’s catalog. Try again.')
  }
  if (!response.ok) {
    const hint = response.status === 429 ? 'Apple is rate limiting lookups. Try again later.' : 'Try again or add the entry manually.'
    throw new AppleCatalogError(`Apple’s catalog returned HTTP ${response.status}. ${hint}`, response.status)
  }
  const body = await response.json().catch(() => null) as { results?: AppleResult[] } | null
  if (!Array.isArray(body?.results)) {
    throw new AppleCatalogError('Apple’s catalog returned an unexpected response. Try again or add the entry manually.')
  }
  return body.results
}

async function searchMusic(q: string, kind: string): Promise<EntryInput[]> {
  return (await fetchAppleCatalog(appleSearchUrl(q, kind))).map(result => appleEntry(result, kind))
}

async function lookupAppleMusic(reference: NonNullable<ReturnType<typeof appleMusicReference>>) {
  return exactAppleEntry(reference, await fetchAppleCatalog(appleLookupUrl(reference)))
}

app.get('/api/search', async c => {
  const q = c.req.query('q')?.trim() || ''
  const link = appleMusicReference(q)
  if (q.length > 2048 || (!link && /^https?:\/\//i.test(q))) return fail(400, 'Paste an Apple Music album or song link.')
  if (!link && (q.length < 2 || q.length > 200)) return fail(400, 'Enter 2–200 characters to search')
  const webLookup = async (link: NonNullable<ReturnType<typeof appleMusicReference>>) => {
    const key = c.env.OPENROUTER_API_KEY
    if (!key) {
      return fail(502, 'OpenRouter web search is not configured. Choose Add manually to keep the link.')
    }
    const source = new URL(link.url)
    const track = source.searchParams.get('i')
    source.search = track ? new URLSearchParams({ i: track }).toString() : ''
    source.hash = ''
    try {
      const metadata = await searchAppleMusicLink(key, c.env.DB, c.get('user').id, {
        country: link.country, kind: link.kind, id: link.id, url: source.href
      }, url => {
        const citation = appleMusicReference(url)
        return citation?.id === link.id && citation.kind === link.kind
      })
      if (!metadata) return fail(502, 'Web search could not verify the album or song. Choose Add manually to keep the link.')
      const entry = entrySchema.parse({
        ...metadata, kind: link.kind, catalog_id: link.id, music_url: link.url
      })
      return c.json({ results: [entry] })
    } catch (searchError) {
      if (searchError instanceof HTTPException) throw searchError
      let status = 'OpenRouter web search could not complete'
      if (searchError instanceof Error) {
        if (['TimeoutError', 'AbortError'].includes(searchError.name)) status = 'OpenRouter web search timed out'
        else if (searchError instanceof AppleWebSearchError) status = searchError.message
        else if (searchError instanceof SyntaxError || searchError instanceof z.ZodError) status = 'OpenRouter returned an unexpected web search response'
      }
      console.warn('Apple Music web lookup failed', { status })
      return fail(502, status + '. Choose Add manually to keep the link.')
    }
  }
  const localOrigin = ['127.0.0.1', 'localhost'].includes(new URL(c.env.APP_ORIGIN).hostname)
  if (link && (c.req.query('provider') === 'web' || !localOrigin || c.env.DEV_APPLE_WEB_SEARCH_FIRST === 'true')) {
    return webLookup(link)
  }
  try {
    if (!link) return c.json({ results: await searchMusic(q, c.req.query('kind') || 'album') })
    const entry = await lookupAppleMusic(link)
    return c.json({ results: entry ? [entry] : [] })
  } catch (error) {
    if (link && error instanceof AppleCatalogError && error.upstreamStatus === 403) return webLookup(link)
    if (error instanceof AppleCatalogError) {
      console.warn('Apple catalog request failed', { operation: link ? 'lookup' : 'search', message: error.message })
      return fail(502, error.message)
    }
    return fail(502, 'Music search is unavailable. You can still add music manually.')
  }
})
app.post('/api/capture', async c => {
  const data = entrySchema.parse(await c.req.json())
  // Only accept an exact match for enrichment; saving manually supplied metadata always works.
  if (!data.artwork_url) {
    try { const candidates = await searchMusic(`${data.artist} ${data.title}`,data.kind); const match = candidates.find(e => identity(e) === identity(data)); if (match) { data.artwork_url=match.artwork_url; data.music_url ||= match.music_url; data.catalog_id ||= match.catalog_id; data.genre ||= match.genre } } catch { /* Optional enrichment must not prevent capture. */ }
  }
  const result = await saveEntry(c.env.DB,c.get('user').id,data)
  if (c.get('tokenId')) await c.env.DB.prepare('UPDATE api_tokens SET last_used_at=? WHERE id=?').bind(now(),c.get('tokenId')).run()
  // A capture credential must not disclose notes when a caller guesses an existing album.
  const response = c.get('tokenId') ? { created: result.created, entry: { id: (result.entry as {id:string}).id } } : result
  return c.json(response,result.created ? 201 : 200)
})
app.get('/api/tokens', async c => c.json({ tokens: (await c.env.DB.prepare('SELECT id,name,created_at,last_used_at FROM api_tokens WHERE user_id=? ORDER BY created_at DESC').bind(c.get('user').id).all()).results }))
app.post('/api/tokens', async c => {
  const {name} = z.object({name:z.string().trim().min(1).max(80)}).parse(await c.req.json())
  const token = `mj_${random()}`, tokenId = id()
  const issued = await c.env.DB.prepare('INSERT INTO api_tokens(id,user_id,name,token_hash,created_at) SELECT ?,id,?,?,? FROM authorized_accounts WHERE id=? AND enabled=1 RETURNING id').bind(tokenId,name,await hash(token),now(),c.get('user').id).first()
  if (!issued) fail(403, 'Account is disabled')
  return c.json({ id:tokenId, token },201)
})
app.delete('/api/tokens/:id', async c => {
  await c.env.DB.prepare('DELETE FROM api_tokens WHERE id=? AND user_id=?').bind(c.req.param('id'),c.get('user').id).run()
  return c.json({ok:true})
})
app.use('/api/admin/*', async (c,next) => { if(c.get('user').role !== 'admin') fail(403,'Administrator access required'); await next() })
app.get('/api/admin/accounts', async c => c.json({ accounts:(await c.env.DB.prepare("SELECT id,email,role,enabled,created_at,last_login_at,password_hash!='' AS has_password FROM authorized_accounts ORDER BY created_at").all()).results }))
app.get('/api/admin/audit', async c => c.json({ events:(await c.env.DB.prepare('SELECT l.*, a.email AS actor_email, t.email AS target_email FROM audit_log l JOIN authorized_accounts a ON a.id=l.actor_id JOIN authorized_accounts t ON t.id=l.target_id ORDER BY l.created_at DESC LIMIT 100').all()).results }))
app.post('/api/admin/accounts', async c => {
  const data = z.object({email:z.email().trim().max(254).transform(v=>v.toLowerCase()),role:z.enum(['admin','user']).default('user')}).parse(await c.req.json())
  const target = id(), stamp = now()
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO authorized_accounts(id,email,role,created_at,updated_at,created_by) VALUES(?,?,?,?,?,?)').bind(target,data.email,data.role,stamp,stamp,c.get('user').id),
    c.env.DB.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?)').bind(id(),c.get('user').id,target,'authorize',JSON.stringify(data),stamp)
  ])
  return c.json({id:target},201)
})
app.patch('/api/admin/accounts/:id', async c => {
  const data = z.object({role:z.enum(['admin','user']),enabled:z.boolean()}).parse(await c.req.json())
  const target = c.req.param('id'), stamp = now()
  if (!await c.env.DB.prepare('SELECT id FROM authorized_accounts WHERE id=?').bind(target).first()) fail(404,'Account not found')
  // D1 batch is transactional. The database trigger protects the last admin under races.
  const statements = [c.env.DB.prepare('UPDATE authorized_accounts SET role=?,enabled=?,updated_at=? WHERE id=?').bind(data.role,Number(data.enabled),stamp,target)]
  if(!data.enabled) statements.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(target),c.env.DB.prepare('DELETE FROM api_tokens WHERE user_id=?').bind(target))
  statements.push(c.env.DB.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?)').bind(id(),c.get('user').id,target,'update',JSON.stringify(data),stamp))
  await c.env.DB.batch(statements)
  return c.json({ok:true})
})
app.all('/api/*', c => c.json({error:'Not found'},404))
app.all('/auth/*', c => c.json({error:'Not found'},404))
app.all('*', c => c.env.ASSETS.fetch(c.req.raw))
export default app
