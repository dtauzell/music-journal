<script setup lang="ts">
import { ref } from 'vue'

type Musician = { id: string; name: string; roles: string[] }
type Album = { id: string; title: string; artist: string; year?: string }

const props = defineProps<{ entryId: string; request: <T>(path: string) => Promise<T> }>()
const credits = ref<Musician[]>()
const matched = ref(false)
const selected = ref<Musician>()
const albums = ref<Album[]>([])
const busy = ref(false)
const error = ref('')

async function explore(musician?: Musician) {
  busy.value = true
  error.value = ''
  selected.value = musician
  albums.value = []
  try {
    if (musician) {
      const result = await props.request<{ albums: Album[] }>(`/api/musicbrainz/artists/${musician.id}/albums`)
      albums.value = result.albums
    } else {
      const result = await props.request<{ matched: boolean; musicians: Musician[] }>(
        `/api/entries/${encodeURIComponent(props.entryId)}/musicians`
      )
      credits.value = result.musicians
      matched.value = result.matched
    }
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}

function appleSearch(album: Album) {
  return 'https://music.apple.com/us/search?' + new URLSearchParams({ term: `${album.artist} ${album.title}` })
}
</script>

<template>
  <section class="discovery" aria-label="MusicBrainz discovery">
    <button v-if="!credits" type="button" class="secondary" :disabled="busy" @click="explore()">Explore musicians</button>
    <template v-else>
      <h3>Musicians on this album</h3>
      <p v-if="!credits.length">{{ matched ? 'No musician credits found.' : 'No matching album found in MusicBrainz.' }}</p>
      <div v-else class="musician-options">
        <button v-for="person in credits" :key="person.id" type="button" class="secondary"
          :aria-pressed="selected?.id === person.id" :disabled="busy" @click="explore(person)">
          {{ person.name }} · {{ person.roles.join(', ') }}
        </button>
      </div>
    </template>
    <p v-if="busy" role="status">Searching MusicBrainz…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else-if="selected">
      <h3>Albums credited to {{ selected.name }}</h3>
      <p v-if="!albums.length">No additional albums found.</p>
      <ul v-else>
        <li v-for="album in albums" :key="album.id">
          <strong>{{ album.title }}</strong> · {{ album.artist }}<span v-if="album.year"> · {{ album.year }}</span>
          <div><a :href="appleSearch(album)" target="_blank" rel="noopener noreferrer">Search Apple Music</a>
            · <a :href="'https://musicbrainz.org/release-group/' + album.id" target="_blank" rel="noopener noreferrer">MusicBrainz</a></div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.discovery { margin-top: 20px; display: grid; justify-items: start; gap: 8px; overflow-wrap: anywhere; }
.musician-options { display: flex; flex-wrap: wrap; gap: 6px; }
.musician-options button { white-space: normal; text-align: left; }
.musician-options button[aria-pressed="true"] { border-color: var(--green); }
li { padding-block: 4px; }
a { text-decoration: underline; }
</style>
