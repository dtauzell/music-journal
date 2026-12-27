import { z } from 'zod'
import { logOpenRouterCall, openRouterCost, openRouterModel } from './openrouter-log'
import type { Env } from './types'
import { fail, now } from './util'

const VISION_PROMPT = 'Read this photo of a vinyl record and return only a JSON object with string or null fields artist and title. Copy visible text exactly. Do not guess unreadable fields.'

const identifiedSchema = z.object({ artist: z.string().nullable(), title: z.string().nullable() })
type Identified = z.infer<typeof identifiedSchema>

export const identifyRequestSchema = z.object({
  image: z.string().max(2_800_000),
  mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp'])
})

type CompletionChoice = {
  finish_reason?: string | null
  message?: {
    role?: string
    content?: string | Array<{ text?: string }> | null
    refusal?: string | null
    reasoning?: string | null
    reasoning_details?: unknown
    tool_calls?: unknown[]
  }
}
type CompletionBody = { choices?: CompletionChoice[] }

type ModelAttempt =
  | { outcome: 'identified'; identified: Identified }
  | { outcome: 'http-error'; status: number }
  | { outcome: 'unusable' }

function completionText(message: CompletionChoice['message']): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part.text || '').join(' ')
  return ''
}

function parseJsonObject(text: string): unknown {
  const jsonText = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    return JSON.parse(jsonText)
  } catch {
    const start = jsonText.indexOf('{'), end = jsonText.lastIndexOf('}')
    if (start < 0 || end <= start) throw new SyntaxError('OpenRouter did not return a JSON object.')
    return JSON.parse(jsonText.slice(start, end + 1))
  }
}

function logEmptyCompletion(model: string, choice: CompletionChoice | undefined) {
  console.info('OpenRouter record photo completion details', {
    model,
    finish_reason: choice?.finish_reason,
    message: {
      role: choice?.message?.role,
      content: choice?.message?.content,
      refusal: choice?.message?.refusal,
      tool_calls: choice?.message?.tool_calls,
      reasoningPresent: Boolean(choice?.message?.reasoning || choice?.message?.reasoning_details)
    }
  })
}

async function attemptIdentification(env: Env, userId: string, key: string, activeModel: string, image: string): Promise<ModelAttempt> {
  const requestedAt = now()
  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': env.APP_ORIGIN,
        'X-Title': 'Music Journal'
      },
      body: JSON.stringify({
        model: activeModel,
        provider: { zdr: true },
        usage: { include: true },
        temperature: 0,
        max_tokens: 512,
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: VISION_PROMPT },
            { type: 'image_url', image_url: { url: image } }
          ]
        }]
      }),
      signal: AbortSignal.timeout(25_000)
    })
    if (!response.ok) {
      const responseError = (await response.text()).slice(0, 1600)
      await logOpenRouterCall({ db: env.DB, userId, requestedAt, requestedModel: activeModel, error: `HTTP ${response.status}: ${responseError}` })
      return { outcome: 'http-error', status: response.status }
    }
    const body = await response.json() as CompletionBody
    const choice = body.choices?.[0]
    const message = choice?.message
    const text = completionText(message)
    console.info('OpenRouter record photo result', { model: activeModel, result: text })
    if (!text.trim()) logEmptyCompletion(activeModel, choice)
    const parsed = parseJsonObject(text)
    try {
      const identified = identifiedSchema.parse(parsed)
      await logOpenRouterCall({ db: env.DB, userId, requestedAt, requestedModel: activeModel, model: openRouterModel(body, activeModel), cost: openRouterCost(body), result: text })
      return { outcome: 'identified', identified }
    } catch (error) {
      await logOpenRouterCall({ db: env.DB, userId, requestedAt, requestedModel: activeModel, model: openRouterModel(body, activeModel), cost: openRouterCost(body), result: text, error: error instanceof Error ? error.message : 'Invalid structured response' })
      throw error
    }
  } catch (error) {
    if (!(error instanceof z.ZodError) && !(error instanceof SyntaxError)) {
      await logOpenRouterCall({ db: env.DB, userId, requestedAt, requestedModel: activeModel, error: error instanceof Error ? error.message : 'Request failed' })
    }
    console.warn('OpenRouter record photo model did not return usable metadata', { model: activeModel, reason: error instanceof Error ? error.name : 'unknown' })
    return { outcome: 'unusable' }
  }
}

function photoFailure(finalStatus: number | undefined, fallbackModel: string): never {
  if (finalStatus === 401 || finalStatus === 403) return fail(502, 'OpenRouter rejected the API key. Check OPENROUTER_API_KEY and restart the dev server.')
  if (finalStatus === 402) return fail(502, 'OpenRouter needs available credits for photo identification.')
  if (finalStatus === 429) return fail(502, 'Both OpenRouter vision models are rate limited. Wait a moment and try again.')
  if (finalStatus === 404) return fail(502, `Neither OpenRouter vision model could run (last tried “${fallbackModel}”). Check the configured model IDs.`)
  return fail(502, 'OpenRouter could not read an artist and album title from this photo. Try a clearer photo.')
}

export async function identifyRecordPhoto(env: Env, userId: string, key: string, image: string): Promise<Identified> {
  const model = env.OPENROUTER_VISION_MODEL || 'openai/gpt-6-luna'
  const fallbackModel = env.OPENROUTER_VISION_FALLBACK_MODEL || 'z-ai/glm-5.3-flash:tee'
  let finalStatus: number | undefined
  for (const activeModel of [...new Set([model, fallbackModel])]) {
    const attempt = await attemptIdentification(env, userId, key, activeModel, image)
    if (attempt.outcome === 'identified') return attempt.identified
    if (attempt.outcome === 'http-error') {
      finalStatus = attempt.status
      if (attempt.status === 401 || attempt.status === 403 || attempt.status === 402) break
    }
  }
  return photoFailure(finalStatus, fallbackModel)
}
