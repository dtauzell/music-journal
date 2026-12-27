import { logOpenRouterCall } from './openrouter-log'
import type { Database } from './database'

export type OpenRouterRequestOptions = {
  key: string
  db: Database
  userId: string
  model: string
  request: Record<string, unknown>
  timeoutMs: number
  appOrigin?: string
}

export type OpenRouterResult<T> = {
  body: T
  requestedAt: string
}

export class OpenRouterRequestError extends Error {
  constructor(
    message: string,
    readonly kind: 'network' | 'http' | 'invalid-json',
    readonly status?: number,
    name = 'OpenRouterRequestError'
  ) {
    super(message)
    this.name = name
  }
}

export async function requestOpenRouter<T>({
  key,
  db,
  userId,
  model,
  request,
  timeoutMs,
  appOrigin
}: OpenRouterRequestOptions): Promise<OpenRouterResult<T>> {
  const requestedAt = new Date().toISOString()
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json'
  }
  if (appOrigin) {
    headers['HTTP-Referer'] = appOrigin
    headers['X-Title'] = 'Music Journal'
  }

  let response: Response
  try {
    response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model, ...request })
    })
  } catch (error) {
    await logOpenRouterCall({
      db,
      userId,
      requestedAt,
      requestedModel: model,
      error: error instanceof Error ? error.message : 'Request failed'
    })
    throw new OpenRouterRequestError(
      error instanceof Error ? error.message : 'Request failed',
      'network',
      undefined,
      error instanceof Error ? error.name : 'OpenRouterRequestError'
    )
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1600)
    await logOpenRouterCall({
      db,
      userId,
      requestedAt,
      requestedModel: model,
      error: `HTTP ${response.status}: ${detail}`
    })
    throw new OpenRouterRequestError(
      `HTTP ${response.status}: ${detail}`,
      'http',
      response.status
    )
  }

  try {
    return { body: await response.json() as T, requestedAt }
  } catch (error) {
    await logOpenRouterCall({
      db,
      userId,
      requestedAt,
      requestedModel: model,
      error: `Invalid JSON response: ${error instanceof Error ? error.message : 'parse failed'}`
    })
    throw new OpenRouterRequestError(
      'OpenRouter returned invalid JSON.',
      'invalid-json'
    )
  }
}
