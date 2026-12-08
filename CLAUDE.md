# CLAUDE.md — writerclub-api

Guidelines for working on this codebase with Claude.

## Project overview

Cloudflare Worker REST + GraphQL API for WriterClub. Built with Hono v4, graphql-yoga, and Cloudflare D1 (SQLite). Deployed via Wrangler.

## Absolute rules

- **Never commit without explicit user approval.** Prepare files and suggest a commit message, then wait.
- **Never hardcode secrets.** `JWT_SECRET` and all credentials live in Cloudflare environment variables only.
- **Never disable CORS** or widen `origin` beyond the three allowed origins in `src/index.ts`.

## Architecture

```
src/index.ts         → app entry, CORS, route mounting (REST + GraphQL)
src/middleware/
  auth.ts            → authMiddleware (enforces JWT) + verifyToken (soft check)
src/routes/
  auth.ts            → POST /auth/token (OAuth), /auth/register and /auth/login (email + password)
  writings.ts        → CRUD for writings
  profiles.ts        → profile upsert, /me routes, public /:username
  follows.ts         → follow/unfollow + follower/following lists
  likes.ts           → like/unlike + count
  ai.ts              → Cloudflare Workers AI commands (REST)
src/graphql/
  index.ts           → createGraphQLHandler — mounts graphql-yoga on /graphql
  schema.ts          → SDL (typeDefs): Profile, Writing, Query, Mutation
  resolvers.ts       → Query, Mutation, field resolvers (Writing, Profile)
  context.ts         → GraphQLContext: { db, ai, authId | null }
src/db/
  schema.sql         → single source of truth for D1 schema
```

### REST vs GraphQL — divisão de responsabilidades

| Camada | Rotas | Critério |
|---|---|---|
| **REST** | POST /writings, DELETE /writings/:id, PUT /profiles/me, DELETE /profiles/me, POST /profiles, POST /auth/*, POST /ai/* | Escrita, deleção, auth, IA streaming — ações simples sem dados aninhados |
| **GraphQL** `/graphql` | feed, myFeed, profile, writing, reviewWriting + mutations follow/unfollow/like/unlike | Leitura social com dados compostos; AI review (resposta estruturada); evita N+1 de likes na listagem |

**Regra:** novos endpoints de **leitura social** (que retornam dados aninhados de múltiplas tabelas) e **operações AI não-streaming** com resposta estruturada vão no GraphQL. Escrita, deleção, auth e AI streaming ficam no REST.

## Coding patterns

### Every route file starts with the reference path

```ts
/// <reference path="../../worker-configuration.d.ts" />
```

### Type bindings are always explicit

```ts
type Bindings = { DB: D1Database; JWT_SECRET: string }
type Variables = { authId: string }

export const myRoute = new Hono<{ Bindings: Bindings; Variables: Variables }>()
```

### Auth: use `authMiddleware` for protected routes

```ts
import { authMiddleware } from '../middleware/auth'

route.post('/', authMiddleware, async (c) => {
  const authId = c.get('authId') // string, guaranteed by middleware
  // ...
})
```

For routes that optionally accept a token (e.g. `GET /profiles/:username`), use `verifyToken`:

```ts
import { verifyToken } from '../middleware/auth'

const authHeader = c.req.header('Authorization')
if (authHeader?.startsWith('Bearer ')) {
  const payload = await verifyToken(authHeader.slice(7), c.env.JWT_SECRET)
  // payload is { authId } or null
}
```

### GraphQL: auth no contexto, não em middleware

No GraphQL, `authId` é **opcional** no contexto (`string | null`). Mutations protegidas lançam `throw new Error('Unauthorized')` quando `authId` é null. Nunca use `authMiddleware` do Hono dentro de resolvers — o contexto já faz o trabalho.

```ts
// resolver protegido
like: async (_, { writingId }, { db, authId }) => {
  if (!authId) throw new Error('Unauthorized')
  // ...
}
```

### GraphQL: Bindings importados de context.ts

O `index.ts` do GraphQL **importa** `Bindings` de `./context` — nunca redeclara localmente. A redeclaração local causaria que `env.AI` ficasse `undefined` em runtime.

```ts
// src/graphql/index.ts
import { buildContext, type Bindings } from './context'
```

### Database: always use `.bind()` — never string interpolation

```ts
// ✅ correct
await c.env.DB.prepare('SELECT * FROM profiles WHERE auth_id = ?')
  .bind(authId)
  .first()

// ❌ never do this
await c.env.DB.prepare(`SELECT * FROM profiles WHERE auth_id = '${authId}'`)
```

### writings table: `local_id` vs `id`

A tabela `writings` tem dois identificadores:
- `id` — UUID gerado pelo D1 (hex aleatório)
- `local_id` — UUID gerado pelo IndexedDB do frontend (usado como referência primária pelo cliente)

**Sempre query por `local_id`** quando receber um ID vindo do frontend:

```ts
// ✅ correto
db.prepare('SELECT * FROM writings WHERE local_id = ? AND author_id = ?')
  .bind(writingId, authId)

// ❌ errado — `id` é o UUID interno do D1, não o do frontend
db.prepare('SELECT * FROM writings WHERE id = ?').bind(writingId)
```

### Pagination: consistent pattern across all list endpoints

```ts
const page   = Number(c.req.query('page') ?? 1)
const limit  = 20
const offset = (page - 1) * limit
// ...
return c.json({ data: results, page, limit })
```

No GraphQL, `hasMore` é detectado buscando `PAGE_SIZE + 1` itens e cortando o último.

### Error responses: always return JSON

```ts
return c.json({ error: 'Descriptive message' }, 404)
```

## Authentication

- **OAuth (Google; Microsoft planned):** the frontend gets the identity from the provider and calls `POST /auth/token` with the `authId` to receive a JWT.
- **Email + password:** `POST /auth/register` (password ≥ 8 characters, `username` normalized to `[a-z0-9_]`, `409` on duplicate email/username) and `POST /auth/login`. Passwords are hashed with PBKDF2-SHA256 (200,000 iterations, 16-byte salt) through Web Crypto, stored as `pbkdf2:<salt>:<hash>` in `profiles.password_hash` (`null` for OAuth users). Login failures return a generic "Email ou senha incorretos" so account existence is not revealed.
- **JWT:** HS256, valid for 7 days, `sub` = `authId`, signed with `JWT_SECRET`.
- The error messages in the `/auth` routes are in Portuguese.

## Database schema

Schema lives in `src/db/schema.sql`. All tables use `TEXT` primary keys (random hex UUIDs via `lower(hex(randomblob(16)))`). Timestamps are `TEXT` in ISO 8601 format (`datetime('now')`).

To apply schema changes:

```bash
# Local (run from writerclub-api/)
wrangler d1 execute writerclub --local --file=src/db/schema.sql

# Remote (run from writerclub-api/)
wrangler d1 execute writerclub --file=src/db/schema.sql
```

**Never drop or rename columns** in production without a migration plan — D1 does not support ALTER TABLE DROP COLUMN.

## Adding a new route

1. Create `src/routes/<name>.ts` — start with the `/// <reference>` line and explicit `Bindings`/`Variables` types.
2. Import and mount it in `src/index.ts`: `app.route('/<name>', <name>)`.
3. Add any new tables or indexes to `src/db/schema.sql`.
4. Write tests in `test/`.

## Running locally

```bash
# Run from writerclub-api/
pnpm dev          # starts wrangler dev at localhost:8787
pnpm test         # runs vitest
```

O GraphiQL fica disponível em `http://localhost:8787/graphql` durante o dev.

## Deployment

**Sempre usar `pnpm deploy` (wrangler deploy) para publicar mudanças em produção.** O `wrangler dev --remote` não atualiza o código deployado.

```bash
# Run from writerclub-api/
pnpm deploy
```

Para monitorar logs em tempo real após o deploy:

```bash
# Run from writerclub-api/
npx wrangler tail
```

**CI (GitHub Actions):**
- `.github/workflows/deploy.yml` deploys the Worker with Wrangler. It runs on **Node 22** (Wrangler requires Node ≥ 22.12) and needs the `CLOUDFLARE_API_TOKEN` repository secret.
- `.github/workflows/ai-review.yml` runs on pull requests: it sends the diff to Gemini 2.0 Flash and posts the review as a PR comment. It needs the `GEMINI_API_KEY` repository secret. The review is written in English.

## What not to do

- Do not use `any` types — keep all Hono generics explicit.
- Do not catch errors silently without a reason — either handle or re-throw.
- Do not add new CORS origins without discussing it first.
- Do not store user content (writings, bios) in anything other than D1.
- Do not add external npm dependencies without a clear reason — the Worker bundle size matters.

## AI routes — REST (`src/routes/ai.ts`)

The `/ai` route handles creative AI commands via streaming.

**Model:** `@cf/meta/llama-4-scout-17b-16e-instruct`, set once as `AI_MODEL` in `src/routes/ai.ts` and shared by every command:
- creative commands (`complete`, `suggest-rhyme`, `rewrite`, `suggest-title`, `suggest-slug`) — streaming via `text/event-stream`
- content classification (`classify-warnings`) — non-streaming

> Cloudflare retired `@cf/meta/llama-3.2-3b-instruct` and `@cf/meta/llama-3.1-8b-instruct-fp8` on 2026-11-20 (calls fail with HTTP 410 / error 5028). Check the Workers AI model catalog before changing `AI_MODEL`.

**Available commands:**

| Command | Description |
|---|---|
| `complete` | Continue writing from selected text |
| `suggest-rhyme` | Suggest rhyming words |
| `rewrite` | Rewrite selection in a different style |
| `suggest-title` | Suggest a title for the writing |
| `suggest-slug` | Suggest a URL slug |
| `classify-warnings` | Detect sensitive content tags |

**`classify-warnings` response format:**
```json
{ "warnings": ["erotic", "violence", "suicide", "drugs", "abuse", "trauma", "love", "nature", "humor"] }
```

Classification uses a hybrid approach:
1. Deterministic keyword pre-filter (catches unambiguous explicit content)
2. AI thematic classification (detects literary themes and disturbing imagery even in metaphors)

The keyword lists are mostly Portuguese, and the final result is the union of keyword tags and AI tags — the model cannot remove a tag the pre-filter added.

**Known limitation:** if the AI call fails, the route logs the error and responds `200` with `warnings: []` and `_error` (the keyword-filter tags are not returned in that case).

## AI — GraphQL (`src/graphql/resolvers.ts`)

### `reviewWriting(writingId: ID!): WritingReview!`

Performs a structured review of a writing. Requires auth (`authId` in context).

**Model:** `@cf/meta/llama-4-scout-17b-16e-instruct`

**Flow:**
1. Fetches writing from D1 by `local_id` + `author_id` (ownership check)
2. Strips HTML tags from content
3. Sends to Llama 4 Scout with a review prompt requesting JSON
4. Parses JSON response into `WritingReview` fields

**GraphQL type:**
```graphql
type WritingReview {
  feedback: String!
  suggestions: [String!]!
}
```

- `feedback` — general editor feedback paragraph, written in the same language as the reviewed text
- `suggestions` — array of specific improvement suggestions

**AI response parsing:** Llama 4 Scout may return different structures. The resolver handles all known formats:
- `result.response` (string)
- `result.choices[0].message.content` (OpenAI-compatible)
- `result.content` (string)

**Error handling:** Throws `Error('Could not parse AI response')` on parse failure — graphql-yoga surfaces it as a GraphQL error to the client.

**Important:** The `AI` binding must be declared in `wrangler.jsonc` and the `Bindings` type in `context.ts` must include `AI: Ai`. Never redeclare `Bindings` locally in `index.ts` — always import from `context.ts`.
