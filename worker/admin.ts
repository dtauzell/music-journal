import { z } from 'zod'
import type { App } from './types'
import { fail, id, now } from './util'

const accountInputSchema = z.object({
  email: z.email().trim().max(254).transform(v => v.toLowerCase()),
  role: z.enum(['admin', 'user']).default('user')
})

const accountUpdateSchema = z.object({
  role: z.enum(['admin', 'user']),
  enabled: z.boolean()
})

export function registerAdminRoutes(app: App) {
  app.use('/api/admin/*', async (c, next) => {
    if (c.get('user').role !== 'admin') fail(403, 'Administrator access required')
    await next()
  })

  app.get('/api/admin/accounts', async c => c.json({
    accounts: (await c.env.DB.prepare("SELECT id,email,role,enabled,created_at,last_login_at,password_hash!='' AS has_password FROM authorized_accounts ORDER BY created_at").all()).results
  }))

  app.get('/api/admin/audit', async c => c.json({
    events: (await c.env.DB.prepare('SELECT l.*, a.email AS actor_email, t.email AS target_email FROM audit_log l JOIN authorized_accounts a ON a.id=l.actor_id JOIN authorized_accounts t ON t.id=l.target_id ORDER BY l.created_at DESC LIMIT 100').all()).results
  }))

  app.post('/api/admin/accounts', async c => {
    const data = accountInputSchema.parse(await c.req.json())
    const target = id(), stamp = now()
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO authorized_accounts(id,email,role,created_at,updated_at,created_by) VALUES(?,?,?,?,?,?)').bind(target, data.email, data.role, stamp, stamp, c.get('user').id),
      c.env.DB.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?)').bind(id(), c.get('user').id, target, 'authorize', JSON.stringify(data), stamp)
    ])
    return c.json({ id: target }, 201)
  })

  app.patch('/api/admin/accounts/:id', async c => {
    const data = accountUpdateSchema.parse(await c.req.json())
    const target = c.req.param('id'), stamp = now()
    if (!await c.env.DB.prepare('SELECT id FROM authorized_accounts WHERE id=?').bind(target).first()) fail(404, 'Account not found')
    // D1 batch is transactional. The database trigger protects the last admin under races.
    const statements = [c.env.DB.prepare('UPDATE authorized_accounts SET role=?,enabled=?,updated_at=? WHERE id=?').bind(data.role, Number(data.enabled), stamp, target)]
    if (!data.enabled) statements.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(target), c.env.DB.prepare('DELETE FROM api_tokens WHERE user_id=?').bind(target))
    statements.push(c.env.DB.prepare('INSERT INTO audit_log VALUES(?,?,?,?,?,?)').bind(id(), c.get('user').id, target, 'update', JSON.stringify(data), stamp))
    await c.env.DB.batch(statements)
    return c.json({ ok: true })
  })
}
