export async function fetchApplePageArtwork(musicUrl: string): Promise<string> {
  try {
    const url = new URL(musicUrl)
    if (url.protocol !== 'https:' || url.hostname !== 'music.apple.com') return ''
    url.search = ''
    url.hash = ''
    const response = await fetch(url, {
      headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (compatible; MusicJournal/1.0)' },
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok || !response.body) return ''
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let html = ''
    let received = 0
    while (received < 120_000) {
      const { value, done } = await reader.read()
      if (done) break
      received += value.byteLength
      html += decoder.decode(value, { stream: true })
    }
    await reader.cancel().catch(() => {})
    const tag = html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i)?.[0]
      ?? html.match(/<meta[^>]+content=["'][^"']+["'][^>]+property=["']og:image["'][^>]*>/i)?.[0]
    const content = tag?.match(/\bcontent=["']([^"']+)["']/i)?.[1]
    if (!content) return ''
    const image = new URL(content.replaceAll('&amp;', '&'))
    if (image.protocol !== 'https:' || image.port || image.username || image.password) return ''
    if (!(image.hostname === 'mzstatic.com' || image.hostname.endsWith('.mzstatic.com'))) return ''
    const parts = image.pathname.split('/')
    const last = parts[parts.length - 1]
    const extension = last.match(/\.(jpe?g|png|webp)$/i)?.[1]
    if (extension && /^\d+x\d+[a-z0-9-]*\.(?:jpe?g|png|webp)$/i.test(last)) {
      parts[parts.length - 1] = `600x600bb.${extension}`
      image.pathname = parts.join('/')
    }
    return image.href
  } catch {
    return ''
  }
}
