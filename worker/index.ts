import { Hono } from 'hono'
import { registerAccountRoutes, registerAuthRoutes, requireAuth } from './auth'
import { registerAdminRoutes } from './admin'
import { registerDiscoveryRoutes } from './discovery'
import { registerEntryRoutes } from './entries'
import { handleError, originCheck, requestBodyLimit, securityHeaders } from './middleware'
import { registerRecordRoutes } from './records'
import { registerTokenRoutes } from './tokens'
import type { AppEnv } from './types'
import { Database } from './database'

const app = new Hono<AppEnv>()

app.use('*', securityHeaders)
app.use('*', requestBodyLimit)
app.use('*', originCheck)
app.use('*', async (c, next) => {
  c.set('db', new Database(c.env.DB))
  await next()
})
app.onError(handleError)

// Public routes must be registered before the API authentication middleware.
registerAuthRoutes(app)
app.use('/api/*', requireAuth)
registerAccountRoutes(app)
registerRecordRoutes(app)
registerEntryRoutes(app)
registerDiscoveryRoutes(app)
registerTokenRoutes(app)
registerAdminRoutes(app)

app.all('/api/*', c => c.json({ error: 'Not found' }, 404))
app.all('/auth/*', c => c.json({ error: 'Not found' }, 404))
app.all('*', c => c.env.ASSETS.fetch(c.req.raw))

export default app
