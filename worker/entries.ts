import type { Context } from 'hono'
import { z } from 'zod'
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

const ENTRY_SORTS: Record<string, string> = {
  updated: 'updated_at DESC, id',
  updated_oldest: 'updated_at ASC, id',
  added: 'created_at DESC, id',
  added_oldest: 'created_at ASC, id',
  artist: 'artist COLLATE NOCASE, title COLLATE NOCASE, id',
  title: 'title COLLATE NOCASE, id',
  genre: "NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST, artist COLLATE NOCASE, title COLLATE NOCASE, id"
}

const YEAR_IN_MUSIC_SQL = `
  SELECT *, strftime('%Y', created_at) AS year
  FROM entries WHERE user_id = ? AND kind = 'album'
  ORDER BY year DESC, NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST,
           artist COLLATE NOCASE, title COLLATE NOCASE, id
`

const ALBUM_PICKS_SQL = `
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
`

type EntryStats = { total: number; albums: number; songs: number; with_notes: number }

type EntryListOptions = {
  page: number
  query: string
  kind: string
  genre: string
  hearted: boolean
  sort: string
  includeMetadata: boolean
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

async function listEntries(db: D1Database, userId: string, options: EntryListOptions) {
  const conditions = ['user_id = ?']
  const parameters: string[] = [userId]
  if (options.query) {
    conditions.push("instr(lower(title || ' ' || artist || ' ' || notes || ' ' || album), ?) > 0")
    parameters.push(options.query)
  }
  if (options.kind) {
    conditions.push('kind = ?')
    parameters.push(options.kind)
  }
  if (options.genre) {
    conditions.push('genre = ? COLLATE NOCASE')
    parameters.push(options.genre)
  }
  if (options.hearted) conditions.push("kind = 'album' AND hearted = 1")
  const where = conditions.join(' AND ')
  const order = Object.hasOwn(ENTRY_SORTS, options.sort) ? ENTRY_SORTS[options.sort] : ENTRY_SORTS.updated
  const reuseMetadataTotal = options.includeMetadata && conditions.length === 1
  const queries = [db.prepare(`SELECT * FROM entries WHERE ${where} ORDER BY ${order} LIMIT 60 OFFSET ?`).bind(...parameters, (options.page - 1) * 60)]
  if (!reuseMetadataTotal) {
    queries.push(db.prepare(`SELECT count(*) AS total FROM entries WHERE ${where}`).bind(...parameters))
  }
  if (options.includeMetadata) {
    queries.push(
      db.prepare("SELECT count(*) AS total, coalesce(sum(kind='album'),0) AS albums, coalesce(sum(kind='song'),0) AS songs, coalesce(sum(notes!=''),0) AS with_notes FROM entries WHERE user_id=?").bind(userId),
      db.prepare("SELECT DISTINCT genre COLLATE NOCASE AS genre FROM entries WHERE user_id=? AND genre != '' ORDER BY genre COLLATE NOCASE").bind(userId)
    )
  }
  // Keep the list and its counts in the same D1 batch snapshot.
  const result = await db.batch(queries)
  const metadataIndex = reuseMetadataTotal ? 1 : 2
  // Rows come from the fixed queries above; D1 batch results are otherwise untyped.
  const stats = options.includeMetadata ? result[metadataIndex].results[0] as EntryStats : undefined
  const totalRow = result[reuseMetadataTotal ? metadataIndex : 1].results[0] as { total: number }
  const genres = options.includeMetadata
    ? (result[metadataIndex + 1].results as { genre: string }[]).map(row => row.genre)
    : undefined
  return {
    entries: result[0].results,
    total: totalRow.total,
    ...(options.includeMetadata ? { stats, genres } : {}),
    page: options.page
  }
}

export async function findAlbum(db: D1Database, entryId: string, userId: string) {
  return db.prepare("SELECT title, artist FROM entries WHERE id=? AND user_id=? AND kind='album'")
    .bind(entryId, userId).first<{ title: string; artist: string }>()
}

export async function saveEntry(db: D1Database, user: string, data: EntryInput) {
  const stamp = now(), key = identity(data), entryId = id()
  const result = await db.prepare('INSERT INTO entries (id,user_id,kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,identity_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,identity_key) DO NOTHING RETURNING *')
    .bind(entryId, user, data.kind, data.title, data.artist, data.album, data.notes, data.artwork_url, data.music_url, data.catalog_id, data.genre, key, stamp, stamp).first<SavedEntry>()
  const entry = result || await db.prepare('SELECT * FROM entries WHERE user_id=? AND identity_key=?').bind(user, key).first<SavedEntry>()
  return { entry, created: Boolean(result) }
}

export function registerEntryRoutes(app: App) {
  app.get('/api/year-in-music', async c => {
    const { results } = await c.env.DB.prepare(YEAR_IN_MUSIC_SQL).bind(c.get('user').id).all()
    return c.json({ entries: results })
  })

  app.get('/api/album-picks', async c => {
    const { results } = await c.env.DB.prepare(ALBUM_PICKS_SQL).bind(c.get('user').id).all()
    return c.json({ entries: results })
  })

  app.get('/api/entries', async c => {
    const userId = c.get('user').id
    return c.json(await listEntries(c.env.DB, userId, parseListOptions(c)))
  })

  app.post('/api/entries', async c => {
    const result = await saveEntry(c.env.DB, c.get('user').id, entrySchema.parse(await c.req.json()))
    return c.json(result, result.created ? 201 : 200)
  })

  app.get('/api/entries/:id', async c => {
    const entry = await c.env.DB.prepare('SELECT * FROM entries WHERE id=? AND user_id=?').bind(c.req.param('id'), c.get('user').id).first()
    if (!entry) fail(404, 'Entry not found')
    return c.json({ entry })
  })

  app.put('/api/entries/:id', async c => {
    const data = entrySchema.parse(await c.req.json())
    const result = await c.env.DB.prepare('UPDATE entries SET kind=?,title=?,artist=?,album=?,notes=?,artwork_url=?,music_url=?,catalog_id=?,genre=?,identity_key=?,updated_at=? WHERE id=? AND user_id=? RETURNING *')
      .bind(data.kind, data.title, data.artist, data.album, data.notes, data.artwork_url, data.music_url, data.catalog_id, data.genre, identity(data), now(), c.req.param('id'), c.get('user').id).first()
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
    const r = await c.env.DB.prepare('DELETE FROM entries WHERE id=? AND user_id=? RETURNING id').bind(c.req.param('id'), c.get('user').id).first()
    if (!r) fail(404, 'Entry not found')
    return c.json({ ok: true })
  })

  app.get('/api/export', async c => {
    const { results } = await c.env.DB.prepare('SELECT kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,hearted,created_at,updated_at FROM entries WHERE user_id=? ORDER BY created_at').bind(c.get('user').id).all()
    c.header('Content-Disposition', 'attachment; filename="music-journal.json"')
    return c.json({ version: 1, exported_at: now(), entries: results })
  })
}
