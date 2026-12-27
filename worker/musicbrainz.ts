import { lookupMusicBrainz } from './musicbrainz-client'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

type Artist = { id: string; name: string }
type Credit = { artist: Artist; joinphrase?: string; name?: string }
type Relation = { type: string; artist?: Artist; attributes?: string[] }
type Release = {
  id: string
  title: string
  'artist-credit'?: Credit[]
  'release-group'?: { id: string }
  relations?: Relation[]
  media?: { tracks?: { recording?: { relations?: Relation[] } }[] }[]
}
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()
const phrase = (value: string) => '"' + value.replace(/[\\"]/g, '\\$&') + '"'
const artistName = (credits: Credit[] = []) => credits.map(c => (c.name || c.artist.name) + (c.joinphrase || '')).join('')

export async function albumMusicians(title: string, artist: string) {
  // Apple sometimes appends featured performers to the album title.
  const albumTitle = title.replace(/\s*\((?:feat\.|featuring)\s.*\)$/i, '')
  const search = await lookupMusicBrainz<{ releases?: Release[] }>('release', {
    query: 'release:' + phrase(albumTitle) + ' AND artist:' + phrase(artist), limit: '12'
  })
  const match = search.releases?.find(release =>
    uuid.test(release.id) && normalize(release.title) === normalize(albumTitle) &&
    (normalize(artistName(release['artist-credit'])) === normalize(artist) ||
      release['artist-credit']?.some(credit => normalize(credit.name || credit.artist.name) === normalize(artist))))
  if (!match) return { matched: false, musicians: [] }

  const release = await lookupMusicBrainz<Release>('release/' + match.id, {
    inc: 'artist-credits+recordings+artist-rels+recording-level-rels'
  }, true).catch(error => {
    if (match['artist-credit']?.length) return match
    throw error
  })
  const people = new Map<string, { id: string; name: string; roles: Set<string> }>()
  function add(person: Artist, roles: string[]) {
    if (!uuid.test(person.id)) return
    const credit = people.get(person.id) ?? { ...person, roles: new Set<string>() }
    roles.forEach(role => credit.roles.add(role))
    people.set(person.id, credit)
  }
  for (const credit of release['artist-credit'] ?? []) add(credit.artist, ['Album artist'])
  const relations = [...(release.relations ?? [])]
  for (const medium of release.media ?? []) {
    for (const track of medium.tracks ?? []) relations.push(...(track.recording?.relations ?? []))
  }
  for (const relation of relations) {
    if (relation.artist && ['instrument', 'vocal', 'performer', 'conductor'].includes(relation.type)) {
      add(relation.artist, relation.attributes?.length ? relation.attributes : [relation.type])
    }
  }
  return { matched: true, musicians: [...people.values()].slice(0, 24).map(person => ({
    ...person, roles: [...person.roles]
  })) }
}

export async function musicianAlbums(artist: string) {
  if (!uuid.test(artist)) return []
  const data = await lookupMusicBrainz<{ 'release-groups'?: (Release & { 'first-release-date'?: string })[] }>('release-group', {
    artist, type: 'album', inc: 'artist-credits', limit: '50'
  })
  return (data['release-groups'] ?? []).filter(album => uuid.test(album.id)).map(album => ({
    id: album.id, title: album.title, artist: artistName(album['artist-credit']), year: album['first-release-date']?.slice(0, 4)
  }))
}
