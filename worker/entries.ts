import type { Context } from 'hono'
import { z } from 'zod'
import type { Database, EntryListOptions } from './database'
import type { App, AppEnv } from './types'
import { fail, id, now } from './util'

const safeUrl = z.string().max(2048).default('').refine(
  v => !v || (() => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password } catch { return false } })(),
  'Use an HTTPS URL'
)

export const entrySchema = z.object({
  kind: z.enum(['album', 'song']).default('album'),
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().min(1).max(300),
  album: z.string().trim().max(300).default(''),
  notes: z.string().max(50000).default(''),
  genre: z.string().trim().max(100).default(''),
  artwork_url: safeUrl,
  music_url: safeUrl,
  catalog_id: z.string().max(100).default('')
})
export type EntryInput = z.infer<typeof entrySchema>

export type SavedEntry = { id: string }

export function identity(e: EntryInput) {
  return JSON.stringify([e.kind, e.artist.normalize('NFKC').trim().toLowerCase(), e.title.normalize('NFKC').trim().toLowerCase(), e.kind === 'song' ? e.album.normalize('NFKC').trim().toLowerCase() : ''])
}

function parseListOptions(c: Context<AppEnv>): EntryListOptions {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(c.req.query('page')) || 1)))
  const query = (c.req.query('q') || '').trim().slice(0, 200).toLowerCase()
  const kindParam = c.req.query('kind') || ''
  return {
    page,
    query,
    kind: ['album', 'song'].includes(kindParam) ? kindParam : '',
    genre: (c.req.query('genre') || '').trim().slice(0, 100),
    hearted: c.req.query('hearted') === '1',
    sort: c.req.query('sort') || 'updated',
    includeMetadata: c.req.query('metadata') !== '0'
  }
}

export async function findAlbum(db: Database, entryId: string, userId: string) {
  return db.entries().findAlbum(entryId, userId)
}

export async function saveEntry(db: Database, user: string, data: EntryInput) {
  const stamp = now(), key = identity(data), entryId = id()
  return db.entries().save(entryId, user, data, key, stamp)
}

export function registerEntryRoutes(app: App) {
  app.get('/api/year-in-music', async c => {
    return c.json({ entries: await c.get('db').entries().yearInMusic(c.get('user').id) })
  })

  app.get('/api/album-picks', async c => {
    return c.json({ entries: await c.get('db').entries().albumPicks(c.get('user').id) })
  })

  app.get('/api/entries', async c => {
    const userId = c.get('user').id
    return c.json(await c.get('db').entries().list(userId, parseListOptions(c)))
  })

  app.post('/api/entries', async c => {
    const result = await saveEntry(c.get('db'), c.get('user').id, entrySchema.parse(await c.req.json()))
    return c.json(result, result.created ? 201 : 200)
  })

  app.get('/api/entries/:id', async c => {
    const entry = await c.get('db').entries().get(c.req.param('id'), c.get('user').id)
    if (!entry) fail(404, 'Entry not found')
    return c.json({ entry })
  })

  app.put('/api/entries/:id', async c => {
    const data = entrySchema.parse(await c.req.json())
    const result = await c.get('db').entries().update(c.req.param('id'), c.get('user').id, data, identity(data), now())
    if (!result) fail(404, 'Entry not found')
    return c.json({ entry: result })
  })

  app.patch('/api/entries/:id/heart', async c => {
    const { hearted } = z.object({ hearted: z.boolean() }).parse(await c.req.json())
    const updated = await c.get('db').entries().heart(c.req.param('id'), c.get('user').id, hearted)
    if (!updated) return fail(404, 'Album not found.')
    return c.json(updated)
  })

  app.delete('/api/entries/:id', async c => {
    const r = await c.get('db').entries().delete(c.req.param('id'), c.get('user').id)
    if (!r) fail(404, 'Entry not found')
    return c.json({ ok: true })
  })

  app.get('/api/export', async c => {
    const userId = c.get('user').id
    const [entries, records] = await Promise.all([
      c.get('db').entries().export(userId),
      c.get('db').records().export(userId)
    ])
    c.header('Content-Disposition', 'attachment; filename="music-journal.json"')
    return c.json({ version: 1, exported_at: now(), entries, records })
  })
}
