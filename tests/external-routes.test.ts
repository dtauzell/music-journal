import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { TestRuntime as Runtime } from './runtime'

type TestStatement = {
  bind(...values: unknown[]): TestStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  run(): Promise<unknown>
}
type TestDatabase = {
  prepare(sql: string): TestStatement
  exec(sql: string): Promise<unknown>
}
type VisionRequestBody = {
  model: string
  provider: unknown
  response_format: unknown
  messages: Array<{ role: string; content: Array<{ type: string; text?: string; image_url?: { url: string } }> }>
}
type RecommendationBody = { model: string; messages: Array<{ role: string; content: string }> }

let mf: InstanceType<typeof Runtime>, db: TestDatabase
const origin = 'http://localhost'
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

type OutboundHandler = (request: Request) => Response | Promise<Response>
let outbound: OutboundHandler | undefined
let outboundLog: string[] = []

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const outboundService = async (request: Request) => {
  outboundLog.push(`${request.method} ${request.url}`)
  if (!outbound) return jsonResponse({ error: 'No outbound mock configured' }, 500)
  return outbound(request)
}

function mockOutbound(handler: OutboundHandler) {
  outbound = handler
  outboundLog = []
}

async function call(path: string, method = 'GET', body?: unknown, auth = 'alice-session', headers: Record<string, string> = {}) {
  return mf.dispatchFetch(origin + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Origin: origin, ...(auth ? { Cookie: `mj_session=${auth}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
}

async function createAlbum(title: string, artist: string, owner = 'alice-session') {
  const response = await call('/api/entries', 'POST', { kind: 'album', title, artist }, owner)
  expect(response.status).toBe(201)
  const data = await response.json() as { entry: { id: string } }
  return data.entry
}

beforeAll(async () => {
  mf = new Runtime({
    modules: true,
    scriptPath: '.test/worker.js',
    compatibilityDate: '2025-11-25',
    d1Databases: ['DB'],
    bindings: { APP_ORIGIN: origin, DEV_AUTH: 'true', OPENROUTER_API_KEY: 'test-openrouter-key' },
    outboundService
  })
  db = await mf.getD1Database('DB')
  for (const file of readdirSync('migrations').filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync('migrations/' + file, 'utf8').replaceAll('\n', ' '))
  }
  for (const [id, role] of [['alice', 'user'], ['bob', 'user']] as const) {
    await db.prepare('INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES(?,?,?,?,?)').bind(id, `${id}@example.com`, role, new Date().toISOString(), new Date().toISOString()).run()
    await db.prepare('INSERT INTO sessions VALUES(?,?,?)').bind(digest(`${id}-session`), id, Date.now() + 86400000).run()
  }
})

afterAll(async () => { await mf?.dispose() })
afterEach(() => { outbound = undefined; outboundLog = [] })

describe('Apple catalog search', () => {
  it('searches the Apple catalog and maps album results', async () => {
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.origin).toBe('https://itunes.apple.com')
      expect(url.pathname).toBe('/search')
      expect(url.searchParams.get('term')).toBe('kind of blue')
      expect(url.searchParams.get('entity')).toBe('album')
      expect(url.searchParams.get('media')).toBe('music')
      expect(url.searchParams.get('country')).toBe('US')
      expect(url.searchParams.get('limit')).toBe('20')
      return jsonResponse({ results: [{
        wrapperType: 'collection', collectionId: 1440833098, collectionName: 'Kind of Blue', artistName: 'Miles Davis',
        artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
        collectionViewUrl: 'https://music.apple.com/us/album/kind-of-blue/1440833098',
        releaseDate: '1959-08-17T07:00:00Z', primaryGenreName: 'Jazz'
      }] })
    })
    const response = await call('/api/search?q=' + encodeURIComponent('kind of blue') + '&kind=album')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Kind of Blue', artist: 'Miles Davis', album: 'Kind of Blue',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/600x600bb.jpg',
      music_url: 'https://music.apple.com/us/album/kind-of-blue/1440833098',
      catalog_id: '1440833098', notes: '', genre: 'Jazz', year: 1959
    }] })
    expect(outboundLog).toHaveLength(1)
  })

  it('resolves an Apple Music link to the exact catalog entry', async () => {
    const link = 'https://music.apple.com/us/album/kind-of-blue/1440833098'
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.pathname).toBe('/lookup')
      expect(url.searchParams.get('id')).toBe('1440833098')
      expect(url.searchParams.get('country')).toBe('US')
      return jsonResponse({ results: [{
        wrapperType: 'collection', collectionId: 1440833098, collectionName: 'Kind of Blue', artistName: 'Miles Davis',
        artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
        collectionViewUrl: 'https://music.apple.com/us/album/kind-of-blue/1440833098',
        releaseDate: '1959-08-17T07:00:00Z', primaryGenreName: 'Jazz'
      }] })
    })
    const response = await call('/api/search?q=' + encodeURIComponent(link))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Kind of Blue', artist: 'Miles Davis', album: 'Kind of Blue',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/600x600bb.jpg',
      music_url: link, catalog_id: '1440833098', notes: '', genre: 'Jazz', year: 1959
    }] })
  })

  it('falls back to OpenRouter web search when an Apple lookup is forbidden', async () => {
    const link = 'https://music.apple.com/us/album/web-fallback/777001'
    const openRouterBodies: unknown[] = []
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') {
        expect(url.pathname).toBe('/lookup')
        return jsonResponse({ error: 'forbidden' }, 403)
      }
      if (url.hostname === 'openrouter.ai') {
        expect(request.headers.get('Authorization')).toBe('Bearer test-openrouter-key')
        openRouterBodies.push(await request.json())
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.0015 },
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                title: 'Web Album', artist: 'Web Artist', album: 'Web Album',
                artwork_url: 'https://is1-ssl.mzstatic.com/image/web-cover.jpg'
              }),
              annotations: [{
                type: 'url_citation',
                url_citation: {
                  url: link,
                  title: 'Web Album - Album by Web Artist - Apple Music',
                  content: 'Web Album by Web Artist'
                }
              }]
            }
          }]
        })
      }
      return jsonResponse({ error: 'unexpected host ' + url.hostname }, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent(link))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Web Album', artist: 'Web Artist', album: '',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/web-cover.jpg',
      music_url: link, catalog_id: '777001', notes: '', genre: ''
    }] })
    expect(outboundLog.map(line => new URL(line.split(' ')[1]).hostname)).toEqual(['itunes.apple.com', 'openrouter.ai'])
    expect(openRouterBodies).toHaveLength(1)
    const logged = await db.prepare('SELECT model, cost, result, error FROM openrouter_calls WHERE user_id=? AND result LIKE ?').bind('alice', '%Web Album%').first<{ model: string; cost: number; result: string; error: string }>()
    expect(logged).toMatchObject({ model: '~deepseek/deepseek-flash-latest', cost: 0.0015, error: '' })
  })

  it('reports OpenRouter web lookup failures', async () => {
    const link = 'https://music.apple.com/us/album/web-failure/777002'
    mockOutbound(request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'forbidden' }, 403)
      if (url.hostname === 'openrouter.ai') return jsonResponse({ error: 'server error' }, 500)
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent(link))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'OpenRouter web search returned HTTP 500. Choose Add manually to keep the link.' })
  })

  it('rejects invalid search input without calling upstream services', async () => {
    mockOutbound(() => { throw new Error('unexpected outbound request') })
    const linkLike = await call('/api/search?q=' + encodeURIComponent('https://example.com/album/1'))
    expect(linkLike.status).toBe(400)
    expect(await linkLike.json()).toEqual({ error: 'Paste an Apple Music album or song link.' })
    const tooShort = await call('/api/search?q=a')
    expect(tooShort.status).toBe(400)
    expect(await tooShort.json()).toEqual({ error: 'Enter 2–200 characters to search' })
    expect(outboundLog).toHaveLength(0)
  })

  it('maps Apple catalog rate limiting to a 502 when web search also fails', async () => {
    mockOutbound(() => jsonResponse({ error: 'rate limited' }, 429))
    const response = await call('/api/search?q=' + encodeURIComponent('rate limited search'))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'Apple’s catalog returned HTTP 429. Apple is rate limiting lookups. Try again later.' })
    expect(outboundLog.map(line => new URL(line.split(' ')[1]).hostname)).toEqual(['itunes.apple.com', 'openrouter.ai'])
  })

  it('falls back to OpenRouter web search for text queries when Apple is rate limited', async () => {
    const link = 'https://music.apple.com/us/album/jaco-original-soundtrack/1234567890'
    const openRouterBodies: Array<{ messages: Array<{ role: string; content: string }> }> = []
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        expect(request.headers.get('Authorization')).toBe('Bearer test-openrouter-key')
        openRouterBodies.push(await request.json() as { messages: Array<{ role: string; content: string }> })
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.0045 },
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ results: [{
                title: 'Jaco Original Soundtrack', artist: 'Jaco Pastorius', album: 'Jaco Original Soundtrack',
                kind: 'album', year: 1976, source_url: link,
                artwork_url: 'https://is1-ssl.mzstatic.com/image/jaco.jpg', artwork_source_url: null
              }] }),
              annotations: [{
                type: 'url_citation',
                url_citation: {
                  url: link,
                  title: 'Jaco Original Soundtrack - Album by Jaco Pastorius - Apple Music',
                  content: 'Jaco Original Soundtrack by Jaco Pastorius'
                }
              }]
            }
          }]
        })
      }
      return jsonResponse({ error: 'unexpected host ' + url.hostname }, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('JACO Original Soundtrack') + '&kind=album')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Jaco Original Soundtrack', artist: 'Jaco Pastorius', album: 'Jaco Original Soundtrack',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/jaco.jpg',
      music_url: link, catalog_id: '1234567890', notes: '', genre: '', year: 1976
    }] })
    expect(outboundLog.map(line => new URL(line.split(' ')[1]).hostname)).toEqual(['itunes.apple.com', 'openrouter.ai'])
    expect(openRouterBodies).toHaveLength(1)
    expect(JSON.parse(openRouterBodies[0].messages[1].content)).toEqual({ query: 'JACO Original Soundtrack', kind: 'album' })
    const logged = await db.prepare('SELECT model, cost, result, error FROM openrouter_calls WHERE user_id=? AND result LIKE ?').bind('alice', '%Jaco Original Soundtrack%').first<{ model: string; cost: number; result: string; error: string }>()
    expect(logged).toMatchObject({ model: '~deepseek/deepseek-flash-latest', cost: 0.0045, error: '' })
  })

  it('maps verified web search song citations with album details', async () => {
    const link = 'https://music.apple.com/us/album/kind-of-blue/1440833098?i=1440833105'
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.003 },
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ results: [{
                title: 'So What', artist: 'Miles Davis', album: 'Kind of Blue', kind: 'song', source_url: link,
                artwork_url: 'https://is1-ssl.mzstatic.com/image/kind-of-blue.jpg'
              }] }),
              annotations: [{
                type: 'url_citation',
                url_citation: {
                  url: link,
                  title: 'So What - Song by Miles Davis - Apple Music',
                  content: 'So What by Miles Davis from the album Kind of Blue'
                }
              }]
            }
          }]
        })
      }
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('So What Miles Davis') + '&kind=song')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'song', title: 'So What', artist: 'Miles Davis', album: 'Kind of Blue',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/kind-of-blue.jpg',
      music_url: link, catalog_id: '1440833105', notes: '', genre: ''
    }] })
  })

  it('fetches square cover artwork from the Apple Music page when the model omits it', async () => {
    const link = 'https://music.apple.com/us/album/artwork-fetch/777123456?i=777123457'
    const albumPage = 'https://music.apple.com/us/album/artwork-fetch/777123456'
    const html = '<html><head><meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/ab/cd/cover.jpg/1200x630wp-60.jpg"></head></html>'
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.0033 },
          choices: [{ finish_reason: 'stop', message: {
            content: JSON.stringify({ results: [{
              title: 'Artwork Fetch', artist: 'Cover Artist', album: '', kind: 'song', source_url: link,
              artwork_url: '', artwork_source_url: ''
            }] }),
            annotations: [{ type: 'url_citation', url_citation: {
              url: link,
              title: 'Artwork Fetch - Song by Cover Artist - Apple Music',
              content: 'Artwork Fetch by Cover Artist'
            } }]
          } }]
        })
      }
      if (url.hostname === 'music.apple.com') {
        expect(url.href).toBe(albumPage)
        expect(request.headers.get('User-Agent')).toBe('Mozilla/5.0 (compatible; MusicJournal/1.0)')
        return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } })
      }
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('Artwork Fetch') + '&kind=song')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'song', title: 'Artwork Fetch', artist: 'Cover Artist', album: '',
      artwork_url: 'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/ab/cd/cover.jpg/600x600bb.jpg',
      music_url: link, catalog_id: '777123457', notes: '', genre: ''
    }] })
    expect(outboundLog.map(line => new URL(line.split(' ')[1]).hostname)).toEqual(['itunes.apple.com', 'openrouter.ai', 'music.apple.com'])
  })

  it('ignores the generic Apple Music placeholder image', async () => {
    const link = 'https://music.apple.com/us/album/placeholder-cover/777123458'
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.001 },
          choices: [{ finish_reason: 'stop', message: {
            content: 'not json',
            annotations: [{ type: 'url_citation', url_citation: {
              url: link,
              title: 'Placeholder Cover - Album by Placeholder Artist - Apple Music',
              content: 'Placeholder Cover by Placeholder Artist'
            } }]
          } }]
        })
      }
      if (url.hostname === 'music.apple.com') {
        return new Response('<meta property="og:image" content="https://music.apple.com/assets/meta/apple-music.png">', { status: 200, headers: { 'Content-Type': 'text/html' } })
      }
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('Placeholder Cover'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Placeholder Cover', artist: 'Placeholder Artist', album: 'Placeholder Cover',
      artwork_url: '', music_url: link, catalog_id: '777123458', notes: '', genre: ''
    }] })
  })

  it('uses verified Apple citation titles when the web model omits JSON', async () => {
    const link = 'https://music.apple.com/us/album/citation-only/555000111'
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.002 },
          choices: [{ finish_reason: 'stop', message: {
            content: 'not json',
            annotations: [{ type: 'url_citation', url_citation: {
              url: link,
              title: 'Citation Only Album - Album by Citation Artist - Apple Music',
              content: 'Citation Only Album by Citation Artist'
            } }]
          } }]
        })
      }
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('Citation Only Album'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ results: [{
      kind: 'album', title: 'Citation Only Album', artist: 'Citation Artist', album: 'Citation Only Album',
      artwork_url: '', music_url: link, catalog_id: '555000111', notes: '', genre: ''
    }] })
  })

  it('rejects uncited Apple results from web search fallback', async () => {
    const link = 'https://music.apple.com/us/album/hallucinated/555000222'
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'rate limited' }, 429)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.001 },
          choices: [{ finish_reason: 'stop', message: {
            content: JSON.stringify({ results: [{
              title: 'Hallucinated Album', artist: 'Nobody', album: 'Hallucinated Album', kind: 'album', source_url: link,
              artwork_url: 'https://is1-ssl.mzstatic.com/image/fake.jpg'
            }] })
          } }]
        })
      }
      return jsonResponse({}, 500)
    })
    const response = await call('/api/search?q=' + encodeURIComponent('Hallucinated Album'))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'Apple’s catalog returned HTTP 429. Apple is rate limiting lookups. Try again later.' })
    expect(outboundLog).toHaveLength(2)
  })
})

describe('record photo identification', () => {
  const image = 'data:image/jpeg;base64,AAAA'

  function visionResponse(content: string, model = 'openai/gpt-6-luna') {
    return jsonResponse({
      model,
      usage: { cost: 0.0042 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }]
    })
  }

  it('returns artist and title from a fenced JSON response and logs the call', async () => {
    const requests: { body: VisionRequestBody; headers: Headers }[] = []
    mockOutbound(async request => {
      const url = new URL(request.url)
      expect(url.origin).toBe('https://openrouter.ai')
      expect(url.pathname).toBe('/api/v1/chat/completions')
      requests.push({ body: await request.json() as VisionRequestBody, headers: request.headers })
      return visionResponse('```json\n{"artist":"Miles Davis","title":"Kind of Blue"}\n```')
    })
    const response = await call('/api/records/identify', 'POST', { image, mime_type: 'image/jpeg' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ identified: { artist: 'Miles Davis', title: 'Kind of Blue' }, results: [] })
    expect(requests).toHaveLength(1)
    const body = requests[0].body
    expect(body.model).toBe('openai/gpt-6-luna')
    expect(body.provider).toEqual({ zdr: true })
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages[0].content[0].text).toContain('Read this photo of a vinyl record')
    expect(body.messages[0].content[1].image_url.url).toBe(image)
    expect(requests[0].headers.get('Authorization')).toBe('Bearer test-openrouter-key')
    expect(requests[0].headers.get('X-Title')).toBe('Music Journal')
    const logged = await db.prepare('SELECT model, requested_model, cost, result, error FROM openrouter_calls WHERE user_id=? AND result LIKE ?').bind('alice', '%Miles Davis%').first<{ model: string; requested_model: string; cost: number; result: string; error: string }>()
    expect(logged).toMatchObject({ model: 'openai/gpt-6-luna', requested_model: 'openai/gpt-6-luna', cost: 0.0042, error: '' })
  })

  it('falls back to the second vision model after an unusable response', async () => {
    const models: string[] = []
    mockOutbound(async request => {
      const body = await request.json() as { model: string }
      models.push(body.model)
      return body.model === 'openai/gpt-6-luna'
        ? visionResponse('the model refused to answer', 'openai/gpt-6-luna')
        : visionResponse('{"artist":"Nina Simone","title":"Pastel Blues"}', body.model)
    })
    const response = await call('/api/records/identify', 'POST', { image, mime_type: 'image/jpeg' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ identified: { artist: 'Nina Simone', title: 'Pastel Blues' }, results: [] })
    expect(models).toEqual(['openai/gpt-6-luna', 'z-ai/glm-5.3-flash:tee'])
  })

  it('stops after an authentication failure and reports the upstream failure', async () => {
    const models: string[] = []
    mockOutbound(async request => {
      const body = await request.json() as { model: string }
      models.push(body.model)
      return jsonResponse({ error: 'invalid key' }, 401)
    })
    const response = await call('/api/records/identify', 'POST', { image, mime_type: 'image/jpeg' })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'OpenRouter rejected the API key. Check OPENROUTER_API_KEY and restart the dev server.' })
    expect(models).toEqual(['openai/gpt-6-luna'])
    const logged = await db.prepare('SELECT requested_model, error FROM openrouter_calls WHERE user_id=? AND error LIKE ?').bind('alice', 'HTTP 401:%').first<{ requested_model: string; error: string }>()
    expect(logged?.requested_model).toBe('openai/gpt-6-luna')
    expect(logged?.error).toContain('HTTP 401:')
  })

  it('reports rate limiting when both vision models return 429', async () => {
    mockOutbound(() => jsonResponse({ error: 'slow down' }, 429))
    const response = await call('/api/records/identify', 'POST', { image, mime_type: 'image/jpeg' })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'Both OpenRouter vision models are rate limited. Wait a moment and try again.' })
    expect(outboundLog).toHaveLength(2)
  })

  it('rejects image data whose prefix does not match the declared type', async () => {
    mockOutbound(() => { throw new Error('unexpected outbound request') })
    const response = await call('/api/records/identify', 'POST', { image: 'data:image/png;base64,AAAA', mime_type: 'image/jpeg' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'The photo data did not match its image type.' })
    expect(outboundLog).toHaveLength(0)
  })
})

describe('AI recommendations', () => {
  it('returns up to three verified catalog albums, excluding saved and seed albums', async () => {
    const seed = await createAlbum('Seed Album For Recommendations', 'Seed Artist')
    await createAlbum('Saved Pick', 'Saved Artist')
    const picks = [
      { title: 'Saved Pick', artist: 'Saved Artist', reason: 'Already saved' },
      { title: 'Fresh Pick A', artist: 'Artist A', reason: 'Reason A' },
      { title: 'Fresh Pick B', artist: 'Artist B', reason: 'Reason B' },
      { title: 'Fresh Pick C', artist: 'Artist C', reason: 'Reason C' },
      { title: 'Fresh Pick D', artist: 'Artist D', reason: 'Reason D' }
    ]
    const catalog = [
      { title: 'Saved Pick', artist: 'Saved Artist', id: 9201 },
      { title: 'Fresh Pick A', artist: 'Artist A', id: 9202 },
      { title: 'Fresh Pick B', artist: 'Artist B', id: 9203 },
      { title: 'Fresh Pick C', artist: 'Artist C', id: 9204 },
      { title: 'Fresh Pick D', artist: 'Artist D', id: 9205 }
    ].map(item => ({
      wrapperType: 'collection', collectionId: item.id, collectionName: item.title, artistName: item.artist,
      collectionViewUrl: `https://music.apple.com/us/album/${item.id}`,
      artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg', primaryGenreName: 'Jazz'
    }))
    const modelBodies: RecommendationBody[] = []
    mockOutbound(async request => {
      const url = new URL(request.url)
      if (url.hostname === 'openrouter.ai') {
        modelBodies.push(await request.json() as RecommendationBody)
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.002 },
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ picks }) } }]
        })
      }
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ results: catalog })
      return jsonResponse({ error: 'unexpected host ' + url.hostname }, 500)
    })
    const response = await call(`/api/entries/${seed.id}/recommendations`, 'POST')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ albums: [
      { id: '9202', title: 'Fresh Pick A', artist: 'Artist A', reason: 'Reason A' },
      { id: '9203', title: 'Fresh Pick B', artist: 'Artist B', reason: 'Reason B' },
      { id: '9204', title: 'Fresh Pick C', artist: 'Artist C', reason: 'Reason C' }
    ] })
    expect(modelBodies).toHaveLength(1)
    expect(modelBodies[0].model).toBe('~deepseek/deepseek-flash-latest')
    expect(JSON.parse(modelBodies[0].messages[1].content)).toEqual({ title: 'Seed Album For Recommendations', artist: 'Seed Artist' })
    const searches = outboundLog.filter(line => line.includes('itunes.apple.com')).map(line => new URL(line.split(' ')[1]).searchParams.get('term'))
    expect(searches).toContain('Artist A Fresh Pick A')
    expect(outboundLog).toHaveLength(6)
  })

  it('maps OpenRouter recommendation failures to a 502', async () => {
    const seed = await createAlbum('Recommendation Failure Seed', 'Failure Artist')
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.hostname).toBe('openrouter.ai')
      return jsonResponse({ error: 'rate limited' }, 429)
    })
    const response = await call(`/api/entries/${seed.id}/recommendations`, 'POST')
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'OpenRouter returned HTTP 429. The provider is rate limiting requests. Try again shortly.' })
    const logged = await db.prepare('SELECT error FROM openrouter_calls WHERE user_id=? AND error LIKE ?').bind('alice', 'HTTP 429: %rate limited%').first<{ error: string }>()
    expect(logged?.error).toContain('HTTP 429:')
  })

  it('returns 404 for missing albums and albums owned by another account', async () => {
    const seed = await createAlbum('Private Recommendation Seed', 'Private Artist')
    mockOutbound(() => { throw new Error('unexpected outbound request') })
    const missing = await call('/api/entries/not-a-real-entry/recommendations', 'POST')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'Album not found.' })
    const other = await call(`/api/entries/${seed.id}/recommendations`, 'POST', undefined, 'bob-session')
    expect(other.status).toBe(404)
    expect(outboundLog).toHaveLength(0)
  })

  it('reports catalog verification failures when Apple cannot verify picks', async () => {
    const seed = await createAlbum('Verification Failure Seed', 'Verification Artist')
    mockOutbound(request => {
      const url = new URL(request.url)
      if (url.hostname === 'openrouter.ai') {
        return jsonResponse({
          model: '~deepseek/deepseek-flash-latest',
          usage: { cost: 0.001 },
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ picks: [
            { title: 'Missing From Catalog', artist: 'Nobody', reason: 'Unverifiable' }
          ] }) } }]
        })
      }
      if (url.hostname === 'itunes.apple.com') return jsonResponse({ error: 'down' }, 400)
      return jsonResponse({}, 500)
    })
    const response = await call(`/api/entries/${seed.id}/recommendations`, 'POST')
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'Apple catalog verification could not complete. Try again.' })
  })
})

const RELEASE_ID = '11111111-1111-4111-8111-111111111111'
const RELEASE_ARTIST_ID = '22222222-2222-4222-8222-222222222222'
const PIANIST_ID = '33333333-3333-4333-8333-333333333333'
const SINGER_ID = '44444444-4444-4444-8444-444444444444'

describe('MusicBrainz album metadata', () => {
  it('returns album musicians with their roles', async () => {
    const album = await createAlbum('Musician Test Album', 'Test Artist')
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.hostname).toBe('musicbrainz.org')
      expect(request.headers.get('User-Agent')).toBe('MusicJournal/1.0 (https://github.com/dtauzell/music-journal)')
      if (url.pathname === '/ws/2/release') {
        return jsonResponse({ releases: [{
          id: RELEASE_ID, title: 'Musician Test Album',
          'artist-credit': [{ artist: { id: RELEASE_ARTIST_ID, name: 'Test Artist' } }]
        }] })
      }
      if (url.pathname === '/ws/2/release/' + RELEASE_ID) {
        expect(url.searchParams.get('inc')).toBe('artist-credits+recordings+artist-rels+recording-level-rels')
        return jsonResponse({
          id: RELEASE_ID, title: 'Musician Test Album',
          'artist-credit': [{ artist: { id: RELEASE_ARTIST_ID, name: 'Test Artist' } }],
          relations: [{ type: 'instrument', artist: { id: PIANIST_ID, name: 'Pianist' }, attributes: ['piano'] }],
          media: [{ tracks: [{ recording: { relations: [{ type: 'vocal', artist: { id: SINGER_ID, name: 'Singer' } }] } }] }]
        })
      }
      return jsonResponse({ error: 'unexpected path ' + url.pathname }, 400)
    })
    const response = await call(`/api/entries/${album.id}/musicians`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      matched: true,
      musicians: [
        { id: RELEASE_ARTIST_ID, name: 'Test Artist', roles: ['Album artist'] },
        { id: PIANIST_ID, name: 'Pianist', roles: ['piano'] },
        { id: SINGER_ID, name: 'Singer', roles: ['vocal'] }
      ]
    })
    expect(outboundLog).toHaveLength(2)
  })

  it('returns no match when MusicBrainz has no exact release', async () => {
    const album = await createAlbum('Unmatched Musician Album', 'Unknown Artist')
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.pathname).toBe('/ws/2/release')
      return jsonResponse({ releases: [] })
    })
    const response = await call(`/api/entries/${album.id}/musicians`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ matched: false, musicians: [] })
    expect(outboundLog).toHaveLength(1)
  })

  it('returns 404 for albums not owned by the user', async () => {
    const album = await createAlbum('Owned Musician Album', 'Owned Artist')
    mockOutbound(() => { throw new Error('unexpected outbound request') })
    const otherUser = await call(`/api/entries/${album.id}/musicians`, 'GET', undefined, 'bob-session')
    expect(otherUser.status).toBe(404)
    expect(await otherUser.json()).toEqual({ error: 'Album not found.' })
    expect(outboundLog).toHaveLength(0)
  })

  it('maps MusicBrainz failures to a 502', async () => {
    const album = await createAlbum('Failing Musician Album', 'Failing Artist')
    mockOutbound(() => jsonResponse({ error: 'bad request' }, 400))
    const response = await call(`/api/entries/${album.id}/musicians`)
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'MusicBrainz is unavailable. Try again in a moment.' })
  })

  it('lists unsaved artist albums with year, capped at twelve', async () => {
    const artistId = '55555555-5555-4555-8555-555555555555'
    await createAlbum('Saved MB Album', 'MB Artist')
    await createAlbum('Other Account MB Album', 'MB Artist', 'bob-session')
    const newAlbums = Array.from({ length: 14 }, (_, index) => ({
      id: `66666666-6666-4666-8666-${String(index + 1).padStart(12, '0')}`,
      title: `New MB Album ${index + 1}`,
      'artist-credit': [{ artist: { id: '77777777-7777-4777-8777-777777777777', name: 'MB Artist' } }],
      'first-release-date': `${2001 + index}-05-06`
    }))
    const releaseGroups = [
      { id: '88888888-8888-4888-8888-888888888888', title: 'Other Account MB Album', 'artist-credit': [{ artist: { id: '77777777-7777-4777-8777-777777777777', name: 'MB Artist' } }], 'first-release-date': '1999-01-02' },
      { id: '99999999-9999-4999-8999-999999999999', title: 'Saved MB Album', 'artist-credit': [{ artist: { id: '77777777-7777-4777-8777-777777777777', name: 'MB Artist' } }], 'first-release-date': '2000-01-02' },
      ...newAlbums,
      { id: 'not-a-uuid', title: 'Invalid Release Group', 'artist-credit': [{ artist: { id: '77777777-7777-4777-8777-777777777777', name: 'MB Artist' } }] }
    ]
    mockOutbound(request => {
      const url = new URL(request.url)
      expect(url.pathname).toBe('/ws/2/release-group')
      expect(url.searchParams.get('artist')).toBe(artistId)
      expect(url.searchParams.get('type')).toBe('album')
      expect(url.searchParams.get('inc')).toBe('artist-credits')
      expect(url.searchParams.get('limit')).toBe('50')
      return jsonResponse({ 'release-groups': releaseGroups })
    })
    const response = await call(`/api/musicbrainz/artists/${artistId}/albums`)
    expect(response.status).toBe(200)
    const data = await response.json() as { albums: Array<{ id: string; title: string; artist: string; year: string }> }
    expect(data.albums).toHaveLength(12)
    expect(data.albums[0]).toEqual({ id: '88888888-8888-4888-8888-888888888888', title: 'Other Account MB Album', artist: 'MB Artist', year: '1999' })
    expect(data.albums[1]).toEqual({ id: newAlbums[0].id, title: 'New MB Album 1', artist: 'MB Artist', year: '2001' })
    const titles = data.albums.map(album => album.title)
    expect(titles).not.toContain('Saved MB Album')
    expect(titles).not.toContain('Invalid Release Group')
    expect(titles).not.toContain('New MB Album 12')
  })

  it('returns no albums for an invalid artist id without calling MusicBrainz', async () => {
    mockOutbound(() => { throw new Error('unexpected outbound request') })
    const response = await call('/api/musicbrainz/artists/not-a-uuid/albums')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ albums: [] })
    expect(outboundLog).toHaveLength(0)
  })

  it('maps MusicBrainz artist lookup failures to a 502', async () => {
    const artistId = '12121212-1212-4212-8212-121212121212'
    mockOutbound(() => jsonResponse({ error: 'bad request' }, 400))
    const response = await call(`/api/musicbrainz/artists/${artistId}/albums`)
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'MusicBrainz is unavailable. Try again in a moment.' })
  })
})
