import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'

type Account = { id: string; email: string; role: 'admin' | 'user'; enabled: number; google_subject: string | null }
type Env = { DB: D1Database; ASSETS: Fetcher; APP_ORIGIN: string; GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string; DEV_AUTH?: string }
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
const stateCookie = (env: Env) => secure(env) ? '__Host-mj_oauth' : 'mj_oauth'
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))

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

app.get('/api/config', c => c.json({ devAuth: devAllowed(c.env, c.req.url), googleConfigured: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET) }))
app.get('/auth/google', async c => {
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) fail(503, 'Google sign-in has not been configured. See README.md.')
  const window = Math.floor(Date.now() / 60000)
  const bucket = await hash(c.req.header('CF-Connecting-IP') || 'local')
  const attempts = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM oauth_attempts WHERE expires_at < ?').bind(Date.now()),
    c.env.DB.prepare('INSERT INTO oauth_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`${bucket}:${window}`, Date.now()+120000),
    c.env.DB.prepare('INSERT INTO oauth_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`global:${window}`, Date.now()+120000)
  ])
  if (Number((attempts[1].results[0] as {attempts:number}).attempts) > 10 || Number((attempts[2].results[0] as {attempts:number}).attempts) > 300) {
    c.header('Retry-After', '60')
    return c.json({error:'Too many sign-in attempts. Try again in a minute.'},429)
  }
  const state = random(), verifier = random(), nonce = random()
  const challengeBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const challenge = btoa(String.fromCharCode(...challengeBytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(Date.now()),
    c.env.DB.prepare('INSERT INTO oauth_states VALUES (?,?,?,?)').bind(await hash(state), verifier, nonce, Date.now() + 600_000)
  ])
  setCookie(c, stateCookie(c.env), state, { httpOnly: true, secure: secure(c.env), sameSite: 'Lax', path: '/', maxAge: 600 })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({ client_id: c.env.GOOGLE_CLIENT_ID!, redirect_uri: `${c.env.APP_ORIGIN}/auth/callback`, response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString()
  return c.redirect(url.toString())
})
app.get('/auth/callback', async c => {
  const state = c.req.query('state'), cookie = getCookie(c, stateCookie(c.env))
  deleteCookie(c, stateCookie(c.env), { path: '/', secure: secure(c.env) })
  if (!state || state !== cookie) return c.redirect('/?auth_error=Invalid%20sign-in%20state.%20Please%20try%20again.')
  const stored = await c.env.DB.prepare('DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING verifier, nonce').bind(await hash(state), Date.now()).first<{ verifier: string; nonce: string }>()
  if (!stored || !c.req.query('code')) return c.redirect('/?auth_error=Sign-in%20expired%20or%20cancelled.')
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code: c.req.query('code')!, client_id: c.env.GOOGLE_CLIENT_ID!, client_secret: c.env.GOOGLE_CLIENT_SECRET!, redirect_uri: `${c.env.APP_ORIGIN}/auth/callback`, grant_type: 'authorization_code', code_verifier: stored.verifier }) })
    if (!response.ok) throw new Error('Token exchange failed')
    const data = await response.json() as { id_token: string }
    const { payload } = await jwtVerify(data.id_token, jwks, { issuer: ['https://accounts.google.com','accounts.google.com'], audience: c.env.GOOGLE_CLIENT_ID, algorithms: ['RS256'] })
    if (payload.nonce !== stored.nonce || payload.email_verified !== true || typeof payload.email !== 'string' || !payload.sub) throw new Error('Invalid identity')
    // A bound subject always takes precedence; email is used only for first login.
    const account = await c.env.DB.prepare('SELECT * FROM authorized_accounts WHERE google_subject = ? OR (google_subject IS NULL AND email = ?) ORDER BY google_subject IS NULL LIMIT 1').bind(payload.sub, payload.email.toLowerCase()).first<Account>()
    if (!account?.enabled) return c.redirect('/?auth_error=This%20Google%20account%20is%20not%20authorized.')
    if (!account.google_subject && !payload.email.toLowerCase().endsWith('@gmail.com') && typeof payload.hd !== 'string') {
      return c.redirect('/?auth_error=This%20account%20requires%20administrator%20identity%20verification%20before%20first%20sign-in.')
    }
    const bound = await c.env.DB.prepare('UPDATE authorized_accounts SET google_subject=?, last_login_at=? WHERE id=? AND enabled=1 AND (google_subject IS NULL OR google_subject=?) RETURNING id').bind(payload.sub, now(), account.id, payload.sub).first()
    if (!bound) return c.redirect('/?auth_error=This%20Google%20account%20is%20not%20authorized.')
    const token = random()
    const issued = await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
      c.env.DB.prepare('INSERT INTO sessions SELECT ?,id,? FROM authorized_accounts WHERE id=? AND enabled=1 RETURNING user_id').bind(await hash(token), Date.now() + 7 * 86400000, account.id)
    ])
    if (!issued[1].results.length) return c.redirect('/?auth_error=Account%20is%20disabled')
    setCookie(c, sessionCookie(c.env), token, { httpOnly: true, secure: secure(c.env), sameSite: 'Lax', path: '/', maxAge: 7 * 86400 })
    return c.redirect('/')
  } catch { return c.redirect('/?auth_error=Google%20sign-in%20failed.%20Please%20try%20again.') }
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
    title: 'title COLLATE NOCASE, id'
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
app.post('/api/entries', async c => { const result = await saveEntry(c.env.DB,c.get('user').id,entrySchema.parse(await c.req.json())); return c.json(result,result.created ? 201 : 200) })
app.put('/api/entries/:id', async c => {
  const data = entrySchema.parse(await c.req.json())
  const result = await c.env.DB.prepare('UPDATE entries SET kind=?,title=?,artist=?,album=?,notes=?,artwork_url=?,music_url=?,catalog_id=?,genre=?,identity_key=?,updated_at=? WHERE id=? AND user_id=? RETURNING *').bind(data.kind,data.title,data.artist,data.album,data.notes,data.artwork_url,data.music_url,data.catalog_id,data.genre,identity(data),now(),c.req.param('id'),c.get('user').id).first()
  if (!result) fail(404, 'Entry not found')
  return c.json({ entry: result })
})
app.delete('/api/entries/:id', async c => {
  const r = await c.env.DB.prepare('DELETE FROM entries WHERE id=? AND user_id=? RETURNING id').bind(c.req.param('id'),c.get('user').id).first()
  if (!r) fail(404, 'Entry not found')
  return c.json({ ok: true })
})
app.get('/api/export', async c => {
  const {results} = await c.env.DB.prepare('SELECT kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,created_at,updated_at FROM entries WHERE user_id=? ORDER BY created_at').bind(c.get('user').id).all()
  c.header('Content-Disposition', 'attachment; filename="music-journal.json"')
  return c.json({ version: 1, exported_at: now(), entries: results })
})

type AppleResult = { primaryGenreName?: string; wrapperType?: string; collectionId: number; trackId?: number; trackName?: string; collectionName: string; artistName: string; artworkUrl100?: string; collectionViewUrl?: string; trackViewUrl?: string }
async function searchMusic(q: string, kind: string): Promise<EntryInput[]> {
  const url = new URL('https://itunes.apple.com/search')
  url.search = new URLSearchParams({ term: q, entity: kind === 'song' ? 'song' : 'album', media:'music', country:'US', limit:'20' }).toString()
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) fail(502, 'Music search is unavailable. You can still add music manually.')
  const body = await r.json() as { results: AppleResult[] }
  return body.results.map(r => ({ kind: kind === 'song' ? 'song' : 'album', title: kind === 'song' ? r.trackName || r.collectionName : r.collectionName, artist:r.artistName, album: r.collectionName, artwork_url:r.artworkUrl100?.replace('100x100bb','600x600bb') || '', music_url: (kind === 'song' ? r.trackViewUrl : r.collectionViewUrl) || '', catalog_id:String(kind === 'song' ? r.trackId : r.collectionId), notes:'', genre:r.primaryGenreName || '' }))
}
app.get('/api/search', async c => {
  const q = c.req.query('q')?.trim() || ''
  if (q.length < 2 || q.length > 200) fail(400, 'Enter 2–200 characters to search')
  try { return c.json({ results: await searchMusic(q,c.req.query('kind') || 'album') }) }
  catch { fail(502, 'Music search is unavailable. You can still add music manually.') }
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
app.get('/api/admin/accounts', async c => c.json({ accounts:(await c.env.DB.prepare('SELECT id,email,role,enabled,created_at,last_login_at FROM authorized_accounts ORDER BY created_at').all()).results }))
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
