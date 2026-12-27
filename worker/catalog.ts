import { appleEntry, appleLookupUrl, appleSearchUrl, exactAppleEntry, type AppleReference, type AppleResult } from '../shared/apple-catalog'
import type { EntryInput } from './entries'

export class AppleCatalogError extends Error {
  constructor(message: string, readonly upstreamStatus?: number) {
    super(message)
  }
}

export async function fetchAppleCatalog(url: URL): Promise<AppleResult[]> {
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    })
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new AppleCatalogError('Apple’s catalog took too long to respond. Try again.')
    }
    throw new AppleCatalogError('The journal server could not connect to Apple’s catalog. Try again.')
  }
  if (!response.ok) {
    const hint = response.status === 429 ? 'Apple is rate limiting lookups. Try again later.' : 'Try again or add the entry manually.'
    throw new AppleCatalogError(`Apple’s catalog returned HTTP ${response.status}. ${hint}`, response.status)
  }
  const body = await response.json().catch(() => null) as { results?: AppleResult[] } | null
  if (!Array.isArray(body?.results)) {
    throw new AppleCatalogError('Apple’s catalog returned an unexpected response. Try again or add the entry manually.')
  }
  return body.results
}

export async function searchMusic(q: string, kind: string): Promise<EntryInput[]> {
  return (await fetchAppleCatalog(appleSearchUrl(q, kind))).map(result => appleEntry(result, kind))
}

export async function lookupAppleMusic(reference: AppleReference) {
  return exactAppleEntry(reference, await fetchAppleCatalog(appleLookupUrl(reference)))
}
