import { serve } from '@hono/node-server'
import { readConfig } from './config.js'
import { createApp } from './app.js'

const app = createApp()
const server = serve({ fetch: app.fetch, ...readConfig(process.env) })
const stop = (): void => {
  server.close()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
export default app
