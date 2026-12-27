const headers = { 'User-Agent': 'MusicJournal/1.0 (https://github.com/dtauzell/music-journal)' }

export async function lookupMusicBrainz<T>(path: string, params: Record<string, string>, pause = false): Promise<T> {
  const url = new URL('https://musicbrainz.org/ws/2/' + path)
  url.search = new URLSearchParams({ ...params, fmt: 'json' }).toString()
  const key = new Request(url)
  const cache = typeof caches === 'undefined' ? undefined : caches.default
  const cached = await cache?.match(key).catch(() => undefined)
  if (cached) return cached.json() as Promise<T>

  if (pause) await new Promise(resolve => setTimeout(resolve, 1100))
  const request = () => fetch(url, { headers, signal: AbortSignal.timeout(8000) })
  let response = await request().catch(() => null)
  if (!response || [429, 500, 502, 503, 504].includes(response.status)) {
    const retryAfter = response?.headers.get('Retry-After')
    const delay = retryAfter && /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : retryAfter ? Date.parse(retryAfter) - Date.now() : 0
    if (!(delay > 5000)) {
      await response?.body?.cancel().catch(() => {})
      await new Promise(resolve => setTimeout(resolve, Math.max(1800, delay || 0)))
      response = await request().catch(() => null)
    }
  }
  if (!response?.ok) {
    console.warn('MusicBrainz lookup failed', { resource: path.split('/')[0], status: response?.status ?? 'network error' })
    throw new Error('MusicBrainz request failed')
  }
  const data = await response.text()
  const result = JSON.parse(data) as T
  await cache?.put(key, new Response(data, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' }
  })).catch(() => {})
  return result
}
