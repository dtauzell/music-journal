import { z } from 'zod'
import type { App } from './types'
import { fail, hash, id, now, random } from './util'

export function registerTokenRoutes(app: App) {
  app.get('/api/tokens', async c => c.json({
    tokens: await c.get('db').tokens().list(c.get('user').id)
  }))

  app.post('/api/tokens', async c => {
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(await c.req.json())
    const token = `mj_${random()}`, tokenId = id()
    const issued = await c.get('db').tokens().create(tokenId, c.get('user').id, name, await hash(token), now())
    if (!issued) fail(403, 'Account is disabled')
    return c.json({ id: tokenId, token }, 201)
  })

  app.delete('/api/tokens/:id', async c => {
    await c.get('db').tokens().delete(c.req.param('id'), c.get('user').id)
    return c.json({ ok: true })
  })
}
