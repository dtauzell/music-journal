import type { Hono } from 'hono'
import type { Database } from './database'

export type Account = { id: string; email: string; role: 'admin' | 'user'; enabled: number }

export type Env = {
  DB: D1Database
  ASSETS: Fetcher
  APP_ORIGIN: string
  AUTH_PEPPER?: string
  OPENROUTER_API_KEY?: string
  OPENROUTER_VISION_MODEL?: string
  OPENROUTER_VISION_FALLBACK_MODEL?: string
  DEV_APPLE_WEB_SEARCH_FIRST?: string
  DEV_AUTH?: string
}

export type Vars = { user: Account; tokenId?: string; db: Database }

export type AppEnv = { Bindings: Env; Variables: Vars }

export type App = Hono<AppEnv>
