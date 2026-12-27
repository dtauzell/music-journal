import type { Database } from './database'

type LogCall = {
  db: Database
  userId: string
  requestedAt: string
  requestedModel: string
  model?: string
  cost?: number | null
  result?: string
  error?: string
}

export async function logOpenRouterCall(call: LogCall) {
  try {
    await call.db.openRouter().log({
      id: crypto.randomUUID(),
      userId: call.userId,
      requestedAt: call.requestedAt,
      requestedModel: call.requestedModel,
      model: call.model,
      cost: call.cost,
      result: call.result,
      error: call.error
    })
  } catch (error) {
    console.error('Could not save OpenRouter request log', error instanceof Error ? error.message : 'unknown error')
  }
}

export function openRouterCost(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null
  const usage = (body as {usage?:unknown}).usage
  if (!usage || typeof usage !== 'object') return null
  const cost = (usage as {cost?:unknown}).cost
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : null
}

export function openRouterModel(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback
  const model = (body as {model?:unknown}).model
  return typeof model === 'string' && model ? model : fallback
}
