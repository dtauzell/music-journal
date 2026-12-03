import { appleEntry, appleLookupUrl, appleMusicReference, exactAppleEntry, type AppleResult } from '../shared/apple-catalog'
import { AppleWebSearchError, searchAppleMusicLink } from './apple-web-search'
import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { albumMusicians, musicianAlbums } from './musicbrainz'
import { suggestCatalogAlbums, RecommendationError } from './recommendations'

type Account = { id: string; email: string; role: 'admin' | 'user'; enabled: number }
type Env = { DB: D1Database; ASSETS: Fetcher; APP_ORIGIN: string; AUTH_PEPPER?: string; OPENROUTER_API_KEY?: string; DEV_APPLE_WEB_SEARCH_FIRST?: string; DEV_AUTH?: string }
type Vars = { user: Account; tokenId?: string }
const app = new Hono<{ Bindings: Env; Variables: Vars }>()
const now = () => new Date().toISOString()
const id = () => crypto.randomUUID()
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
export const hash = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), b => b.toString(16).padStart(2, '0')).join('')
const fail = (status: 400 | 401 | 403 | 404 | 409 | 502 | 503, message: string): never => { throw new HTTPException(status, { message }) }
function devAllowed(env: Env, url: string) {
  return env.DEV_AUTH === 'true' && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname) && ['127.0.0.1', 'localhost'].includes(new URL(env.APP_ORIGIN).hostname)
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
app.use('*', bodyLimit({ maxSize: 80_000, onError: c => c.json({ error: 'Request too large' }, 413) }))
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
          const local = (host: string) => ['localhost', '127.0.0.1'].includes(host)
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
    const albums = await suggestCatalogAlbums(key, seed, saved.results, query => searchMusic(query, 'album'))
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
  const url = new URL('https://itunes.apple.com/search')
  url.search = new URLSearchParams({ term: q, entity: kind === 'song' ? 'song' : 'album', media:'music', country:'US', limit:'20' }).toString()
  return (await fetchAppleCatalog(url)).map(result => appleEntry(result, kind))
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
      const metadata = await searchAppleMusicLink(key, {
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
