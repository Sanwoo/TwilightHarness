import { Hono } from 'hono'

export const createApp = (): Hono => {
  const app = new Hono()
  app.get('/health', (context): Response => context.json({ ok: true }))
  return app
}
