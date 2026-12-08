# writerclub-api

REST + GraphQL API for [WriterClub](https://writerclub.app) — a Cloudflare Worker built with Hono and D1.

## Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Cloudflare Workers |
| Framework | [Hono](https://hono.dev) v4 |
| GraphQL | graphql-yoga |
| Database | Cloudflare D1 (SQLite) |
| AI | Cloudflare Workers AI |
| Auth | JWT (HS256) via `hono/jwt` |
| Tests | Vitest + `@cloudflare/vitest-plugin` |
| Deploy | Wrangler v4 |

## Prerequisites

- Node.js 22.12+ (required by Wrangler v4)
- pnpm
- Cloudflare account with Workers and D1 enabled
- Wrangler authenticated (`wrangler login`)

## Setup

```bash
# Run from writerclub-api/
pnpm install
```

## Local development

```bash
# Run from writerclub-api/
pnpm dev
```

Server runs at `http://localhost:8787`.  
GraphiQL is available at `http://localhost:8787/graphql`.

Apply the schema to the local D1 database on first run:

```bash
# Run from writerclub-api/
wrangler d1 execute writerclub --local --file=src/db/schema.sql
```

## Tests

```bash
# Run from writerclub-api/
pnpm test
```

## Deploy

```bash
# Run from writerclub-api/
pnpm deploy
```

Apply the schema to the remote D1 database before the first deploy:

```bash
# Run from writerclub-api/
wrangler d1 execute writerclub --file=src/db/schema.sql
```

## Environment variables

Set in the Cloudflare dashboard (Workers → Settings → Variables):

| Variable | Description |
|----------|-------------|
| `JWT_SECRET` | Secret used to sign and verify JWTs |

The `DB` binding (D1) and `AI` binding (Workers AI) are declared in `wrangler.jsonc`.

### GitHub Actions secrets

| Secret | Used by |
|--------|---------|
| `CLOUDFLARE_API_TOKEN` | `deploy.yml` — Wrangler deploy |
| `GEMINI_API_KEY` | `ai-review.yml` — AI code review comments on pull requests |

## Endpoints

### Auth

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `POST` | `/auth/token` | ❌ | Generate a JWT for the given `authId` (OAuth login) |
| `POST` | `/auth/register` | ❌ | Create an account with email + password (min. 8 characters) and `username`; returns `token`, `authId`, `username` (`409` if the email or username is taken) |
| `POST` | `/auth/login` | ❌ | Log in with email + password; returns `token`, `authId`, `username`, `displayName`, `avatarUrl` (`401` on wrong credentials) |

### Writings

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `GET` | `/writings` | ❌ | Public paginated feed (`?page=1`) |
| `GET` | `/writings/feed` | ✅ | Feed of writings from followed users |
| `GET` | `/writings/:slug` | ❌ | Single public writing |
| `POST` | `/writings` | ✅ | Publish a writing |
| `DELETE` | `/writings/:localId` | ✅ | Unpublish a writing |

### Profiles

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `POST` | `/profiles` | ✅ | Create or update profile (upsert) |
| `GET` | `/profiles/me` | ✅ | Authenticated user's profile |
| `PUT` | `/profiles/me` | ✅ | Update profile fields |
| `DELETE` | `/profiles/me` | ✅ | Delete account and all writings |
| `GET` | `/profiles/:username` | ❌ | Public profile + writings |

### Follows

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `POST` | `/follows/:username` | ✅ | Follow a user |
| `DELETE` | `/follows/:username` | ✅ | Unfollow a user |
| `GET` | `/follows/:username/followers` | ❌ | List followers |
| `GET` | `/follows/:username/following` | ❌ | List following |

### AI (REST)

| Method | Route | Auth | Description |
|--------|-------|------|--------------|
| `POST` | `/ai` | ✅ | Run an AI command (`complete`, `suggest-rhyme`, `rewrite`, `suggest-title`, `suggest-slug`, `classify-warnings`) |

> All AI commands, including `classify-warnings`, use `@cf/meta/llama-4-scout-17b-16e-instruct` (`AI_MODEL` in `src/routes/ai.ts`). The creative commands stream via `text/event-stream`; `classify-warnings` does not. Cloudflare retired the Llama 3.1 8B fp8 and Llama 3.2 3B models on 2026-11-20.

### Likes

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `GET` | `/likes/:writingId` | ❌ | Like count + whether the current user liked it |
| `POST` | `/likes/:writingId` | ✅ | Like a writing |
| `DELETE` | `/likes/:writingId` | ✅ | Unlike a writing |

### GraphQL — `/graphql`

Accepts `GET` and `POST`. GraphiQL UI available in development.

**Queries:**

| Query | Auth | Description |
|-------|------|-------------|
| `feed(page, limit)` | ❌ | Paginated public writings feed |
| `myFeed(page, limit)` | ✅ | Feed from followed users |
| `profile(username)` | ❌ | Public profile + writings |
| `writing(id)` | ❌ | Single writing with like count |
| `reviewWriting(id)` | ✅ | Full AI review of a writing (grammar, style, coherence, suggestions) |

**Mutations:**

| Mutation | Auth | Description |
|----------|------|-------------|
| `follow(username)` | ✅ | Follow a user |
| `unfollow(username)` | ✅ | Unfollow a user |
| `like(writingId)` | ✅ | Like a writing |
| `unlike(writingId)` | ✅ | Unlike a writing |

> `reviewWriting` uses `@cf/meta/llama-4-scout-17b-16e-instruct`. All other GraphQL operations use D1 only.

> Routes marked ✅ require `Authorization: Bearer <token>`.

## Project structure

```
writerclub-api/
├── src/
│   ├── index.ts          # Entry point — Hono app + route registration (REST + GraphQL)
│   ├── middleware/
│   │   └── auth.ts       # authMiddleware (JWT) + verifyToken helper
│   ├── routes/
│   │   ├── auth.ts
│   │   ├── writings.ts
│   │   ├── profiles.ts
│   │   ├── follows.ts
│   │   ├── likes.ts
│   │   └── ai.ts
│   ├── graphql/
│   │   ├── index.ts      # createGraphQLHandler — mounts graphql-yoga on /graphql
│   │   ├── schema.ts     # SDL (typeDefs): Profile, Writing, Query, Mutation
│   │   ├── resolvers.ts  # Query, Mutation, field resolvers
│   │   └── context.ts    # GraphQLContext: { db, ai, authId | null }
│   └── db/
│       └── schema.sql    # D1 schema (profiles, writings, follows, likes)
├── test/
├── wrangler.jsonc
├── tsconfig.json
└── vitest.config.mts
```

## Database (D1)

Tables: `profiles`, `writings`, `follows`, `likes`.  
Full schema in [`src/db/schema.sql`](src/db/schema.sql).

## CORS

Allowed origins: `https://writerclub.app`, `https://writerclub.pages.dev`, `http://localhost:5173`.
