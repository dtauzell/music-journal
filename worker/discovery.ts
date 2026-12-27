import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { appleMusicReference, type AppleReference } from '../shared/apple-catalog'
import { AppleWebSearchError, searchAppleMusicCatalog, searchAppleMusicLink } from './apple-web-search'
import { AppleCatalogError, lookupAppleMusic, searchMusic } from './catalog'
import { entrySchema, findAlbum, identity, saveEntry, type EntryInput } from './entries'
import { albumMusicians, musicianAlbums } from './musicbrainz'
import { RecommendationError, suggestCatalogAlbums } from './recommendations'
import type { App, AppEnv } from './types'
import { fail, now } from './util'

function webSearchFailure(error: unknown): string {
  if (error instanceof Error) {
    if (['TimeoutError', 'AbortError'].includes(error.name)) return 'OpenRouter web search timed out'
    if (error instanceof AppleWebSearchError) return error.message
    if (error instanceof SyntaxError || error instanceof z.ZodError) return 'OpenRouter returned an unexpected web search response'
  }
  return 'OpenRouter web search could not complete'
}

async function lookupViaWeb(c: Context<AppEnv>, link: AppleReference) {
  const key = c.env.OPENROUTER_API_KEY
  if (!key) return fail(502, 'OpenRouter web search is not configured. Choose Add manually to keep the link.')
  const source = new URL(link.url)
  const track = source.searchParams.get('i')
  source.search = track ? new URLSearchParams({ i: track }).toString() : ''
  source.hash = ''
  try {
    const metadata = await searchAppleMusicLink(key, c.env.DB, c.get('user').id, {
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
    const status = webSearchFailure(searchError)
    console.warn('Apple Music web lookup failed', { status })
    return fail(502, status + '. Choose Add manually to keep the link.')
  }
}

async function searchViaWeb(c: Context<AppEnv>, query: string, kind: 'album' | 'song'): Promise<(EntryInput & { year?: number })[] | null> {
  const key = c.env.OPENROUTER_API_KEY
  if (!key) return null
  try {
    const results = await searchAppleMusicCatalog(key, c.env.DB, c.get('user').id, query, kind)
    return results.map(result => {
      const entry = entrySchema.parse(result)
      return result.year ? { ...entry, year: result.year } : entry
    })
  } catch (searchError) {
    const status = webSearchFailure(searchError)
    console.warn('Apple Music web search failed', { status })
    return null
  }
}

async function enrichEntryFromCatalog(data: EntryInput) {
  if (data.artwork_url) return
  try {
    const candidates = await searchMusic(`${data.artist} ${data.title}`, data.kind)
    const match = candidates.find(e => identity(e) === identity(data))
    if (match) {
      data.artwork_url = match.artwork_url
      data.music_url ||= match.music_url
      data.catalog_id ||= match.catalog_id
      data.genre ||= match.genre
    }
  } catch { /* Optional enrichment must not prevent capture. */ }
}

export function registerDiscoveryRoutes(app: App) {
  app.post('/api/entries/:id/recommendations', async c => {
    const key = c.env.OPENROUTER_API_KEY
    if (!key) return fail(503, 'AI recommendations need an OpenRouter API key configured on the server.')
    const userId = c.get('user').id
    const seed = await findAlbum(c.env.DB, c.req.param('id'), userId)
    if (!seed) return fail(404, 'Album not found.')
    const saved = await c.env.DB.prepare("SELECT title, artist FROM entries WHERE user_id=? AND kind='album'")
      .bind(userId).all<{ title: string; artist: string }>()
    try {
      const albums = await suggestCatalogAlbums(key, seed, saved.results, c.env.DB, userId, query => searchMusic(query, 'album'))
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
    const entry = await findAlbum(c.env.DB, c.req.param('id'), c.get('user').id)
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
      const unsaved = albums.filter(album => !keys.has(identity({
        kind: 'album', artist: album.artist, title: album.title, album: '', notes: '', genre: '', artwork_url: '', music_url: '', catalog_id: ''
      })))
      return c.json({ albums: unsaved.slice(0, 12) })
    } catch {
      return fail(502, 'MusicBrainz is unavailable. Try again in a moment.')
    }
  })

  app.get('/api/search', async c => {
    const q = c.req.query('q')?.trim() || ''
    const link = appleMusicReference(q)
    if (q.length > 2048 || (!link && /^https?:\/\//i.test(q))) return fail(400, 'Paste an Apple Music album or song link.')
    if (!link && (q.length < 2 || q.length > 200)) return fail(400, 'Enter 2–200 characters to search')
    const localOrigin = ['127.0.0.1', 'localhost'].includes(new URL(c.env.APP_ORIGIN).hostname)
    if (link && (c.req.query('provider') === 'web' || !localOrigin || c.env.DEV_APPLE_WEB_SEARCH_FIRST === 'true')) {
      return lookupViaWeb(c, link)
    }
    try {
      if (!link) return c.json({ results: await searchMusic(q, c.req.query('kind') || 'album') })
      const entry = await lookupAppleMusic(link)
      return c.json({ results: entry ? [entry] : [] })
    } catch (error) {
      if (link && error instanceof AppleCatalogError && error.upstreamStatus === 403) return lookupViaWeb(c, link)
      if (error instanceof AppleCatalogError) {
        console.warn('Apple catalog request failed', { operation: link ? 'lookup' : 'search', message: error.message })
        if (!link && c.env.OPENROUTER_API_KEY) {
          const results = await searchViaWeb(c, q, c.req.query('kind') === 'song' ? 'song' : 'album')
          if (results) return c.json({ results })
        }
        return fail(502, error.message)
      }
      return fail(502, 'Music search is unavailable. You can still add music manually.')
    }
  })

  app.post('/api/capture', async c => {
    const data = entrySchema.parse(await c.req.json())
    // Only accept an exact match for enrichment; saving manually supplied metadata always works.
    await enrichEntryFromCatalog(data)
    const result = await saveEntry(c.env.DB, c.get('user').id, data)
    if (c.get('tokenId')) await c.env.DB.prepare('UPDATE api_tokens SET last_used_at=? WHERE id=?').bind(now(), c.get('tokenId')).run()
    // A capture credential must not disclose notes when a caller guesses an existing album.
    const response = c.get('tokenId') ? { created: result.created, entry: { id: result.entry!.id } } : result
    return c.json(response, result.created ? 201 : 200)
  })
}
