import { z } from 'zod'
import type { App } from './types'
import { fail, hash, id, now, random } from './util'

export function registerTokenRoutes(app: App) {
  app.get('/api/tokens', async c => c.json({
    tokens: (await c.env.DB.prepare('SELECT id,name,created_at,last_used_at FROM api_tokens WHERE user_id=? ORDER BY created_at DESC').bind(c.get('user').id).all()).results
  }))

  app.post('/api/tokens', async c => {
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(await c.req.json())
    const token = `mj_${random()}`, tokenId = id()
    const issued = await c.env.DB.prepare('INSERT INTO api_tokens(id,user_id,name,token_hash,created_at) SELECT ?,id,?,?,? FROM authorized_accounts WHERE id=? AND enabled=1 RETURNING id')
      .bind(tokenId, name, await hash(token), now(), c.get('user').id).first()
    if (!issued) fail(403, 'Account is disabled')
    return c.json({ id: tokenId, token }, 201)
  })

  app.delete('/api/tokens/:id', async c => {
    await c.env.DB.prepare('DELETE FROM api_tokens WHERE id=? AND user_id=?').bind(c.req.param('id'), c.get('user').id).run()
    return c.json({ ok: true })
  })
}
