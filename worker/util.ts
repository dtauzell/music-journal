import { HTTPException } from 'hono/http-exception'

export const now = () => new Date().toISOString()
export const id = () => crypto.randomUUID()
export const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
export const hash = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), b => b.toString(16).padStart(2, '0')).join('')

export function fail(status: 400 | 401 | 403 | 404 | 409 | 502 | 503, message: string): never {
  throw new HTTPException(status, { message })
}
