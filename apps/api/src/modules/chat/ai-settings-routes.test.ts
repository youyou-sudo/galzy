import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Elysia } from 'elysia'

/**
 * `/chat/admin/settings` 的权限门禁（§13.2.1 isAdmin）：
 * 未登录 → 401；已登录但非管理员 → 403。
 *
 * 不依赖数据库：导入真实 `auth` 后只 spy 掉 `auth.api.getSession` 让它返回假会话，
 * 用仅加载 betterAuth 宏 + chat 路由插件的 Elysia 实例发起请求。
 * 必须用 spyOn + 结束时还原（不能用 mock.module：Bun 的模块 mock 是进程全局的，
 * 会把假 getSession 泄漏给同进程后续测试文件，导致 DB 全量跑时 chat.db.test 误判）。
 */
let currentSession: unknown = null
let sessionSpy: { mockRestore: () => void } | null = null

const ENV_KEYS = ['EMAIL_KEY', 'BETTER_AUTH_SECRET', 'BETTER_AUTH_URL'] as const
const originalEnv: Record<string, string | undefined> = {}

beforeAll(async () => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key]
  process.env.EMAIL_KEY = process.env.EMAIL_KEY || 're_test_key'
  process.env.BETTER_AUTH_SECRET =
    process.env.BETTER_AUTH_SECRET || 'test-better-auth-secret'
  process.env.BETTER_AUTH_URL =
    process.env.BETTER_AUTH_URL || 'http://localhost:3001'

  const { auth } = await import('@api/modules/auth/service')
  // getSession 是 Better Auth 的 StrictEndpoint（带 options/path 属性），只替换调用函数
  const api = auth.api as unknown as { getSession: () => Promise<unknown> }
  sessionSpy = spyOn(api, 'getSession').mockImplementation(
    async () => currentSession,
  )
})

afterAll(() => {
  sessionSpy?.mockRestore()
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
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
