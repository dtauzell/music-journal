<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { appleEntry, appleYear, appleSearchUrl, type AppleResult, appleLookupUrl, appleMusicReference, exactAppleEntry } from '../shared/apple-catalog'
import Icon from './Icon.vue'
import Cover from './Cover.vue'
import MusicDiscovery from './MusicDiscovery.vue'
const deployTag = import.meta.env.VITE_DEPLOY_TAG
type Entry = { id?: string; hearted?: number; kind:'album'|'song'; title:string; artist:string; album:string; notes:string; genre:string; artwork_url:string; music_url:string; catalog_id:string; created_at?:string; updated_at?:string }
type User = { id:string; email:string; role:'admin'|'user' }
type Account = User & { enabled:number; has_password:number; last_login_at:string|null; created_at:string }
type Audit = { id:string; actor_email:string; target_email:string; action:string; created_at:string }
const user = ref<User|null>(null), booting = ref(true), config = reactive({devAuth:false,passwordAuthConfigured:false})
const view = ref('library'), entries = ref<Entry[]>([]), total = ref(0), stats = reactive({total:0,albums:0,songs:0,with_notes:0})
const albumPicks = ref<(Entry & { genre_group: string })[]>([])
const loadingPicks = ref(false)
const picksError = ref('')
let picksVersion = 0

async function pickAlbums() {
  view.value = 'picks'
  const version = ++picksVersion
  loadingPicks.value = true
  picksError.value = ''
  try {
    const result = await api<{ entries: typeof albumPicks.value }>('/api/album-picks')
    if (version === picksVersion) albumPicks.value = result.entries
  } catch (cause) {
    if (version === picksVersion) picksError.value = (cause as Error).message
  } finally {
    if (version === picksVersion) loadingPicks.value = false
  }
}

const yearAlbums = ref<(Entry & { year: string | null })[]>([])
type RecordItem = { id:string; discogs_id:number|null; review_id:string|null; artist:string; title:string; label:string; catalog_number:string; barcode:string; year:number|null; country:string; format:string; genre:string; cover_url:string; media_condition:string; sleeve_condition:string; notes:string; added_at:string }
const records = ref<RecordItem[]>([]), recordQuery = ref(''), recordGenre = ref(''), recordGenres = ref<string[]>([]), recordError = ref(''), recordBusy = ref(false)
const removedRecord = ref<RecordItem|null>(null)
const recordAddedPrompt=ref<RecordItem|null>(null), reviewRecordId=ref<string|null>(null)
const recordSort=ref<'artist'|'title'|'year'|'added'|'genre'>('artist'), recordLayout=ref<'grid'|'list'>('grid')
const recordArtworkSize = ref(localStorage.getItem('record-artwork-size') === 'small' ? 'small' : 'large')
watch(recordArtworkSize, size => localStorage.setItem('record-artwork-size', size))
const confirmingRecordId=ref<string|null>(null), sessionAdded=ref(0)
let recordSearchTimer:ReturnType<typeof setTimeout>|undefined
const sortedRecords=computed(()=>{
  const list=[...records.value], collator=new Intl.Collator(undefined,{sensitivity:'base',numeric:true})
  if(recordSort.value==='title') list.sort((a,b)=>collator.compare(a.title,b.title)||collator.compare(a.artist,b.artist))
  else if(recordSort.value==='year') list.sort((a,b)=>(b.year??0)-(a.year??0)||collator.compare(a.title,b.title))
  else if(recordSort.value==='added') list.sort((a,b)=>(b.added_at||'').localeCompare(a.added_at||''))
  else if(recordSort.value==='genre') list.sort((a,b)=>{
    const ag=a.genre.trim(), bg=b.genre.trim()
    if(!ag&&bg) return 1
    if(ag&&!bg) return -1
    return collator.compare(ag,bg)||collator.compare(a.artist,b.artist)||collator.compare(a.title,b.title)
  })
  else list.sort((a,b)=>collator.compare(a.artist,b.artist)||collator.compare(a.title,b.title))
  return list
})
function recordSubtitle(record:RecordItem) { return [record.label,record.catalog_number,record.country,record.format].filter(Boolean).join(' · ') }
function recordConditionLine(record:RecordItem) { return [record.media_condition&&`Media ${record.media_condition}`,record.sleeve_condition&&`Sleeve ${record.sleeve_condition}`,record.notes].filter(Boolean).join(' · ') }
function queueRecordSearch() { clearTimeout(recordSearchTimer); recordSearchTimer=setTimeout(()=>void loadRecords(),250) }
type AppleRecordCandidate = { title:string; artist:string; cover_url:string; genre:string; year:number|null }
const appleRecordQuery=ref(''), appleRecordResults=ref<AppleRecordCandidate[]>([]), appleRecordBusy=ref(false), appleRecordMessage=ref('')
const photoInput=ref<HTMLInputElement>(), photoBusy=ref(false)
const recordTab=ref<'identify'|'manual'>('identify')
const recordDraft = reactive({ artist:'', title:'', label:'', catalog_number:'', barcode:'', year:null as number|null, country:'', format:'Vinyl', genre:'', cover_url:'', media_condition:'', sleeve_condition:'', notes:'' })
const editingRecord = ref<string|null>(null)
async function loadRecords() {
  recordBusy.value=true; recordError.value=''
  try {
    const data=await api<{records:RecordItem[]; genres?:string[]}>(`/api/records?${new URLSearchParams({q:recordQuery.value,genre:recordGenre.value})}`)
    records.value=data.records
    recordGenres.value=data.genres||[]
  }
  catch(e) { recordError.value=recordFailure(e,'Could not load your collection. Check your connection and try again.') }
  finally { recordBusy.value=false }
}
function recordFailure(cause:unknown,fallback:string) {
  if(!online.value) return 'You’re offline. Reconnect, then try again.'
  const message=(cause as Error)?.message||''
  if(message.startsWith('Enter ')) return message
  if(message.includes('Use an HTTPS cover URL')) return 'Use an HTTPS link for the cover image.'
  if(message==='Record not found') return 'This record is no longer in your collection. Refresh the list and try again.'
  return fallback
}
function openRecords() { view.value='records'; recordTab.value='identify'; sessionAdded.value=0; resetIdentify(); void loadRecords() }
function newRecord() { editingRecord.value=null; recordTab.value='identify'; Object.assign(recordDraft,{artist:'',title:'',label:'',catalog_number:'',barcode:'',year:null,country:'',format:'Vinyl',genre:'',cover_url:'',media_condition:'',sleeve_condition:'',notes:''}); resetIdentify() }
function selectIdentifyTab() { editingRecord.value=null; recordTab.value='identify' }
function selectManualTab() { resetIdentify(); recordTab.value='manual' }
function editRecord(record:RecordItem) { resetIdentify(); editingRecord.value=record.id; recordTab.value='manual'; Object.assign(recordDraft,record) }
async function saveRecord() {
  recordBusy.value=true; recordError.value=''
  try {
    const creating=!editingRecord.value
    const result=await api<{record:RecordItem}>(editingRecord.value?`/api/records/${editingRecord.value}`:'/api/records',{method:creating?'POST':'PUT',body:JSON.stringify(recordDraft)})
    await loadRecords()
    if(creating) recordAddedPrompt.value=result.record
    newRecord()
  }
  catch(e) { recordError.value=recordFailure(e,'Could not save this record. Check the details and try again; your entries are still here.') }
  finally { recordBusy.value=false }
}
async function deleteRecord(record:RecordItem) {
  recordBusy.value=true; recordError.value=''
  try {
    await api(`/api/records/${record.id}`,{method:'DELETE'})
    confirmingRecordId.value=null
    removedRecord.value=record
    await loadRecords()
    newRecord()
  } catch(e) {
    confirmingRecordId.value=record.id
    recordError.value=recordFailure(e,'Could not remove this record. It is still in your collection. Try again.')
  } finally { recordBusy.value=false }
}
async function undoRecordDeletion() {
  const record=removedRecord.value
  if(!record||recordBusy.value) return
  recordBusy.value=true; recordError.value=''
  try {
    const restored=await api<{record:RecordItem}>('/api/records',{method:'POST',body:JSON.stringify({discogs_id:record.discogs_id,artist:record.artist,title:record.title,label:record.label,catalog_number:record.catalog_number,barcode:record.barcode,year:record.year,country:record.country,format:record.format,genre:record.genre,cover_url:record.cover_url,media_condition:record.media_condition,sleeve_condition:record.sleeve_condition,notes:record.notes})})
    if(record.review_id) await api(`/api/records/${restored.record.id}/review`,{method:'PUT',body:JSON.stringify({entry_id:record.review_id})})
    removedRecord.value=null
    await loadRecords()
    notice.value=`Restored “${record.title}” to your collection.`
  } catch(e) { recordError.value=recordFailure(e,'Could not restore this record. It remains available to undo; try again.') }
  finally { recordBusy.value=false }
}
function resetIdentify() {
  appleRecordResults.value=[]; appleRecordMessage.value=''; appleRecordQuery.value=''
}
async function searchAppleRecords(query=appleRecordQuery.value):Promise<boolean> {
  const q=query.trim()
  if(q.length<2) { appleRecordMessage.value='Enter at least 2 characters to search.'; return false }
  appleRecordQuery.value=q
  appleRecordBusy.value=true; recordError.value=''; appleRecordMessage.value='Searching Apple Music…'; appleRecordResults.value=[]
  try {
    let candidates:AppleRecordCandidate[]
    try {
      const response=await fetch(appleSearchUrl(q,'album'),{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(8000)})
      if(!response.ok) throw new Error(`Apple’s catalog returned HTTP ${response.status}.`)
      const data=await response.json() as {results:AppleResult[]}
      candidates=data.results.filter(item=>item.collectionName&&item.artistName).map(item=>({title:item.collectionName,artist:item.artistName,cover_url:item.artworkUrl100?.replace('100x100bb','600x600bb')||'',genre:item.primaryGenreName||'',year:appleYear(item)}))
    } catch {
      const data=await api<{results:(Entry & { year?:number|null })[]}>(`/api/search?${new URLSearchParams({q,kind:'album'})}`)
      candidates=data.results.map(item=>({title:item.title,artist:item.artist,cover_url:item.artwork_url,genre:item.genre||'',year:typeof item.year==='number'?item.year:null}))
    }
    appleRecordResults.value=candidates
    appleRecordMessage.value=appleRecordResults.value.length?`Found ${appleRecordResults.value.length} albums. Choose one to add it; genre and year are included when Apple provides them, and pressing details can be filled in later.`:'No albums found. Try another search or add the record manually.'
    return appleRecordResults.value.length>0
  } catch(error) {
    appleRecordMessage.value='Apple Music search is unavailable right now. Try again or add the record manually.'
    recordError.value=recordFailure(error,'Could not search Apple Music. Try again or add the record manually.')
    return false
  } finally { appleRecordBusy.value=false }
}
async function downscaleRecordPhoto(file:File) {
  return new Promise<{image:string;mime_type:string}>((resolve,reject)=>{
    const img=new Image(),reader=new FileReader()
    reader.onerror=()=>reject(new Error('Could not read the selected photo.'))
    reader.onload=()=>{
      img.onerror=()=>reject(new Error('Could not open the selected photo.'))
      img.onload=()=>{
        const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight)),canvas=document.createElement('canvas')
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale))
        const ctx=canvas.getContext('2d')
        if(!ctx){reject(new Error('Could not resize this photo.'));return}
        ctx.drawImage(img,0,0,canvas.width,canvas.height)
        resolve({image:canvas.toDataURL('image/jpeg',.78),mime_type:'image/jpeg'})
      }
      img.src=String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}
async function identifyRecordPhoto(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0];input.value=''
  if(!file)return
  photoBusy.value=true;recordError.value='';appleRecordMessage.value='Reading the photo…';appleRecordResults.value=[]
  try {
    const image=await downscaleRecordPhoto(file)
    const result=await api<{identified:{artist:string|null;title:string|null}}>('/api/records/identify',{method:'POST',body:JSON.stringify(image)})
    const artist=result.identified.artist?.trim()||'',title=result.identified.title?.trim()||''
    const combined=[artist,title].filter(Boolean).join(' ')
    if(combined.length<2)throw new Error('Could not read an artist and album title. Try a sharper photo or search by text.')
    appleRecordMessage.value=`Read “${combined}” from the photo. Searching Apple Music…`
    const found=title?await searchAppleRecords(title):false
    if(!found&&artist&&title)await searchAppleRecords(combined)
    else if(!found&&artist)await searchAppleRecords(artist)
  } catch(error) {
    recordError.value=recordFailure(error,'Could not read this photo. Try a clearer image or search by text.')
    appleRecordMessage.value='Photo identification did not finish.'
  } finally { photoBusy.value=false }
}
async function chooseAppleRecord(candidate:AppleRecordCandidate) {
  recordBusy.value=true; recordError.value=''
  try {
    const result=await api<{record:RecordItem}>('/api/records',{method:'POST',body:JSON.stringify({artist:candidate.artist,title:candidate.title,cover_url:candidate.cover_url,format:'Vinyl',genre:candidate.genre||'',year:candidate.year})})
    await loadRecords(); sessionAdded.value++; recordAddedPrompt.value=result.record; newRecord()
  } catch(error) { recordError.value=recordFailure(error,'Could not add this record. Try again or add it manually.') }
  finally { recordBusy.value=false }
}
async function addReviewForRecord(record:RecordItem) {
  recordAddedPrompt.value=null
  view.value='library'
  try {
    const existing=(await api<{entries:Entry[]}>(`/api/entries?${new URLSearchParams({q:record.title,kind:'album'})}`)).entries
      .find(entry=>entry.artist.trim().toLocaleLowerCase()===record.artist.trim().toLocaleLowerCase()&&entry.title.trim().toLocaleLowerCase()===record.title.trim().toLocaleLowerCase())
    await openEditor(existing)
    if(existing) {
      reviewRecordId.value=record.id
      return
    }
    Object.assign(draft,fresh(),{kind:'album',title:record.title,artist:record.artist,album:record.title,artwork_url:record.cover_url})
    manual.value=true
    reviewRecordId.value=record.id
    original.value=JSON.stringify(draft)
  } catch(cause) { error.value=(cause as Error).message }
}
async function openRecordReview(record:RecordItem) {
  if(!record.review_id) return
  try {
    const {entry}=await api<{entry:Entry}>(`/api/entries/${record.review_id}`)
    view.value='library'
    await openEditor(entry)
  } catch(cause) { error.value=(cause as Error).message }
}
const loadingYears = ref(false)
const yearsError = ref('')
let yearsVersion = 0
const albumsByYear = computed(() => {
  const years = new Map<string, Entry[]>()
  for (const album of yearAlbums.value) {
    const year = album.year ?? 'Unknown year'
    if (!years.has(year)) years.set(year, [])
    years.get(year)!.push(album)
  }
  return [...years]
})

async function openYears() {
  view.value = 'years'
  const version = ++yearsVersion
  loadingYears.value = true
  yearsError.value = ''
  try {
    const result = await api<{ entries: typeof yearAlbums.value }>('/api/year-in-music')
    if (version === yearsVersion) yearAlbums.value = result.entries
  } catch (cause) {
    if (version === yearsVersion) yearsError.value = (cause as Error).message
  } finally {
    if (version === yearsVersion) loadingYears.value = false
  }
}

const heartedOnly = ref(false)
const query = ref(''), kind = ref(''), genre = ref(''), genres = ref<string[]>([]), sort = ref('updated'), page = ref(1), layout = ref('grid'), loading = ref(false)
const librarySearchInput = ref<HTMLInputElement>()
const artworkSize = ref(localStorage.getItem('journal-artwork-size') === 'large' ? 'large' : 'small')
watch(artworkSize, size => localStorage.setItem('journal-artwork-size', size))
const error = ref(''), notice = ref(''), busy = ref(false), online = ref(navigator.onLine)
const dialog = ref<HTMLDialogElement>(), mode = ref<'new'|'edit'>('new'), search = ref(''), searching = ref(false), searched = ref(false), results = ref<Entry[]>([])
const fresh = (): Entry => ({id:undefined,created_at:undefined,updated_at:undefined,kind:'album',title:'',artist:'',album:'',notes:'',genre:'',artwork_url:'',music_url:'',catalog_id:''})
const draft = reactive<Entry>(fresh()), original = ref(''), modalError = ref(''), manual = ref(false)
const accounts = ref<Account[]>([]), audit = ref<Audit[]>([])
type OpenRouterCall = {id:string;requested_at:string;model:string;requested_model:string;cost:number|null;result:string;error:string}
const aiCalls=ref<OpenRouterCall[]>([]), aiCallsLoading=ref(false), aiCallsError=ref('')
const invite = reactive({email:'',role:'user'}), settingsTab = ref('data')
const credentials = reactive({email:'',password:''})
function appleMusicLink(entry: Entry) {
  try {
    const url = new URL(entry.music_url)
    if (url.protocol === 'https:' && url.hostname.toLowerCase() === 'music.apple.com') return { href: url.href, search: false }
  } catch { /* Entries may not have a saved link. */ }
  return { href: `https://music.apple.com/us/search?${new URLSearchParams({term: `${entry.artist} ${entry.title}`})}`, search: true }
}
const dirty = computed(()=>JSON.stringify(draft)!==original.value)
const date = (s?:string|null) => s ? new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'}).format(new Date(s)) : 'Never'
const updatedOnDifferentDay = (entry:Entry) => Boolean(entry.created_at && entry.updated_at && new Date(entry.created_at).toDateString() !== new Date(entry.updated_at).toDateString())
let metadataNeeded=true
let requestVersion=0, searchVersion=0, searchTimer:ReturnType<typeof setTimeout>
function preserveDraft() {
  if (user.value && dialog.value?.open && dirty.value) {
    sessionStorage.setItem('journal-draft', JSON.stringify({ userId: user.value.id, entry: draft }))
  }
}
async function restoreDraft() {
  const stored = sessionStorage.getItem('journal-draft')
  if (!stored) return
  try {
    const saved = JSON.parse(stored)
    if (saved.userId === user.value?.id) {
      await openEditor(saved.entry)
      mode.value = saved.entry.id ? 'edit' : 'new'
      manual.value = true
      original.value = ''
      notice.value = 'Your unsaved entry has been restored.'
    }
  } catch { sessionStorage.removeItem('journal-draft') }
}
function clearPrivateState() { yearsVersion++; yearAlbums.value=[]; loadingYears.value=false; yearsError.value=''; picksVersion++; albumPicks.value=[]; loadingPicks.value=false; picksError.value=''; metadataNeeded=true; requestVersion++; searchVersion++; Object.assign(stats,{total:0,albums:0,songs:0,with_notes:0}); query.value=''; heartedOnly.value=false; kind.value=''; genre.value=''; genres.value=[]; page.value=1; user.value=null; entries.value=[]; accounts.value=[]; audit.value=[]; records.value=[]; recordQuery.value=''; recordGenre.value=''; recordGenres.value=[]; recordError.value=''; removedRecord.value=null; recordAddedPrompt.value=null; reviewRecordId.value=null; Object.assign(draft,fresh()); dialog.value?.close() }
async function api<T = any>(path:string, options:RequestInit = {}):Promise<T> {
  const response = await fetch(path,{...options,headers:{'Content-Type':'application/json',...(user.value ? {'X-Journal-User':user.value.id} : {}),...options.headers}})
  const data = await response.json()
  if(!response.ok) { if((response.status===401 || response.status===409 && data.error==='Account changed. Please sign in again.') && user.value) { preserveDraft(); clearPrivateState(); error.value='Sign in again. Your unsaved entry will be restored for the same account.' } throw new Error(data.error || 'Request failed') }
  return data
}
async function perform(fn:()=>Promise<void>) { if(busy.value) return; busy.value=true; error.value=''; try { await fn() } catch(e) { error.value=(e as Error).message } finally { busy.value=false } }
const pendingHearts = reactive(new Set<string>())
async function toggleHeart(entry: Entry) {
  const id = entry.id
  if (!id || pendingHearts.has(id)) return
  pendingHearts.add(id)
  error.value = ''
  try {
    const result = await api<{ hearted: number }>(`/api/entries/${encodeURIComponent(id)}/heart`, {
      method: 'PATCH',
      body: JSON.stringify({ hearted: !entry.hearted })
    })
    const current = entries.value.find(item => item.id === id)
    if (current) current.hearted = result.hearted
    if (heartedOnly.value) await loadLibrary()
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    pendingHearts.delete(id)
  }
}
async function loadLibrary() {
  if(!user.value) return
  const version=++requestVersion; loading.value=true
  try { const data = await api(`/api/entries?${new URLSearchParams({q:query.value,kind:kind.value,genre:genre.value,hearted:heartedOnly.value ? '1' : '0',sort:sort.value,page:String(page.value),metadata:metadataNeeded?'1':'0'})}`); if(version!==requestVersion) return; entries.value=data.entries; if(data.genres) { genres.value=data.genres; metadataNeeded=false } total.value=data.total; if(data.stats) Object.assign(stats,data.stats); if(page.value > Math.max(1,Math.ceil(data.total/60))) page.value=Math.max(1,Math.ceil(data.total/60)) }
  catch(e) { if(version===requestVersion) error.value=(e as Error).message }
  finally { if(version===requestVersion) loading.value=false }
}
watch([query,kind,genre,heartedOnly,sort],()=>{ page.value=1 })
watch([query,kind,genre,heartedOnly,sort,page],()=>{ clearTimeout(searchTimer); searchTimer=setTimeout(loadLibrary,200) })
async function refreshSession() { user.value=await api<User>('/api/me'); await loadLibrary(); await restoreDraft(); await openSharedMusic() }
function handleLibraryShortcut(event:KeyboardEvent) {
  if(event.defaultPrevented||event.repeat||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||view.value!=='library'||dialog.value?.open) return
  if(event.target instanceof HTMLElement && (event.target.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName))) return
  if(event.key==='/') { event.preventDefault(); librarySearchInput.value?.focus() }
  else if(event.key.toLowerCase()==='n') { event.preventDefault(); openEditor() }
}
onMounted(async()=>{
  window.addEventListener('keydown',handleLibraryShortcut)
  window.addEventListener('hashchange', () => void openSharedMusic())
  window.addEventListener('online',()=>online.value=true); window.addEventListener('offline',()=>online.value=false)
  window.addEventListener('beforeunload',e=>{ if(dialog.value?.open && dirty.value) e.preventDefault() })
  try { Object.assign(config,await api('/api/config')); await refreshSession() } catch(e) { if((e as Error).message!=='Please sign in to continue') error.value=(e as Error).message } finally { booting.value=false }
})
onUnmounted(()=>window.removeEventListener('keydown',handleLibraryShortcut))
async function devLogin() { await perform(async()=>{ await api('/auth/dev',{method:'POST'}); await refreshSession() }) }
async function login() { await perform(async()=>{ await api('/auth/login',{method:'POST',body:JSON.stringify(credentials)}); credentials.password=''; await refreshSession() }) }
async function logout() { await perform(async()=>{ await api('/auth/logout',{method:'POST'}); clearPrivateState(); notice.value=''; view.value='library' }) }
const editorVersion = ref(0)
async function openEditor(entry?:Entry) {
  reviewRecordId.value=null
  editorVersion.value++
  mode.value=entry?'edit':'new'; Object.assign(draft,fresh(),entry || {}); original.value=JSON.stringify(draft)
  searching.value=false; manual.value=Boolean(entry); search.value=''; results.value=[]; searched.value=false; modalError.value=''; notice.value=''; searchVersion++
  await nextTick(); dialog.value?.showModal()
}
function closeEditor() { if(busy.value) return; if(dirty.value && !confirm('Discard your unsaved changes?')) return; dialog.value?.close(); reviewRecordId.value=null; sessionStorage.removeItem('journal-draft'); searchVersion++ }
const fallbackLink = ref('')
async function findMusic(useWebSearch = false) {
  if(search.value.trim().length<2) return
  const version=++searchVersion; searching.value=true; modalError.value=''
  const q = search.value.trim()
  const link = appleMusicReference(q)
  fallbackLink.value = ''
  results.value = []
  searched.value = false
  try {
    if (link && !useWebSearch) {
      try {
        const response = await fetch(appleLookupUrl(link), { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000) })
        if (!response.ok) throw new Error()
        const { results: items } = await response.json()
        const entry = exactAppleEntry(link, items)
        if (!entry) throw new Error()
        if (version === searchVersion) results.value = [entry]
      } catch {
        if (version === searchVersion) fallbackLink.value = q
      }
    } else if (!link && !/^https?:\/\//i.test(q) && q.length <= 200) {
      const kind = draft.kind
      let matches: Entry[]
      try {
        const response = await fetch(appleSearchUrl(q, kind), {
          credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000)
        })
        if (!response.ok) throw new Error()
        const data = await response.json() as { results: AppleResult[] }
        matches = data.results.map(item => appleEntry(item, kind))
      } catch {
        if (version !== searchVersion) return
        const data = await api(`/api/search?${new URLSearchParams({ q, kind })}`)
        matches = data.results
      }
      if (version === searchVersion) results.value = matches
    } else {
      const data = await api(`/api/search?${new URLSearchParams({ q, kind: draft.kind, ...(useWebSearch ? { provider: 'web' } : {}) })}`)
      if (version === searchVersion) results.value = data.results
    }
    if (version === searchVersion) searched.value = true
  }
  catch(e) { if(version===searchVersion) modalError.value=(e as Error).message }
  finally { if(version===searchVersion) searching.value=false }
}
async function openSharedMusic() {
  const params = new URLSearchParams(location.hash.slice(1))
  const link = params.get('appleMusic')
  const title = params.get('nowPlaying')?.trim().slice(0, 300)
  const artist = params.get('artist')?.trim().slice(0, 300)
  if (title && artist && user.value && !dialog.value?.open) {
    view.value = 'library'
    await openEditor()
    choose({ ...fresh(), title, artist, album: title })
    history.replaceState(history.state, '', location.pathname + location.search)
    return
  }
  if (!link || !user.value || dialog.value?.open) return
  view.value = 'library'
  await openEditor()
  search.value = link
  await findMusic()
  if (!user.value || !dialog.value?.open) return
  if (results.value.length === 1) choose(results.value[0])
  history.replaceState(history.state, '', location.pathname + location.search)
}

function choose(entry:Entry) { Object.assign(draft,entry); manual.value=true; results.value=[] }
function addManually() {
  if (!draft.music_url) {
    try {
      const url = new URL(search.value.trim())
      const type = url.pathname.split('/')[2]
      if (url.origin === 'https://music.apple.com' && !url.username && !url.password &&
          (type === 'album' || type === 'song')) {
        draft.music_url = url.href
        draft.kind = type === 'song' || /^\d+$/.test(url.searchParams.get('i') ?? '') ? 'song' : 'album'
      }
    } catch {
      // The search field can also contain a title or artist.
    }
  }
  searchVersion++
  searching.value = false
  modalError.value = ''
  manual.value = true
}
async function save() {
  if(busy.value) return; busy.value=true; modalError.value=''
  try {
    const linkReview=Boolean(reviewRecordId.value)
    const result=await api<{entry:Entry;created?:boolean}>(draft.id?`/api/entries/${draft.id}`:'/api/entries',{method:draft.id?'PUT':'POST',body:JSON.stringify(draft)})
    if(reviewRecordId.value&&result.entry.id) await api(`/api/records/${reviewRecordId.value}/review`,{method:'PUT',body:JSON.stringify({entry_id:result.entry.id})})
    reviewRecordId.value=null
    metadataNeeded=true; sessionStorage.removeItem('journal-draft'); dialog.value?.close(); notice.value=linkReview?mode.value==='edit'?'Your changes are saved and linked to the record.':result.created?'Added to your journal and linked to the record.':'Your existing journal entry is linked to the record.':mode.value==='edit'?'Your changes are saved.':result.created?'Added to your journal.':'Already in your journal. Your original notes are unchanged.'; await loadLibrary(); if (view.value === 'years') await openYears()
  }
  catch(e) { modalError.value=(e as Error).message }
  finally { busy.value=false }
}
async function remove() {
  if(!confirm(`Delete “${draft.title}” and its notes? This cannot be undone.`)) return
  busy.value=true; modalError.value=''
  try { await api(`/api/entries/${draft.id}`,{method:'DELETE'}); metadataNeeded=true; dialog.value?.close(); notice.value='Entry deleted.'; await loadLibrary(); if (view.value === 'years') await openYears() } catch(e) { modalError.value=(e as Error).message } finally { busy.value=false }
}
async function openSettings() { view.value='settings'; settingsTab.value='data'; await perform(loadSettings) }
async function loadSettings() {
  if(user.value?.role==='admin') { accounts.value=(await api('/api/admin/accounts')).accounts; audit.value=(await api('/api/admin/audit')).events }
}
async function loadAiCalls() {
  aiCallsLoading.value=true; aiCallsError.value=''
  try { aiCalls.value=(await api<{calls:OpenRouterCall[]}>('/api/openrouter/calls')).calls }
  catch(e) { aiCallsError.value=(e as Error).message }
  finally { aiCallsLoading.value=false }
}
function showAiCalls() { settingsTab.value='ai'; void loadAiCalls() }
function callCost(cost:number|null) { return cost===null ? 'Cost unavailable' : cost===0 ? '$0.00' : `$${cost<0.01?cost.toFixed(6):cost.toFixed(4)}` }
async function addAccount() { await perform(async()=>{await api('/api/admin/accounts',{method:'POST',body:JSON.stringify(invite)}); invite.email=''; await loadSettings(); notice.value='Account authorized.'}) }
function changeRole(a:Account,event:Event) { const select=event.target as HTMLSelectElement; const role=select.value; select.value=a.role; void changeAccount(a,{role}) }
async function changeAccount(a:Account,changes:{role?:string;enabled?:boolean}) {
  if(changes.enabled===false && !confirm(`Disable ${a.email}? Their current sessions and capture tokens will be revoked.`)) return
  await perform(async()=>{await api(`/api/admin/accounts/${a.id}`,{method:'PATCH',body:JSON.stringify({role:a.role,enabled:Boolean(a.enabled),...changes})}); await refreshSession(); await loadSettings()})
}
function exportData() { window.location.assign('/api/export') }
</script>

<template>
  <div v-if="booting" class="boot"><img src="/icon.svg" width="56" height="56" alt=""><p>Opening your journal…</p></div>
  <div v-else-if="!user" class="login-layout">
    <section class="login-art"><a class="brand" href="/"><img src="/icon.svg" alt="" width="38" height="38">music journal<span class="brand-dot">.</span></a><div class="login-copy"><h1>Music Journal</h1><p>Albums, songs, and notes.</p></div><div class="record-art" aria-hidden="true"><div class="sleeve"><span>THE LISTENING<br>COLLECTION</span><div class="sleeve-orbit"/><small>SIDE A · YOUR JOURNAL</small></div><div class="big-record"><div class="record-label"><span>music<br>journal.</span></div></div></div></section>
    <section class="login-form"><div class="login-box"><span class="eyebrow">YOUR PERSONAL MUSIC JOURNAL</span><h2>Welcome back.</h2><p>Sign in to open your journal.</p><div v-if="error" class="alert error" role="alert">{{ error }}</div><form v-if="config.passwordAuthConfigured" class="login-fields" @submit.prevent="login"><label>Email<input v-model="credentials.email" type="email" autocomplete="username" required maxlength="254"></label><label>Password<input v-model="credentials.password" type="password" autocomplete="current-password" required maxlength="1024"></label><button class="primary" :disabled="busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button></form><p v-else class="setup-message">Password sign-in is not configured. Set the AUTH_PEPPER secret and follow the account setup instructions in the README.</p><p v-if="config.passwordAuthConfigured" class="small muted login-help">There is no email password reset. Contact your journal administrator for account help.</p><button v-if="config.devAuth" class="primary" :disabled="busy" @click="devLogin">{{ busy ? 'Opening…' : 'Open local journal' }}</button><p v-if="config.devAuth" class="small muted">Development access · available on this Mac only</p><div class="privacy-note"><Icon name="lock" :size="16"/><span>Private by default. Access is by invitation.</span></div></div></section>
  </div>
  <div v-else class="app-layout">
    <aside class="sidebar"><a href="#" class="brand" @click.prevent="view='library'"><img src="/icon.svg" alt="" width="35" height="35"><span>music journal<span class="brand-dot">.</span></span></a><p class="nav-label">YOUR SPACE</p><nav aria-label="Main navigation"><button :class="{active:view==='library'}" @click="view='library'"><Icon name="library"/><span class="nav-text">My library</span><span class="nav-count">{{ stats.total }}</span></button><button :class="{active:view==='records'}" @click="openRecords"><Icon name="disc"/><span class="nav-text">Records</span></button><button :class="{active:view==='settings'}" @click="openSettings"><Icon name="settings"/><span class="nav-text">Settings</span></button></nav><div v-if="genres.length" class="genre-sidebar"><p class="nav-label">GENRES</p><nav aria-label="Filter by genre"><button :class="{active:view==='library' && !genre}" :aria-pressed="view==='library' && !genre" @click="view='library';genre='';kind='';query=''">All genres</button><button v-for="g in genres" :key="g" :class="{active:view==='library' && genre===g}" :aria-pressed="view==='library' && genre===g" @click="view='library';genre=g;kind='';query=''">{{ g }}</button></nav></div><div class="profile"><div class="avatar">{{ user.email.charAt(0).toUpperCase() }}</div><div><strong>{{ user.email.split('@')[0] }}</strong><span>{{ user.role==='admin'?'Administrator':'Personal journal' }}</span></div><button class="icon-button" aria-label="Sign out" :disabled="busy" @click="logout"><Icon name="logout" :size="18"/></button></div></aside>
    <main class="main"><header class="topbar"><div><span class="muted">Your space</span><span class="slash">/</span>{{ view==='library'?'My library':view==='records'?'Records':view==='picks'?'Pick one for me':view==='years'?'Year in Music':'Settings' }}</div><span class="private-label"><Icon name="lock" :size="14"/> Private journal</span></header>
      <div v-if="!online" class="alert error" role="status">You’re offline. Reconnect to load or save your journal.</div>
      <div v-if="error" class="alert error" role="alert">{{ error }}<button class="icon-button" aria-label="Dismiss error" @click="error=''"><Icon name="close" :size="16"/></button></div>
      <div v-if="notice" class="alert success" role="status"><Icon name="check" :size="18"/>{{ notice }}<button class="icon-button" aria-label="Dismiss notification" @click="notice=''"><Icon name="close" :size="16"/></button></div>
      <div v-if="view==='library'" class="page-content library-page">
        <section class="library-toolbar" aria-label="Library controls">
          <div class="library-actions">
            <div class="filter-tabs" aria-label="Music type">
              <button :class="{selected:kind===''}" :aria-pressed="kind===''" @click="kind='';heartedOnly=false">All music <span>{{ stats.total }}</span></button>
              <button :class="{selected:kind==='album'}" :aria-pressed="kind==='album'" @click="kind='album';heartedOnly=false">Albums <span>{{ stats.albums || 0 }}</span></button>
              <button :class="{selected:kind==='song'}" :aria-pressed="kind==='song'" @click="kind='song';heartedOnly=false">Songs <span>{{ stats.songs || 0 }}</span></button>
            </div>
            <button class="primary add-music-button" aria-keyshortcuts="N" title="Press N to add music" @click="openEditor()"><Icon name="plus" :size="17"/>Add music</button>
          </div>
          <div class="library-primary-controls">
            <label class="search-field"><Icon name="search" :size="18"/><input ref="librarySearchInput" v-model="query" aria-label="Search your library" aria-keyshortcuts="/" title="Press / to search" placeholder="Search music or notes…" maxlength="200"><button v-if="query" class="icon-button" aria-label="Clear search" @click="query=''"><Icon name="close" :size="16"/></button></label>
            <select v-model="sort" aria-label="Sort library"><option value="updated">Updated: newest first</option><option value="updated_oldest">Updated: oldest first</option><option value="added">Added: newest first</option><option value="added_oldest">Added: oldest first</option><option value="artist">Artist A–Z</option><option value="title">Title A–Z</option><option value="genre">Genre A–Z</option></select>
            <details class="library-more"><summary>More</summary>
              <div class="library-more-panel">
                <button type="button" class="secondary" :aria-pressed="heartedOnly" @click="heartedOnly = !heartedOnly; if (heartedOnly && kind === 'song') kind = ''"><span aria-hidden="true">♥</span> {{ heartedOnly ? 'Show all music' : 'Hearted only' }}</button>
                <label>Genre<select v-model="genre"><option value="">All genres</option><option v-for="g in genres" :key="g" :value="g">{{ g }}</option></select></label>
                <label v-if="layout==='grid'">Cover size<select v-model="artworkSize"><option value="small">Small</option><option value="large">Large</option></select></label>
                <div class="view-toggle" aria-label="Layout">
                  <button class="icon-button" :class="{selected:layout==='grid'}" :aria-pressed="layout==='grid'" aria-label="Grid view" @click="layout='grid'"><Icon name="grid" :size="17"/></button>
                  <button class="icon-button" :class="{selected:layout==='list'}" :aria-pressed="layout==='list'" aria-label="List view" @click="layout='list'"><Icon name="list" :size="19"/></button>
                </div>
                <button class="secondary" @click="pickAlbums">Pick one for me</button>
                <button class="secondary" @click="openYears">Year in Music</button>
                <p class="keyboard-hint">Keyboard: <kbd>/</kbd> search · <kbd>N</kbd> add</p>
              </div>
            </details>
          </div>
        </section>
        <div class="results-label" role="status" aria-live="polite" :aria-busy="loading"><span>{{ loading ? 'Updating your library…' : `${total} ${total===1?'entry':'entries'}` }}</span><span v-if="stats.with_notes">{{ stats.with_notes }} with notes</span></div>
        <div v-if="entries.length" :class="['music-grid',{ 'music-list':layout==='list', 'small-covers':layout==='grid' && artworkSize==='small' }]" :aria-busy="loading"><article v-for="entry in entries" :key="entry.id" class="music-card"><button class="cover-button" :aria-label="`Edit ${entry.title}`" @click="openEditor(entry)"><Cover :url="entry.artwork_url" :title="entry.title" :artist="entry.artist"/><span class="cover-edit"><Icon name="edit" :size="16"/>Open journal entry</span></button><div class="card-copy"><div class="card-kind"><Icon :name="entry.kind==='album'?'disc':'note'" :size="13"/>{{ entry.kind }}<button v-if="entry.kind === 'album' && entry.id" type="button" class="icon-button album-heart"
          :aria-label="`Heart ${entry.title}`" :aria-pressed="Boolean(entry.hearted)"
          :disabled="pendingHearts.has(entry.id)" @click="toggleHeart(entry)">
          <span aria-hidden="true">{{ entry.hearted ? '♥' : '♡' }}</span>
        </button></div><button class="card-title" @click="openEditor(entry)">{{ entry.title }}</button><p class="artist">{{ entry.artist }}<span v-if="entry.genre"> · {{ entry.genre }}</span></p><p :class="['note-preview',{ 'no-note':!entry.notes }]">{{ entry.notes || 'No notes yet.' }}</p><footer><span>Added {{ date(entry.created_at) }}<template v-if="updatedOnDifferentDay(entry)"> · Updated {{ date(entry.updated_at) }}</template></span><a class="apple-link" :href="appleMusicLink(entry).href" target="_blank" rel="noopener noreferrer" :aria-label="`${appleMusicLink(entry).search ? 'Search for' : 'Open'} ${entry.title} in Apple Music`">{{ appleMusicLink(entry).search ? 'Search Apple Music' : 'Apple Music' }} <Icon name="external" :size="15"/></a></footer></div></article></div>
        <section v-else-if="!loading" class="empty-state"><div class="empty-disc"><Icon name="disc" :size="58"/></div><h2>{{ query || kind || genre || heartedOnly ? 'No music found.' : 'Your library is empty.' }}</h2><p>{{ query || kind || genre || heartedOnly ? 'Try another search or a different filter.' : 'Add an album or song, then keep a few words about what you heard.' }}</p><button v-if="query || kind || genre || heartedOnly" class="secondary" @click="query='';kind='';genre='';heartedOnly=false">Clear filters</button><button v-else class="primary" @click="openEditor()"><Icon name="plus"/>Add your first record</button></section>
        <div v-if="total>60" class="pagination"><button class="secondary" :disabled="page===1" @click="page--">Previous</button><span>Page {{ page }} of {{ Math.ceil(total/60) }}</span><button class="secondary" :disabled="page*60>=total" @click="page++">Next</button></div>

      </div>
      <section v-else-if="view==='records'" class="page-content">
        <header class="page-heading"><div><span class="eyebrow">YOUR VINYL</span><h1>Record collection</h1><p>Keep track of the records you own.</p></div></header>
        <div v-if="recordError" class="alert error record-error" role="alert" aria-live="assertive"><span>{{ recordError }}</span><button v-if="recordTab==='identify'" class="secondary" @click="selectManualTab">Add manually</button><button class="icon-button" aria-label="Dismiss error" @click="recordError=''"><Icon name="close" :size="16"/></button></div>
        <section class="settings-panel wide">
          <div class="record-tabs" role="tablist" aria-label="Add a record">
            <button id="record-tab-identify" role="tab" aria-controls="record-panel-identify" :aria-selected="recordTab==='identify'" :class="{selected:recordTab==='identify'}" @click="selectIdentifyTab">Search Apple Music</button>
            <button id="record-tab-manual" role="tab" aria-controls="record-panel-manual" :aria-selected="recordTab==='manual'" :class="{selected:recordTab==='manual'}" @click="selectManualTab">Add manually</button>
          </div>
          <div v-if="recordTab==='manual'" id="record-panel-manual" role="tabpanel" aria-labelledby="record-tab-manual">
          <h2>{{ editingRecord ? 'Edit record' : 'Add a record' }}</h2>
          <form class="record-form" @submit.prevent="saveRecord">
            <label>Artist<input v-model="recordDraft.artist" required maxlength="300"></label>
            <label>Title<input v-model="recordDraft.title" required maxlength="300"></label>
            <label>Genre<input v-model="recordDraft.genre" list="known-record-genres" maxlength="100" placeholder="e.g. Jazz"></label>
            <label class="record-notes">Notes (optional)<textarea v-model="recordDraft.notes" rows="3" maxlength="50000"></textarea></label>
            <datalist id="known-record-genres"><option v-for="g in recordGenres" :key="g" :value="g"/></datalist>
            <details class="record-extra-fields" :open="Boolean(editingRecord)">
              <summary>Optional details and condition</summary>
              <div class="record-extra-grid">
                <label>Label<input v-model="recordDraft.label" maxlength="300"></label>
                <label>Catalog number<input v-model="recordDraft.catalog_number" maxlength="100"></label>
                <label>Year<input v-model.number="recordDraft.year" type="number" min="1800" max="2200"></label>
                <label>Country<input v-model="recordDraft.country" maxlength="100"></label>
                <label>Format<input v-model="recordDraft.format" maxlength="100"></label>
                <label>Cover image URL<input v-model="recordDraft.cover_url" type="url" placeholder="https://…"></label>
                <label>Media condition<input v-model="recordDraft.media_condition" maxlength="100" placeholder="e.g. VG+"><span class="field-hint">VG+ means Very Good Plus.</span></label>
                <label>Sleeve condition<input v-model="recordDraft.sleeve_condition" maxlength="100" placeholder="e.g. VG+"><span class="field-hint">VG+ means Very Good Plus.</span></label>
              </div>
            </details>
            <div class="button-row record-actions"><button class="primary" :disabled="recordBusy">{{ recordBusy ? 'Saving…' : editingRecord ? 'Save changes' : 'Add record' }}</button><button v-if="editingRecord" type="button" class="secondary" @click="newRecord">Cancel edit</button></div>
          </form>
          </div>
          <div v-if="recordTab==='identify'" id="record-panel-identify" role="tabpanel" aria-labelledby="record-tab-identify" class="apple-record-search">
            <p v-if="sessionAdded" class="session-count" role="status"><Icon name="check" :size="15"/> {{ sessionAdded }} added this session</p>
            <h2>Find an album</h2>
            <p class="small muted">Search Apple Music for the album title and cover. Or choose a photo of the label, spine, or cover to read its text. Records are saved by album, without a specific pressing.</p>
            <input ref="photoInput" class="visually-hidden" type="file" accept="image/*" @change="identifyRecordPhoto">
            <div class="button-row"><button type="button" class="secondary" :disabled="photoBusy" @click="photoInput?.click()">{{ photoBusy?'Reading photo…':'Search from a photo' }}</button></div>
            <form class="inline-form" @submit.prevent="searchAppleRecords()"><label class="grow">Artist or album<input v-model="appleRecordQuery" required minlength="2" maxlength="200" placeholder="e.g. Lightnin’ Hopkins Last Night Blues"></label><button type="submit" class="secondary" :disabled="appleRecordBusy">{{ appleRecordBusy?'Searching…':'Search Apple Music' }}</button></form>
            <div v-if="photoBusy || appleRecordBusy" class="remote-progress" role="status" aria-live="polite"><span class="progress-spinner" aria-hidden="true"></span><span>{{ photoBusy?'Reading the photo…':'Searching Apple Music…' }}</span><i aria-hidden="true"></i></div>
            <p v-else-if="appleRecordMessage" class="small muted" role="status">{{ appleRecordMessage }}</p>
            <div v-if="appleRecordResults.length" class="apple-record-results">
              <article v-for="candidate in appleRecordResults" :key="candidate.artist+'|'+candidate.title" class="apple-record-candidate">
                <div class="record-thumb"><img v-if="candidate.cover_url" :src="candidate.cover_url" :alt="`${candidate.title} cover`"><Icon v-else name="disc" :size="28"/></div>
                <div class="record-copy"><strong>{{ candidate.title }}</strong><span>{{ candidate.artist }}<template v-if="candidate.year"> · {{ candidate.year }}</template><template v-if="candidate.genre"> · {{ candidate.genre }}</template></span></div>
                <button class="primary" :disabled="recordBusy" @click="chooseAppleRecord(candidate)">{{ recordBusy?'Adding…':'Add record' }}</button>
              </article>
            </div>
          </div>
        </section>
        <div v-if="recordAddedPrompt" class="alert success record-review-prompt" role="status">
          <span>Added “{{ recordAddedPrompt.title }}”. Should I add a review?</span>
          <button class="secondary" @click="addReviewForRecord(recordAddedPrompt)">Add review</button>
          <button class="secondary" @click="recordAddedPrompt=null">Not now</button>
        </div>
        <div v-if="removedRecord" class="alert success record-undo" role="status">
          <span>Removed “{{ removedRecord.title }}”.</span>
          <button class="secondary" :disabled="recordBusy" @click="undoRecordDeletion">Undo</button>
          <button class="icon-button" aria-label="Dismiss undo message" @click="removedRecord=null"><Icon name="close" :size="16"/></button>
        </div>
        <section class="record-list">
          <div class="record-list-heading">
            <h2>Your records <span class="muted">· {{ records.length }}</span></h2>
            <div class="record-list-controls">
              <label class="search-field"><Icon name="search" :size="18"/><input v-model="recordQuery" aria-label="Search records" placeholder="Search records…" @input="queueRecordSearch"></label>
              <select v-model="recordSort" aria-label="Sort records">
                <option value="artist">Artist A–Z</option>
                <option value="title">Title A–Z</option>
                <option value="genre">Genre A–Z</option>
                <option value="year">Year: newest</option>
                <option value="added">Recently added</option>
              </select>
              <details class="library-more">
                <summary>More</summary>
                <div class="library-more-panel">
                  <label>Genre<select v-model="recordGenre" @change="loadRecords"><option value="">All genres</option><option v-for="g in recordGenres" :key="g" :value="g">{{ g }}</option></select></label>
                  <label v-if="recordLayout==='grid'">Cover size<select v-model="recordArtworkSize"><option value="small">Small</option><option value="large">Large</option></select></label>
                  <div class="view-toggle" aria-label="Record layout">
                    <button class="icon-button" :class="{selected:recordLayout==='grid'}" :aria-pressed="recordLayout==='grid'" aria-label="Record grid view" @click="recordLayout='grid'"><Icon name="grid" :size="17"/></button>
                    <button class="icon-button" :class="{selected:recordLayout==='list'}" :aria-pressed="recordLayout==='list'" aria-label="Record list view" @click="recordLayout='list'"><Icon name="list" :size="19"/></button>
                  </div>
                </div>
              </details>
            </div>
          </div>
          <p v-if="recordBusy && !records.length" class="muted">Loading records…</p>
          <div v-else-if="!records.length" class="empty-state"><h2>No records yet.</h2><p>Search Apple Music for an album or add a record manually.</p></div>
          <div v-else-if="recordLayout==='grid'" :class="['music-grid','record-grid',{ 'small-covers':recordArtworkSize==='small' }]">
            <article v-for="record in sortedRecords" :key="record.id" class="record-card">
              <button class="cover-button" :aria-label="`Edit ${record.title}`" @click="editRecord(record)"><Cover :url="record.cover_url" :title="record.title" :artist="record.artist"/><span class="cover-edit"><Icon name="edit" :size="16"/>Edit record</span></button>
              <div class="record-card-copy">
                <strong>{{ record.title }}</strong>
                <span>{{ record.artist }}<template v-if="record.year"> · {{ record.year }}</template><template v-if="record.genre"> · {{ record.genre }}</template></span>
                <small>{{ recordSubtitle(record) }}</small>
                <p v-if="recordConditionLine(record)" class="record-card-details">{{ recordConditionLine(record) }}</p>
                <footer>
                  <span>Added {{ date(record.added_at) }}</span>
                  <div class="record-card-actions">
                    <template v-if="confirmingRecordId===record.id">
                      <span class="confirm-label">Remove?</span>
                      <button class="secondary" @click="confirmingRecordId=null">Cancel</button>
                      <button class="text-danger" @click="deleteRecord(record)">Remove</button>
                    </template>
                    <template v-else>
                      <button class="secondary" @click="editRecord(record)">Edit</button>
                      <button class="secondary" @click="record.review_id?openRecordReview(record):addReviewForRecord(record)">{{ record.review_id?'Open review':'Add review' }}</button>
                      <button class="text-danger" @click="confirmingRecordId=record.id">Delete</button>
                    </template>
                  </div>
                </footer>
              </div>
            </article>
          </div>
          <div v-else class="record-rows">
            <article v-for="record in sortedRecords" :key="record.id" class="record-row">
              <div class="record-thumb"><img v-if="record.cover_url" :src="record.cover_url" :alt="`${record.title} cover`"><Icon v-else name="disc" :size="28"/></div>
              <div class="record-copy"><strong>{{ record.title }}</strong><span>{{ record.artist }}<template v-if="record.year"> · {{ record.year }}</template><template v-if="record.genre"> · {{ record.genre }}</template></span><small>{{ recordSubtitle(record) }}</small><small v-if="recordConditionLine(record)">{{ recordConditionLine(record) }}</small></div>
              <template v-if="confirmingRecordId===record.id">
                <span class="confirm-label">Remove?</span>
                <button class="secondary" @click="confirmingRecordId=null">Cancel</button>
                <button class="text-danger" @click="deleteRecord(record)">Remove</button>
              </template>
              <template v-else>
                <button class="secondary" @click="editRecord(record)">Edit</button>
                <button class="secondary" @click="record.review_id?openRecordReview(record):addReviewForRecord(record)">{{ record.review_id?'Open review':'Add review' }}</button>
                <button class="text-danger" @click="confirmingRecordId=record.id">Delete</button>
              </template>
            </article>
          </div>
        </section>
      </section>
      <section v-else-if="view==='years'" class="page-content">
        <header class="page-heading">
          <h1>Year in Music</h1>
          <button class="secondary" @click="view='library'">Back to library</button>
        </header>
        <p v-if="loadingYears" role="status">Loading albums…</p>
        <div v-else-if="yearsError">
          <p role="alert">{{ yearsError }}</p>
          <button class="secondary" @click="openYears">Retry</button>
        </div>
        <p v-else-if="!albumsByYear.length">Add an album to your library to get started.</p>
        <details v-for="[year, albums] in albumsByYear" v-show="!yearsError" :key="year" class="year-section">
          <summary>{{ year }} <span class="muted">· {{ albums.length }} {{ albums.length === 1 ? 'album' : 'albums' }}</span></summary>
          <div :class="['music-grid', { 'small-covers': artworkSize === 'small' }]">
            <article v-for="entry in albums" :key="entry.id" class="music-card">
              <button class="cover-button" :aria-label="`Open ${entry.title}`" @click="openEditor(entry)">
                <Cover :url="entry.artwork_url" :title="entry.title" :artist="entry.artist"/>
              </button>
              <button class="card-title" @click="openEditor(entry)">{{ entry.title }}</button>
              <p class="artist">{{ entry.artist }} · {{ entry.genre || 'Uncategorized' }}</p>
            </article>
          </div>
        </details>
      </section>
      <section v-else-if="view==='picks'" class="page-content">
        <header class="page-heading">
          <h1>Pick one for me</h1>
          <div class="inline-form">
            <button class="secondary" @click="view='library'">Back to library</button>
            <button class="primary" :disabled="loadingPicks" @click="pickAlbums">Pick again</button>
          </div>
        </header>
        <p v-if="loadingPicks" role="status">Picking albums…</p>
        <p v-else-if="picksError" role="alert">{{ picksError }}</p>
        <p v-else-if="!albumPicks.length">Add an album to your library to get started.</p>
        <div v-else :class="['music-grid', { 'small-covers': artworkSize === 'small' }]">
          <article v-for="entry in albumPicks" :key="entry.id" class="music-card">
            <h2 class="eyebrow">{{ entry.genre_group }}</h2>
            <button class="cover-button" :aria-label="`Open ${entry.title}`" @click="openEditor(entry)">
              <Cover :url="entry.artwork_url" :title="entry.title" :artist="entry.artist"/>
            </button>
            <button class="card-title" @click="openEditor(entry)">{{ entry.title }}</button>
            <p class="artist">{{ entry.artist }}</p>
            <a class="apple-link" :href="appleMusicLink(entry).href" target="_blank" rel="noopener noreferrer">
              {{ appleMusicLink(entry).search ? 'Search Apple Music' : 'Apple Music' }} <Icon name="external" :size="15"/>
            </a>
          </article>
        </div>
      </section>
      <div v-else class="page-content settings-page"><section class="page-heading"><div><span class="eyebrow">ACCOUNT</span><h1>Settings<span class="heading-dot">.</span></h1><p>Manage your journal and account.</p></div></section><div class="settings-tabs"><button :class="{selected:settingsTab==='data'}" :aria-pressed="settingsTab==='data'" @click="settingsTab='data'"><Icon name="download" :size="18"/>Your data</button><button :class="{selected:settingsTab==='ai'}" :aria-pressed="settingsTab==='ai'" @click="showAiCalls"><Icon name="sparkles" :size="18"/>AI activity</button><button v-if="user.role==='admin'" :class="{selected:settingsTab==='accounts'}" :aria-pressed="settingsTab==='accounts'" @click="settingsTab='accounts'"><Icon name="users" :size="18"/>Authorized accounts</button></div>

        <section v-if="settingsTab==='data'" class="settings-panel"><h2>Export your journal</h2><p>Download all your albums, songs, notes, artwork links, and original dates in a portable JSON file.</p><button class="primary" :disabled="busy" @click="exportData"><Icon name="download"/>Export my journal</button><hr><h3>Signed in as {{ user.email }}</h3><p>Your library is private to your account, including from other administrators in the app.</p><button class="secondary" :disabled="busy" @click="logout">Sign out</button></section>
        <section v-if="settingsTab==='ai'" class="settings-panel wide"><div class="settings-panel-heading"><div><h2>OpenRouter activity</h2><p>Recent AI requests for your account, including the model, cost when available, output, and errors.</p></div><button class="secondary" :disabled="aiCallsLoading" @click="loadAiCalls">{{ aiCallsLoading?'Refreshing…':'Refresh' }}</button></div><p v-if="aiCallsError" class="alert error">{{ aiCallsError }}</p><p v-else-if="aiCallsLoading && !aiCalls.length" class="muted">Loading request history…</p><p v-else-if="!aiCalls.length" class="muted">OpenRouter requests will appear here.</p><div v-for="call in aiCalls" :key="call.id" class="ai-call-row"><div class="ai-call-head"><strong>{{ call.model }}</strong><time>{{ new Date(call.requested_at).toLocaleString() }}</time><span>{{ callCost(call.cost) }}</span></div><p v-if="call.requested_model!==call.model" class="small muted">Requested: {{ call.requested_model }}</p><details v-if="call.result"><summary>Result</summary><pre>{{ call.result }}</pre></details><p v-if="call.error" class="ai-call-error">{{ call.error }}</p></div></section>
        <section v-if="settingsTab==='accounts' && user.role==='admin'" class="settings-panel wide"><h2>Authorized accounts</h2><p>Authorize an email address to give someone their own private journal. Use the local account script to create a password or reset one.</p><form class="inline-form" @submit.prevent="addAccount"><label>Email<input v-model="invite.email" type="email" required placeholder="friend@example.com" maxlength="254"></label><label>Role<select v-model="invite.role"><option value="user">User</option><option value="admin">Administrator</option></select></label><button class="primary" :disabled="busy">Authorize account</button></form><div class="account-list"><div v-for="a in accounts" :key="a.id" class="account-row"><div class="avatar">{{ a.email[0].toUpperCase() }}</div><div class="account-identity"><strong>{{ a.email }} <span v-if="a.id===user.id" class="small muted">(you)</span></strong><span>{{ !a.enabled ? 'Disabled' : !a.has_password ? 'Password not set · use the account script' : a.last_login_at ? `Last login ${date(a.last_login_at)}` : 'Has not signed in yet' }}</span></div><select :value="a.role" :aria-label="`Role for ${a.email}`" :disabled="busy" @change="changeRole(a,$event)"><option value="user">User</option><option value="admin">Administrator</option></select><button :class="a.enabled?'text-danger':'secondary'" :disabled="busy" @click="changeAccount(a,{enabled:!a.enabled})">{{ a.enabled?'Disable':'Enable' }}</button></div></div><h3 class="audit-title">Recent account activity</h3><p v-if="!audit.length" class="muted">Account changes will appear here.</p><div v-for="event in audit" :key="event.id" class="audit-row"><span>{{ event.actor_email }} · {{ event.action }} · {{ event.target_email }}</span><time>{{ date(event.created_at) }}</time></div></section>
      </div>
      <footer v-if="deployTag" class="deployment-footer">Version {{ deployTag }}</footer>
    </main>
  </div>

  <dialog ref="dialog" class="entry-dialog" aria-labelledby="dialog-title" @cancel.prevent="closeEditor"><header class="dialog-header"><div><span class="eyebrow">{{ mode==='edit'?'YOUR LISTENING NOTES':'A NEW DISCOVERY' }}</span><h2 id="dialog-title">{{ mode==='edit'?'Journal entry':'Add music' }}</h2></div><button class="icon-button" aria-label="Close editor" @click="closeEditor"><Icon name="close"/></button></header><div class="dialog-content"><div v-if="modalError" class="alert error" role="alert">{{ modalError }}</div>
    <template v-if="mode==='new'"><div class="add-tabs"><button :class="{selected:!manual}" :aria-pressed="!manual" @click="manual=false">Search Apple Music</button><button :class="{selected:manual}" :aria-pressed="manual" @click="addManually">Add manually</button></div><form v-if="!manual" class="catalog-search" @submit.prevent="findMusic()"><div class="inline-form"><label class="grow">Title, artist, or Apple Music link<input v-model="search" placeholder="Artist, title, or Apple Music link…" minlength="2" maxlength="2048" required></label><label>Type<select v-model="draft.kind" @change="results=[];searched=false;searching=false;searchVersion++"><option value="album">Album</option><option value="song">Song</option></select></label><button class="primary" :disabled="searching">{{ searching?'Searching…':'Search' }}</button></div><div v-if="searched && fallbackLink && fallbackLink===search.trim()" class="search-empty">Apple’s catalog couldn’t resolve this link. <button type="button" class="secondary" @click="findMusic(true)">Try web search</button></div><div v-else-if="searched && !results.length" class="search-empty">No matches. Try another search, or add your music manually.</div><div class="search-results"><div v-for="r in results" :key="r.catalog_id" class="search-result"><button class="result-pick" type="button" @click="choose(r)"><Cover :url="r.artwork_url" :title="r.title" :artist="r.artist"/><span><strong>{{ r.title }}</strong><small>{{ r.artist }}</small></span><Icon name="plus"/></button><a v-if="r.music_url" :href="r.music_url" target="_blank" rel="noopener noreferrer" class="catalog-link">Apple Music <Icon name="external" :size="13"/></a></div></div><p class="small muted catalog-attribution">Metadata and artwork from the iTunes catalog.</p></form></template>
    <form v-if="manual || mode==='edit'" id="entry-form" @submit.prevent="save"><div class="edit-summary"><Cover :url="draft.artwork_url" :title="draft.title || 'New entry'" :artist="draft.artist"/><div><span class="eyebrow">{{ draft.kind }}</span><h3>{{ draft.title || 'New entry' }}</h3><p>{{ draft.artist || 'Artist' }}</p><a v-if="draft.title && draft.artist" :href="appleMusicLink(draft).href" target="_blank" rel="noopener noreferrer" class="music-link">{{ appleMusicLink(draft).search ? 'Search Apple Music' : 'Open in Apple Music' }} <Icon name="external" :size="13"/></a><a v-if="draft.music_url && appleMusicLink(draft).search" :href="draft.music_url" target="_blank" rel="noopener noreferrer" class="music-link">Open saved music link <Icon name="external" :size="13"/></a></div></div><div class="form-grid"><label>Type<select v-model="draft.kind"><option value="album">Album</option><option value="song">Song</option></select></label><label>{{ draft.kind==='song'?'Song title':'Album title' }}<input v-model="draft.title" required maxlength="300" autofocus></label><label>Artist<input v-model="draft.artist" required maxlength="300"></label><label v-if="draft.kind==='song'">Album<input v-model="draft.album" maxlength="300"></label><label>Genre<input v-model="draft.genre" list="known-genres" maxlength="100" placeholder="e.g. Jazz"></label></div><datalist id="known-genres"><option v-for="knownGenre in genres" :key="knownGenre" :value="knownGenre"/></datalist><label class="notes-label">Your notes<textarea v-model="draft.notes" rows="7" maxlength="50000" placeholder="Add notes…"></textarea></label><details class="extra-fields"><summary>Artwork & links</summary><label>Cover artwork URL<input v-model="draft.artwork_url" type="url" placeholder="https://…" maxlength="2048"></label><label>Apple Music or other music link<input v-model="draft.music_url" type="url" placeholder="https://music.apple.com/…" maxlength="2048"></label></details><div v-if="draft.created_at" class="entry-dates"><span>Added {{ date(draft.created_at) }}</span><span>Updated {{ date(draft.updated_at) }}</span></div></form>
    <MusicDiscovery v-if="mode === 'edit' && draft.kind === 'album' && draft.id" :key="editorVersion" :entry-id="draft.id" :request="api" />
  </div><footer class="dialog-footer"><button v-if="mode==='edit'" class="text-danger" :disabled="busy" @click="remove"><Icon name="trash" :size="17"/>Delete entry</button><span v-else class="small muted"><Icon name="lock" :size="13"/>Only you can see this.</span><div class="button-row"><button class="secondary" :disabled="busy" @click="closeEditor">Cancel</button><button v-if="manual || mode==='edit'" type="submit" form="entry-form" class="primary" :disabled="busy">{{ busy?'Saving…':mode==='edit'?'Save changes':'Add to journal' }}</button></div></footer></dialog>
</template>
