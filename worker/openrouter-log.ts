type LogCall = {
  db: D1Database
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
    await call.db.prepare('INSERT INTO openrouter_calls (id,user_id,requested_at,model,requested_model,cost,result,error) VALUES (?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(),call.userId,call.requestedAt,(call.model||call.requestedModel).slice(0,200),call.requestedModel.slice(0,200),Number.isFinite(call.cost)?call.cost:null,(call.result||'').slice(0,8000),(call.error||'').slice(0,2000)).run()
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
