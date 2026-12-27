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
    accounts: await c.get('db').admins().listAccounts()
  }))

  app.get('/api/admin/audit', async c => c.json({
    events: await c.get('db').admins().audit()
  }))

  app.post('/api/admin/accounts', async c => {
    const data = accountInputSchema.parse(await c.req.json())
    const target = id(), stamp = now()
    await c.get('db').admins().createAccount(target, data.email, data.role, stamp, c.get('user').id, id())
    return c.json({ id: target }, 201)
  })

  app.patch('/api/admin/accounts/:id', async c => {
    const data = accountUpdateSchema.parse(await c.req.json())
    const target = c.req.param('id'), stamp = now()
    if (!await c.get('db').admins().findAccount(target)) fail(404, 'Account not found')
    // D1 batch is transactional. The database trigger protects the last admin under races.
    await c.get('db').admins().updateAccount(target, data.role, data.enabled, stamp, c.get('user').id, id())
    return c.json({ ok: true })
  })
}
