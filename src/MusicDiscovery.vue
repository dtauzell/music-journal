<script setup lang="ts">
import { computed, ref } from 'vue'

type Musician = { id: string; name: string; roles: string[] }
type Album = { id: string; title: string; artist: string; year?: string; reason?: string }

const props = defineProps<{ entryId: string; request: <T>(path: string, options?: RequestInit) => Promise<T> }>()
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

const recommendations = ref<Album[]>()
const recommending = ref(false)
const recommendationError = ref('')

async function recommend() {
  recommending.value = true
  recommendationError.value = ''
  try {
    const result = await props.request<{ albums: NonNullable<typeof recommendations.value> }>(
      `/api/entries/${encodeURIComponent(props.entryId)}/recommendations`, { method: 'POST' }
    )
    recommendations.value = result.albums
  } catch (cause) {
    recommendationError.value = (cause as Error).message
  } finally {
    recommending.value = false
  }
}

const active = ref<'recommendations' | 'credits'>()
const showingRecommendations = computed(() => active.value === 'recommendations')
const visibleAlbums = computed(() => showingRecommendations.value ? recommendations.value ?? [] : albums.value)

async function openDiscovery(view: NonNullable<typeof active.value>) {
  const closing = active.value === view
  active.value = closing ? undefined : view
  if (closing) return
  if (view === 'recommendations' && !recommendations.value && !recommending.value && !recommendationError.value) {
    await recommend()
  } else if (view === 'credits' && !credits.value && !busy.value && !error.value) {
    await explore()
  }
}

function appleSearch(album: Album) {
  return 'https://music.apple.com/us/search?' + new URLSearchParams({ term: `${album.artist} ${album.title}` })
}
</script>

<template>
  <section class="discovery" aria-label="Album discovery">
    <h3>Discover more</h3>
    <div class="discovery-actions">
      <button type="button" class="secondary" :aria-expanded="active === 'recommendations'" @click="openDiscovery('recommendations')">
        AI album picks
      </button>
      <button type="button" class="secondary" :aria-expanded="active === 'credits'" @click="openDiscovery('credits')">
        Explore musicians
      </button>
    </div>
    <div v-if="active" class="discovery-panel">
      <template v-if="showingRecommendations">
        <p v-if="recommending" role="status">Checking album suggestions against Apple Music…</p>
        <template v-else-if="recommendationError">
          <p class="discovery-error" role="alert">{{ recommendationError }}</p>
          <button type="button" class="secondary" @click="recommend">Retry album picks</button>
        </template>
        <p v-else-if="recommendations && !recommendations.length">No new albums matched the Apple Music catalog.</p>
      </template>
      <template v-else>
        <div v-if="credits?.length">
          <label for="discovery-musician">Musician on this album</label>
          <select id="discovery-musician" :disabled="busy" :value="selected?.id ?? ''"
            @change="explore(credits?.find(person => person.id === ($event.target as HTMLSelectElement).value))">
            <option value="" disabled>Choose a musician</option>
            <option v-for="person in credits" :key="person.id" :value="person.id">
              {{ person.name }}{{ person.roles.length ? ' · ' + person.roles.join(', ') : '' }}
            </option>
          </select>
        </div>
        <p v-else-if="credits">{{ matched ? 'No musician credits found.' : 'No matching album found in MusicBrainz.' }}</p>
        <p v-if="busy" role="status">{{ selected ? 'Finding albums by ' + selected.name + '…' : 'Looking up MusicBrainz credits…' }}</p>
        <template v-else-if="error">
          <p class="discovery-error" role="alert">{{ error }}</p>
          <button type="button" class="secondary" @click="explore(selected)">Retry MusicBrainz lookup</button>
        </template>
        <template v-else-if="selected">
          <h4>Albums credited to {{ selected.name }}</h4>
          <p v-if="!albums.length">No additional albums found.</p>
        </template>
      </template>

      <ul v-if="visibleAlbums.length" class="discovery-results" :aria-label="showingRecommendations ? 'AI album picks' : 'Musician albums'">
        <li v-for="album in visibleAlbums" :key="album.id">
          <strong>{{ album.title }}</strong>
          <p class="discovery-meta">{{ album.artist }}<span v-if="album.year"> · {{ album.year }}</span></p>
          <p v-if="album.reason">{{ album.reason }}</p>
          <div class="discovery-links">
            <a :href="appleSearch(album)" target="_blank" rel="noopener noreferrer">Search Apple Music</a>
            <a v-if="!showingRecommendations" :href="'https://musicbrainz.org/release-group/' + album.id"
              target="_blank" rel="noopener noreferrer">MusicBrainz</a>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.discovery {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  display: grid;
  gap: 10px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.discovery-actions, .discovery-links { display: flex; flex-wrap: wrap; gap: 8px; }
.discovery-actions .secondary, .discovery-panel .secondary { white-space: normal; }
.discovery-actions button[aria-expanded="true"] { background: #e3eadb; border-color: var(--green); }
.discovery-panel { display: grid; gap: 10px; min-width: 0; font-size: .875rem; }
.discovery-panel select { margin-top: 5px; }
.discovery-panel h4 { margin: 0; font-size: .9rem; }
.discovery-results { display: grid; gap: 8px; list-style: none; margin: 0; padding: 0; }
.discovery-results li { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; background: #fff; }
.discovery-meta { color: var(--muted); }
.discovery-links { margin-top: 5px; }
.discovery-links a { color: var(--green); text-decoration: underline; }
.discovery-error { color: #943b2c; }
@media (max-width: 650px) {
  .discovery-actions > button { flex: 1 1 auto; }
  .discovery-panel select { font-size: 16px; }
}
</style>
