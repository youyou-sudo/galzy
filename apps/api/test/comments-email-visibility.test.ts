#!/usr/bin/env bun
/**
 * 评论作者邮箱可见性回归测试。
 *
 * 公开评论接口（getComments）的隐私规则：返回的 user / reUser 里，仅当
 * 对象 id === viewer.userId 时保留 email；他人（含未登录访客）拿到的对象
 * 必须不含 email 键。withEmailOnlyForSelf 是 getComments 返回前做的裁剪，
 * 本测试锁死它的契约，不依赖真实数据库。
 */
import { describe, expect, test } from 'bun:test'
import {
  type CommentAuthorRow,
  withEmailOnlyForSelf,
} from '../src/modules/comments/author-email'

const alice: CommentAuthorRow = {
  id: 'u_alice',
  name: 'alice',
  email: 'alice@example.com',
  image: 'https://example.com/alice.png',
}

const bob: CommentAuthorRow = {
  id: 'u_bob',
  name: 'bob',
  email: 'bob@example.com',
  image: 'https://example.com/bob.png',
}

/** 已知作者必存在（leftJoin 落空不在本测试范围），取裁剪结果并收窄类型。 */
function shown(author: CommentAuthorRow, viewerUserId?: string | null) {
  const out = withEmailOnlyForSelf(author, viewerUserId)
  if (!out) throw new Error('expected author to exist')
  return out
}

describe('withEmailOnlyForSelf', () => {
  test('未登录访客（viewer 为 null）拿不到 email 键', () => {
    const out = shown(alice, null)
    expect('email' in out).toBe(false)
    expect(out.name).toBe('alice')
    expect(out.image).toBe(alice.image)
    expect(JSON.stringify(out)).not.toContain('alice@example.com')
  })

  test('以他人身份登录同样拿不到 email 键', () => {
    const out = shown(alice, bob.id)
    expect('email' in out).toBe(false)
    expect(JSON.stringify(out)).not.toContain('alice@example.com')
  })

  test('作者本人能看到自己的邮箱', () => {
    const out = shown(alice, alice.id)
    expect('email' in out).toBe(true)
    expect(out.email).toBe('alice@example.com')
  })

  test('viewerUserId 缺省按未登录处理', () => {
    expect('email' in shown(alice)).toBe(false)
    expect('email' in shown(alice, undefined)).toBe(false)
  })

  test('无作者行（删号用户 leftJoin 落空）返回 null', () => {
    expect(withEmailOnlyForSelf(null, alice.id)).toBeNull()
    expect(withEmailOnlyForSelf(undefined, alice.id)).toBeNull()
  })

  test('裁剪不修改查出的原始行对象', () => {
    shown(alice, bob.id)
    expect(alice.email).toBe('alice@example.com')
  })

  test('回复场景里 reUser 与 user 走同一规则', () => {
    // 与 getComments 的组合方式一致：回复的 user、reUser 都过同一裁剪。
    const reply = {
      user: withEmailOnlyForSelf(bob, alice.id),
      reUser: withEmailOnlyForSelf(alice, alice.id),
    }
    expect(reply.user).not.toBeNull()
    expect(reply.reUser).not.toBeNull()
    expect('email' in reply.user!).toBe(false)
    expect('email' in reply.reUser!).toBe(true)
    expect(reply.reUser?.email).toBe('alice@example.com')
  })
})
