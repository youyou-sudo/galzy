import { describe, expect, test } from 'bun:test'
import { acquireIdempotentKey, isRedisEnabled } from '../src/libs/redis/kv'

describe('V3: idempotent key when Redis disabled', () => {
  test('second submit of same key is rejected within ttl', async () => {
    if (isRedisEnabled) return // production path uses Redis; this test targets the disabled fallback
    const key = 'test:idem:' + Date.now()
    expect(await acquireIdempotentKey(key, 60)).toBe(true)
    expect(await acquireIdempotentKey(key, 60)).toBe(false)
    expect(await acquireIdempotentKey(key + ':other', 60)).toBe(true)
  })
})
