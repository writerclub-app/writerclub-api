import type { GraphQLContext } from './context'

const PAGE_SIZE = 20

// ─── Tipos internos dos rows do D1 ───────────────────────────────────────────

type WritingRow = {
  id: string
  title: string
  slug: string
  excerpt: string | null
  content: string | null
  category_name: string | null
  published_at: string
  author_id: string
}

type ProfileRow = {
  auth_id: string
  username: string
  display_name: string | null
  bio: string | null
  avatar_url: string | null
  // enriquecido pelo resolver de Query.profile
  followerCount?: number
  followingCount?: number
  isFollowing?: boolean
  isOwnProfile?: boolean
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Busca um profile pelo auth_id e devolve o row bruto (sem enriquecer). */
async function fetchProfileByAuthId(
  db: D1Database,
  authId: string,
): Promise<ProfileRow | null> {
  return db
    .prepare(
      `SELECT auth_id, username, display_name, bio, avatar_url
       FROM profiles WHERE auth_id = ?`,
    )
    .bind(authId)
    .first<ProfileRow>()
}

// ─── Resolvers ───────────────────────────────────────────────────────────────

export const resolvers = {
  // ── Query ──────────────────────────────────────────────────────────────────
  Query: {
    feed: async (
      _: unknown,
      { page = 1 }: { page?: number },
      { db }: GraphQLContext,
    ) => {
      const offset = (page - 1) * PAGE_SIZE

      const { results } = await db
        .prepare(
          `SELECT id, title, slug, excerpt, category_name, published_at, author_id
           FROM writings
           WHERE is_public = 1
           ORDER BY published_at DESC
           LIMIT ? OFFSET ?`,
        )
        .bind(PAGE_SIZE + 1, offset)
        .all<WritingRow>()

      const hasMore = results.length > PAGE_SIZE
      return { items: results.slice(0, PAGE_SIZE), page, hasMore }
    },

    myFeed: async (
      _: unknown,
      { page = 1 }: { page?: number },
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) throw new Error('Unauthorized')

      const offset = (page - 1) * PAGE_SIZE

      const { results } = await db
        .prepare(
          `SELECT w.id, w.title, w.slug, w.excerpt, w.category_name,
                  w.published_at, w.author_id
           FROM writings w
           JOIN follows f ON f.following_id = w.author_id
           WHERE f.follower_id = ? AND w.is_public = 1
           ORDER BY w.published_at DESC
           LIMIT ? OFFSET ?`,
        )
        .bind(authId, PAGE_SIZE + 1, offset)
        .all<WritingRow>()

      const hasMore = results.length > PAGE_SIZE
      return { items: results.slice(0, PAGE_SIZE), page, hasMore }
    },

    profile: async (
      _: unknown,
      { username }: { username: string },
      { db, authId }: GraphQLContext,
    ) => {
      const profile = await db
        .prepare(
          `SELECT auth_id, username, display_name, bio, avatar_url
           FROM profiles WHERE username = ?`,
        )
        .bind(username)
        .first<ProfileRow>()

      if (!profile) return null

      const [followersRow, followingRow] = await Promise.all([
        db
          .prepare(`SELECT COUNT(*) as count FROM follows WHERE following_id = ?`)
          .bind(profile.auth_id)
          .first<{ count: number }>(),
        db
          .prepare(`SELECT COUNT(*) as count FROM follows WHERE follower_id = ?`)
          .bind(profile.auth_id)
          .first<{ count: number }>(),
      ])

      const isOwnProfile = authId === profile.auth_id
      let isFollowing = false

      if (authId && !isOwnProfile) {
        const row = await db
          .prepare(
            `SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?`,
          )
          .bind(authId, profile.auth_id)
          .first()
        isFollowing = row !== null
      }

      return {
        ...profile,
        followerCount: followersRow?.count ?? 0,
        followingCount: followingRow?.count ?? 0,
        isFollowing,
        isOwnProfile,
      }
    },

    writing: async (
      _: unknown,
      { slug }: { slug: string },
      { db }: GraphQLContext,
    ) => {
      return db
        .prepare(
          `SELECT id, title, slug, excerpt, category_name, published_at, author_id
           FROM writings WHERE slug = ? AND is_public = 1`,
        )
        .bind(slug)
        .first<WritingRow>()
    },

    reviewWriting: async (
      _: unknown,
      { writingId }: { writingId: string },
      { db, authId, ai }: GraphQLContext,
    ) => {
      console.log('[reviewWriting] start — authId:', authId, 'writingId:', writingId, 'ai:', typeof ai)
      if (!authId) throw new Error('Unauthorized')

      const writing = await db
        .prepare(
          `SELECT id, title, content FROM writings WHERE local_id = ? AND author_id = ?`,
        )
        .bind(writingId, authId)
        .first<{ id: string; title: string; content: string | null }>()

      console.log('[reviewWriting] writing found:', !!writing)
      if (!writing) throw new Error('Writing not found or access denied')

      const text = writing.content?.trim()
      console.log('[reviewWriting] text length:', text?.length)
      if (!text) throw new Error('Writing has no content to review')

      const prompt = `You are an experienced literary editor. Review the text below with attention to style, clarity, cohesion and emotional impact. Respond with valid JSON only, no markdown, in exactly this format:
{
  "feedback": "<general feedback paragraph>",
  "suggestions": ["<suggestion 1>", "<suggestion 2>", "<suggestion 3>"]
}

Write the feedback and the suggestions in the same language as the text being reviewed.

Title: ${writing.title}

Text:
${text.slice(0, 3000)}`

      console.log('[reviewWriting] calling ai.run...')
      let rawResult: unknown
      try {
        rawResult = await ai.run('@cf/meta/llama-4-scout-17b-16e-instruct' as Parameters<Ai['run']>[0], {
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 512,
        })
      } catch (aiErr) {
        console.error('[reviewWriting] ai.run error:', aiErr)
        throw aiErr
      }

      console.log('[reviewWriting] ai raw result type:', typeof rawResult, 'keys:', rawResult && typeof rawResult === 'object' ? Object.keys(rawResult as object) : 'N/A')
      console.log('[reviewWriting] ai raw result:', JSON.stringify(rawResult)?.slice(0, 300))

      // Llama 4 Scout may return { response } or { choices: [{ message: { content } }] }
      let raw = ''
      if (rawResult && typeof rawResult === 'object') {
        const r = rawResult as Record<string, unknown>
        if (typeof r.response === 'string') {
          raw = r.response
        } else if (Array.isArray(r.choices) && r.choices.length > 0) {
          const choice = r.choices[0] as Record<string, unknown>
          const msg = choice.message as Record<string, unknown> | undefined
          raw = (msg?.content as string) ?? ''
        } else if (typeof r.content === 'string') {
          raw = r.content
        }
      }

      console.log('[reviewWriting] extracted raw text:', raw.slice(0, 200))
      let parsed: { feedback: string; suggestions: string[] }
      try {
        const jsonStart = raw.indexOf('{')
        const jsonEnd = raw.lastIndexOf('}')
        parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1))
      } catch (parseErr) {
        console.error('[reviewWriting] parse error:', parseErr, 'raw:', raw)
        throw new Error('Could not parse AI response')
      }

      return {
        feedback: parsed.feedback ?? '',
        suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
      }
    },
  },

  // ── Mutation ───────────────────────────────────────────────────────────────
  Mutation: {
    follow: async (
      _: unknown,
      { username }: { username: string },
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) throw new Error('Unauthorized')

      const target = await db
        .prepare(`SELECT auth_id FROM profiles WHERE username = ?`)
        .bind(username)
        .first<{ auth_id: string }>()

      if (!target) throw new Error('User not found')
      if (target.auth_id === authId) throw new Error('Cannot follow yourself')

      await db
        .prepare(
          `INSERT OR IGNORE INTO follows (follower_id, following_id) VALUES (?, ?)`,
        )
        .bind(authId, target.auth_id)
        .run()

      return { following: true }
    },

    unfollow: async (
      _: unknown,
      { username }: { username: string },
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) throw new Error('Unauthorized')

      const target = await db
        .prepare(`SELECT auth_id FROM profiles WHERE username = ?`)
        .bind(username)
        .first<{ auth_id: string }>()

      if (!target) throw new Error('User not found')

      await db
        .prepare(
          `DELETE FROM follows WHERE follower_id = ? AND following_id = ?`,
        )
        .bind(authId, target.auth_id)
        .run()

      return { following: false }
    },

    like: async (
      _: unknown,
      { writingId }: { writingId: string },
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) throw new Error('Unauthorized')

      const writing = await db
        .prepare(`SELECT id FROM writings WHERE id = ? AND is_public = 1`)
        .bind(writingId)
        .first()
      if (!writing) throw new Error('Writing not found')

      await db
        .prepare(
          `INSERT OR IGNORE INTO likes (auth_id, writing_id) VALUES (?, ?)`,
        )
        .bind(authId, writingId)
        .run()

      const countRow = await db
        .prepare(`SELECT COUNT(*) as count FROM likes WHERE writing_id = ?`)
        .bind(writingId)
        .first<{ count: number }>()

      return { liked: true, count: countRow?.count ?? 0 }
    },

    unlike: async (
      _: unknown,
      { writingId }: { writingId: string },
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) throw new Error('Unauthorized')

      await db
        .prepare(`DELETE FROM likes WHERE auth_id = ? AND writing_id = ?`)
        .bind(authId, writingId)
        .run()

      const countRow = await db
        .prepare(`SELECT COUNT(*) as count FROM likes WHERE writing_id = ?`)
        .bind(writingId)
        .first<{ count: number }>()

      return { liked: false, count: countRow?.count ?? 0 }
    },
  },

  // ── Field resolvers: Writing ───────────────────────────────────────────────
  // Resolvidos por demanda — só executam quando o cliente pede o campo.
  // Ex: feed público nunca pede author → zero query extra.
  Writing: {
    categoryName: (w: WritingRow) => w.category_name,
    publishedAt: (w: WritingRow) => w.published_at,

    author: async (w: WritingRow, _: unknown, { db }: GraphQLContext) => {
      return fetchProfileByAuthId(db, w.author_id)
    },

    likesCount: async (
      w: WritingRow,
      _: unknown,
      { db }: GraphQLContext,
    ) => {
      const row = await db
        .prepare(`SELECT COUNT(*) as count FROM likes WHERE writing_id = ?`)
        .bind(w.id)
        .first<{ count: number }>()
      return row?.count ?? 0
    },

    likedByMe: async (
      w: WritingRow,
      _: unknown,
      { db, authId }: GraphQLContext,
    ) => {
      if (!authId) return false
      const row = await db
        .prepare(
          `SELECT 1 FROM likes WHERE auth_id = ? AND writing_id = ?`,
        )
        .bind(authId, w.id)
        .first()
      return row !== null
    },
  },

  // ── Field resolvers: Profile ───────────────────────────────────────────────
  Profile: {
    displayName: (p: ProfileRow) => p.display_name,
    avatarUrl: (p: ProfileRow) => p.avatar_url,
    followerCount: (p: ProfileRow) => p.followerCount ?? 0,
    followingCount: (p: ProfileRow) => p.followingCount ?? 0,
    isFollowing: (p: ProfileRow) => p.isFollowing ?? false,
    isOwnProfile: (p: ProfileRow) => p.isOwnProfile ?? false,

    writings: async (
      p: ProfileRow,
      { page = 1 }: { page?: number },
      { db }: GraphQLContext,
    ) => {
      const offset = (page - 1) * PAGE_SIZE

      const { results } = await db
        .prepare(
          `SELECT id, title, slug, excerpt, category_name, published_at, author_id
           FROM writings
           WHERE author_id = ? AND is_public = 1
           ORDER BY published_at DESC
           LIMIT ? OFFSET ?`,
        )
        .bind(p.auth_id, PAGE_SIZE + 1, offset)
        .all<WritingRow>()

      const hasMore = results.length > PAGE_SIZE
      return { items: results.slice(0, PAGE_SIZE), page, hasMore }
    },

    followers: async (
      p: ProfileRow,
      { page = 1 }: { page?: number },
      { db }: GraphQLContext,
    ) => {
      const offset = (page - 1) * PAGE_SIZE

      const [{ results }, total] = await Promise.all([
        db
          .prepare(
            `SELECT p2.auth_id, p2.username, p2.display_name, p2.bio, p2.avatar_url
             FROM follows f
             JOIN profiles p2 ON p2.auth_id = f.follower_id
             WHERE f.following_id = ?
             ORDER BY f.created_at DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(p.auth_id, PAGE_SIZE, offset)
          .all<ProfileRow>(),
        db
          .prepare(
            `SELECT COUNT(*) as count FROM follows WHERE following_id = ?`,
          )
          .bind(p.auth_id)
          .first<{ count: number }>(),
      ])

      return { items: results, page, total: total?.count ?? 0 }
    },

    following: async (
      p: ProfileRow,
      { page = 1 }: { page?: number },
      { db }: GraphQLContext,
    ) => {
      const offset = (page - 1) * PAGE_SIZE

      const [{ results }, total] = await Promise.all([
        db
          .prepare(
            `SELECT p2.auth_id, p2.username, p2.display_name, p2.bio, p2.avatar_url
             FROM follows f
             JOIN profiles p2 ON p2.auth_id = f.following_id
             WHERE f.follower_id = ?
             ORDER BY f.created_at DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(p.auth_id, PAGE_SIZE, offset)
          .all<ProfileRow>(),
        db
          .prepare(
            `SELECT COUNT(*) as count FROM follows WHERE follower_id = ?`,
          )
          .bind(p.auth_id)
          .first<{ count: number }>(),
      ])

      return { items: results, page, total: total?.count ?? 0 }
    },
  },
}
