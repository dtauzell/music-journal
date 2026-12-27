import type { MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { verifyPassword } from './passwords'
import type { Account, App, AppEnv, Env } from './types'
import { fail, hash, now, random } from './util'

export function devAllowed(env: Env, url: string) {
  if (env.DEV_AUTH !== 'true') return false
  const requestHost = new URL(url).hostname, appHost = new URL(env.APP_ORIGIN).hostname
  const loopback = (host: string) => ['127.0.0.1', 'localhost'].includes(host)
  const privateHost = (host: string) => {
    const octets = host.split('.').map(Number)
    return octets.length === 4 && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
      (octets[0] === 10 || octets[0] === 192 && octets[1] === 168 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
  }
  return loopback(requestHost) && loopback(appHost) || requestHost === appHost && privateHost(appHost)
}

const secure = (env: Env) => new URL(env.APP_ORIGIN).protocol === 'https:'
const sessionCookie = (env: Env) => secure(env) ? '__Host-mj_session' : 'mj_session'

const loginSchema = z.object({
  email: z.email().trim().max(254).transform(v => v.toLowerCase()),
  password: z.string().min(1).max(1024)
})

export function registerAuthRoutes(app: App) {
  app.get('/api/config', c => c.json({
    devAuth: devAllowed(c.env, c.req.url),
    passwordAuthConfigured: Boolean(c.env.AUTH_PEPPER && c.env.AUTH_PEPPER.length >= 32)
  }))

  app.post('/auth/login', async c => {
    const data = loginSchema.parse(await c.req.json())
    const pepper = c.env.AUTH_PEPPER
    if (typeof pepper !== 'string' || pepper.length < 32) return fail(503, 'Password sign-in is not configured. See README.md.')
    const window = Math.floor(Date.now() / 60000)
    const bucket = await hash(c.req.header('CF-Connecting-IP') || 'local')
    const attempts = await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM login_attempts WHERE expires_at < ?').bind(Date.now()),
      c.env.DB.prepare('INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`${bucket}:${window}`, Date.now() + 120000),
      c.env.DB.prepare('INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(`global:${window}`, Date.now() + 120000)
    ])
    // The RETURNING clauses yield { attempts: number } rows.
    const ipAttempts = attempts[1].results[0] as { attempts: number }
    const globalAttempts = attempts[2].results[0] as { attempts: number }
    if (Number(ipAttempts.attempts) > 10 || Number(globalAttempts.attempts) > 300) {
      c.header('Retry-After', '60')
      return c.json({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429)
    }
    const account = await c.env.DB.prepare('SELECT * FROM authorized_accounts WHERE email=? COLLATE NOCASE').bind(data.email).first<Account & { password_hash: string }>()
    const passwordValid = await verifyPassword(data.password, account?.password_hash || '', pepper)
    if (!account || account.enabled !== 1 || !passwordValid) return fail(401, 'Email or password is incorrect.')
    const token = random(), expires = Date.now() + 7 * 86400000, passwordHash = account.password_hash
    const issued = await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
      c.env.DB.prepare('UPDATE authorized_accounts SET last_login_at=? WHERE id=? AND enabled=1 AND password_hash=?').bind(now(), account.id, passwordHash),
      c.env.DB.prepare('INSERT INTO sessions SELECT ?,id,? FROM authorized_accounts WHERE id=? AND enabled=1 AND password_hash=? RETURNING user_id').bind(await hash(token), expires, account.id, passwordHash)
    ])
    if (!issued[2]?.results?.length) fail(401, 'Email or password is incorrect.')
    setCookie(c, sessionCookie(c.env), token, { httpOnly: true, secure: secure(c.env), sameSite: 'Lax', path: '/', maxAge: 7 * 86400 })
    return c.json({ ok: true })
  })

  app.post('/auth/dev', async c => {
    if (!devAllowed(c.env, c.req.url)) fail(404, 'Not found')
    const stamp = now()
    await c.env.DB.prepare("INSERT OR IGNORE INTO authorized_accounts (id,email,role,created_at,updated_at) VALUES ('local-user','local@example.test','admin',?,?)").bind(stamp, stamp).run()
    const token = random()
    await c.env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await hash(token), 'local-user', Date.now() + 86400000).run()
    setCookie(c, sessionCookie(c.env), token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 86400 })
    return c.json({ ok: true })
  })

  app.post('/auth/logout', async c => {
    const token = getCookie(c, sessionCookie(c.env))
    if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hash(token)).run()
    deleteCookie(c, sessionCookie(c.env), { path: '/', secure: secure(c.env) })
    return c.json({ ok: true })
  })
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const bearer = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  let account: Account | null = null
  if (bearer) {
    if (c.req.path !== '/api/capture' || c.req.method !== 'POST') fail(403, 'Shortcut tokens can only capture music')
    const token = await c.env.DB.prepare('SELECT a.*, t.id AS token_id FROM api_tokens t JOIN authorized_accounts a ON a.id=t.user_id WHERE t.token_hash=? AND a.enabled=1').bind(await hash(bearer)).first<Account & { token_id: string }>()
    if (token) {
      account = token
      c.set('tokenId', token.token_id)
    }
  } else {
    const token = getCookie(c, sessionCookie(c.env))
    if (token) account = await c.env.DB.prepare('SELECT a.* FROM sessions s JOIN authorized_accounts a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND a.enabled=1').bind(await hash(token), Date.now()).first<Account>()
  }
  if (!account) fail(401, 'Please sign in to continue')
  const expectedUser = c.req.header('X-Journal-User')
  if (expectedUser && expectedUser !== account.id) fail(409, 'Account changed. Please sign in again.')
  c.set('user', account)
  await next()
}

export function registerAccountRoutes(app: App) {
  app.get('/api/me', c => {
    const u = c.get('user')
    return c.json({ id: u.id, email: u.email, role: u.role })
  })

  app.get('/api/openrouter/calls', async c => {
    const { results } = await c.env.DB.prepare('SELECT id,requested_at,model,requested_model,cost,result,error FROM openrouter_calls WHERE user_id=? ORDER BY requested_at DESC LIMIT 100').bind(c.get('user').id).all()
    return c.json({ calls: results })
  })
}
