import type { Context, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { devAllowed } from './auth'
import type { AppEnv } from './types'
import { fail } from './util'

export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/auth/')) c.header('Cache-Control', 'no-store')
}

export const requestBodyLimit: MiddlewareHandler<AppEnv> = (c, next) => bodyLimit({
  maxSize: c.req.path === '/api/records/identify' ? 3_000_000 : 80_000,
  onError: c => c.json({ error: 'Request too large' }, 413)
})(c, next)

function originIsAllowed(c: Context<AppEnv>): boolean {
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
  return allowed
}

export const originCheck: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    // Bearer authentication is only supported by capture. Cookie writes require exact origin.
    if (!(c.req.path === '/api/capture' && c.req.header('Authorization')?.startsWith('Bearer '))) {
      if (!originIsAllowed(c)) fail(403, 'Request origin is not allowed')
    }
  }
  await next()
}

export function handleError(error: Error, c: Context<AppEnv>) {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
  if (error instanceof z.ZodError) return c.json({ error: error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400)
  if (error instanceof SyntaxError) return c.json({ error: 'Invalid JSON' }, 400)
  if (error.message.includes('last administrator')) return c.json({ error: 'The last administrator must remain active.' }, 409)
  if (error.message.includes('UNIQUE constraint')) return c.json({ error: 'This record already exists.' }, 409)
  console.error('Request failed:', error.message)
  return c.json({ error: 'Something went wrong. Please try again.' }, 500)
}
