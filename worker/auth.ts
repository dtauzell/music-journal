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
    const attempts = await c.get('db').auth().recordLoginAttempt(bucket, window)
    if (attempts.ipAttempts > 10 || attempts.globalAttempts > 300) {
      c.header('Retry-After', '60')
      return c.json({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429)
    }
    const account = await c.get('db').auth().accountByEmail(data.email)
    const passwordValid = await verifyPassword(data.password, account?.password_hash || '', pepper)
    if (!account || account.enabled !== 1 || !passwordValid) return fail(401, 'Email or password is incorrect.')
    const token = random(), expires = Date.now() + 7 * 86400000, passwordHash = account.password_hash
    const issued = await c.get('db').auth().createPasswordSession(await hash(token), expires, account.id, passwordHash, now())
    if (!issued) fail(401, 'Email or password is incorrect.')
    setCookie(c, sessionCookie(c.env), token, { httpOnly: true, secure: secure(c.env), sameSite: 'Lax', path: '/', maxAge: 7 * 86400 })
    return c.json({ ok: true })
  })

  app.post('/auth/dev', async c => {
    if (!devAllowed(c.env, c.req.url)) fail(404, 'Not found')
    const stamp = now()
    await c.get('db').auth().ensureDevAccount(stamp)
    const token = random()
    await c.get('db').auth().createDevSession(await hash(token), Date.now() + 86400000)
    setCookie(c, sessionCookie(c.env), token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 86400 })
    return c.json({ ok: true })
  })

  app.post('/auth/logout', async c => {
    const token = getCookie(c, sessionCookie(c.env))
    if (token) await c.get('db').auth().deleteSessionByToken(await hash(token))
    deleteCookie(c, sessionCookie(c.env), { path: '/', secure: secure(c.env) })
    return c.json({ ok: true })
  })
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const bearer = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
  let account: Account | null = null
  if (bearer) {
    if (c.req.path !== '/api/capture' || c.req.method !== 'POST') fail(403, 'Shortcut tokens can only capture music')
    const token = await c.get('db').auth().accountByBearer(await hash(bearer))
    if (token) {
      account = token
      c.set('tokenId', token.token_id)
    }
  } else {
    const token = getCookie(c, sessionCookie(c.env))
    if (token) account = await c.get('db').auth().accountBySession(await hash(token))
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
    return c.json({ calls: await c.get('db').auth().openRouterCalls(c.get('user').id) })
  })
}
