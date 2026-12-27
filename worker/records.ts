import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { identifyRecordPhoto, identifyRequestSchema } from './identify'
import type { App } from './types'
import { fail, id, now } from './util'

const recordSchema = z.object({
  artist: z.string().trim().min(1).max(300), title: z.string().trim().min(1).max(300),
  label: z.string().trim().max(300).default(''), catalog_number: z.string().trim().max(100).default(''),
  barcode: z.string().trim().max(32).default(''), year: z.number().int().min(1800).max(2200).nullable().default(null),
  country: z.string().trim().max(100).default(''), format: z.string().trim().max(100).default('Vinyl'),
  genre: z.string().trim().max(100).default(''),
  cover_url: z.string().max(2048).default('').refine(v => !v || /^https:\/\//i.test(v), 'Use an HTTPS cover URL'),
  media_condition: z.string().trim().max(100).default(''), sleeve_condition: z.string().trim().max(100).default(''), notes: z.string().max(50000).default(''),
  discogs_id: z.number().int().positive().nullable().default(null)
})
type RecordInput = z.infer<typeof recordSchema>

function recordValues(data: RecordInput) {
  return [data.discogs_id, data.artist, data.title, data.label, data.catalog_number, data.barcode, data.year, data.country, data.format, data.genre, data.cover_url, data.media_condition, data.sleeve_condition, data.notes]
}

export function registerRecordRoutes(app: App) {
  app.get('/api/records', async c => {
    const userId = c.get('user').id
    const q = (c.req.query('q') || '').trim().slice(0, 200)
    const genre = (c.req.query('genre') || '').trim().slice(0, 100)
    return c.json(await c.get('db').records().list(userId, q, genre))
  })

  app.post('/api/records', async c => {
    const data = recordSchema.parse(await c.req.json()), stamp = now(), recordId = id(), userId = c.get('user').id
    const record = await c.get('db').records().create(recordId, userId, recordValues(data), stamp)
    return c.json({ record }, 201)
  })

  app.put('/api/records/:id', async c => {
    const data = recordSchema.parse(await c.req.json())
    const record = await c.get('db').records().update(c.req.param('id'), c.get('user').id, recordValues(data), now())
    if (!record) fail(404, 'Record not found')
    return c.json({ record })
  })

  app.delete('/api/records/:id', async c => {
    const record = await c.get('db').records().delete(c.req.param('id'), c.get('user').id)
    if (!record) fail(404, 'Record not found')
    return c.json({ ok: true })
  })

  app.put('/api/records/:id/review', async c => {
    const { entry_id } = z.object({ entry_id: z.string().min(1).max(100) }).parse(await c.req.json())
    const userId = c.get('user').id
    const record = await c.get('db').records().findOwned(c.req.param('id'), userId)
    const entry = await c.get('db').records().findEntry(entry_id, userId)
    if (!record) fail(404, 'Record not found')
    if (!entry) fail(404, 'Review not found')
    if (entry.kind !== 'album') fail(400, 'A record can only link to an album review.')
    await c.get('db').records().setReview(c.req.param('id'), entry_id, userId, now())
    return c.json({ ok: true, review_id: entry_id })
  })

  app.post('/api/records/identify', async c => {
    const key = c.env.OPENROUTER_API_KEY
    if (!key) return fail(503, 'Photo identification needs an OpenRouter API key configured on the server.')
    const data = identifyRequestSchema.parse(await c.req.json())
    if (!data.image.startsWith('data:' + data.mime_type + ';base64,')) return fail(400, 'The photo data did not match its image type.')
    try {
      const identified = await identifyRecordPhoto(c.env, c.get('db'), c.get('user').id, key, data.image)
      return c.json({ identified, results: [] })
    } catch (error) {
      if (error instanceof HTTPException) throw error
      return fail(502, 'Photo identification could not complete. Try again or search manually.')
    }
  })
}
