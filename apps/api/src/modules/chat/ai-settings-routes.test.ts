import { beforeAll, describe, expect, mock, test } from 'bun:test'
import { Elysia } from 'elysia'

/**
 * `/chat/admin/settings` 的权限门禁（§13.2.1 isAdmin）：
 * 未登录 → 401；已登录但非管理员 → 403。
 *
 * 不依赖数据库：mock `@api/modules/auth/service` 的 getSession 返回假会话，
 * 用仅加载 betterAuth 宏 + chat 路由插件的 Elysia 实例发起请求。
 */
let currentSession: unknown = null

mock.module('@api/modules/auth/service', () => ({
  auth: {
    api: {
      getSession: async () => currentSession,
    },
    handler: async () => new Response('auth'),
  },
}))

beforeAll(() => {
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'
})

async function buildApp() {
  const { betterAuth } = await import('@api/modules/auth')
  const { chat } = await import('@api/modules/chat')
  return new Elysia().use(betterAuth).use(chat)
}

describe('/chat/admin/settings 权限门禁', () => {
  test('未登录 GET/PUT 返回 401（不再有旧路径 /chat/settings）', async () => {
    currentSession = null
    const app = await buildApp()
    const getRes = await app.handle(
      new Request('http://localhost/chat/admin/settings'),
    )
    expect(getRes.status).toBe(401)
    const putRes = await app.handle(
      new Request('http://localhost/chat/admin/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chatModel: 'x' }),
      }),
    )
    expect(putRes.status).toBe(401)
  })

  test('非管理员（role=user）返回 403', async () => {
    currentSession = { user: { id: 'u1', role: 'user' } }
    const app = await buildApp()
    const getRes = await app.handle(
      new Request('http://localhost/chat/admin/settings'),
    )
    expect(getRes.status).toBe(403)
    const putRes = await app.handle(
      new Request('http://localhost/chat/admin/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chatModel: 'x' }),
      }),
    )
    expect(putRes.status).toBe(403)
  })
})
