/// <reference path="../worker-configuration.d.ts" />
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { likes } from './routes/likes'
import { writings } from './routes/writings'
import { auth } from './routes/auth'
import { profiles } from './routes/profiles'
import { follows } from './routes/follows'
import { ai } from './routes/ai'
import { createGraphQLHandler } from './graphql'

type Bindings = { DB: D1Database; AI: Ai; JWT_SECRET: string }

const app = new Hono<{ Bindings: Bindings }>()

app.use('*', cors({
  origin: ['https://writerclub.app', 'https://writerclub.pages.dev', 'http://localhost:5173'],
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}))

app.get('/', (c) => c.json({ ok: true, service: 'writerclub-api' }))

// ── REST ──────────────────────────────────────────────────────────────────────
app.route('/writings', writings)
app.route('/auth', auth)
app.route('/profiles', profiles)
app.route('/follows', follows)
app.route('/likes', likes)
app.route('/ai', ai)

// ── GraphQL ───────────────────────────────────────────────────────────────────
// Cobre leitura social (feed, perfil, writing) e mutations de follow/like.
// As rotas REST de escrita (POST /writings, auth, ai) são mantidas separadas.
app.all('/graphql', (c) => {
  const yoga = createGraphQLHandler(c.env)
  return yoga.fetch(c.req.raw, c.env)
})

export default app
