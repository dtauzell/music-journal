export type AppleResult = { primaryGenreName?: string; wrapperType?: string; collectionId: number; trackId?: number; trackName?: string; collectionName: string; artistName: string; artworkUrl100?: string; collectionViewUrl?: string; trackViewUrl?: string; releaseDate?: string; copyright?: string; trackCount?: number; country?: string }

export function appleYear(r: AppleResult): number | null {
  const year = Number(r.releaseDate?.slice(0, 4))
  return Number.isInteger(year) && year >= 1800 && year <= 2200 ? year : null
}

export function appleEntry(r: AppleResult, kind: string) {
  const year = appleYear(r)
  return ({ kind: kind === 'song' ? 'song' as const : 'album' as const, title: kind === 'song' ? r.trackName || r.collectionName : r.collectionName, artist:r.artistName, album: r.collectionName, artwork_url:r.artworkUrl100?.replace('100x100bb','600x600bb') || '', music_url: (kind === 'song' ? r.trackViewUrl : r.collectionViewUrl) || '', catalog_id:String(kind === 'song' ? r.trackId : r.collectionId), notes:'', genre:r.primaryGenreName || '', ...(year ? { year } : {}) })
}

export type AppleReference = { country: string; kind: 'song' | 'album'; id: string; url: string }

export function appleMusicReference(input: string): AppleReference | null {
  let url: URL
  try { url = new URL(input) } catch { return null }
  if (url.protocol !== 'https:' || url.hostname !== 'music.apple.com' || url.port || url.username || url.password) return null
  const path = url.pathname.match(/^\/([a-z]{2})\/(album|song)\/(?:[^/]+\/)?(\d+)\/?$/i)
  if (!path) return null
  const track = url.searchParams.get('i')
  if (track !== null && !/^\d+$/.test(track)) return null
  return { country: path[1].toUpperCase(), kind: track || path[2].toLowerCase() === 'song' ? 'song' : 'album', id: track ?? path[3], url: url.href }
}

export function appleLookupUrl(reference: AppleReference) {
  const url = new URL('https://itunes.apple.com/lookup')
  url.search = new URLSearchParams({ id: reference.id, country: reference.country }).toString()
  return url
}

export function exactAppleEntry(reference: AppleReference, items: AppleResult[]) {
  const result = items.find(item => reference.kind === 'song'
    ? item.wrapperType === 'track' && String(item.trackId) === reference.id
    : item.wrapperType === 'collection' && String(item.collectionId) === reference.id)
  return result?.artistName && (reference.kind === 'song' ? result.trackName : result.collectionName) ? { ...appleEntry(result, reference.kind), music_url: reference.url } : null
}

export function appleSearchUrl(q: string, kind: string) {
  const url = new URL('https://itunes.apple.com/search')
  url.search = new URLSearchParams({ term: q, entity: kind === 'song' ? 'song' : 'album', media:'music', country:'US', limit:'20' }).toString()
  return url
}
