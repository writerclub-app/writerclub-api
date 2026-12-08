/// <reference path="../../worker-configuration.d.ts" />
import { verifyToken } from '../middleware/auth'

export type Bindings = {
  DB: D1Database
  JWT_SECRET: string
  AI: Ai
}

export type GraphQLContext = {
  db: D1Database
  authId: string | null
  ai: Ai
}

export async function buildContext(
  request: Request,
  env: Bindings,
): Promise<GraphQLContext> {
  console.log('[buildContext] DB:', typeof env.DB, 'AI:', typeof env.AI, 'JWT:', typeof env.JWT_SECRET)
  const authHeader = request.headers.get('Authorization')
  let authId: string | null = null

  if (authHeader?.startsWith('Bearer ')) {
    const payload = await verifyToken(authHeader.slice(7), env.JWT_SECRET)
    authId = payload?.authId ?? null
  }

  console.log('[buildContext] authId:', authId)
  return { db: env.DB, authId, ai: env.AI }
}
