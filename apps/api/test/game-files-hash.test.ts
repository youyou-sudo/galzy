import { describe, expect, test } from 'bun:test'
import {
  buildHashedGameFiles,
  computeSingleFileHash,
  formatFileSize,
  normalizeIndexedGameFiles,
} from '../src/modules/cron/game-files'

describe('Meilisearch 游戏文件列表哈希与唯一化', () => {
  test('相同路径与大小的文件按哈希去重，并稳定排序', () => {
    const res = buildHashedGameFiles([
      {
        path: '/Games/[vndb-v17]/b.7z',
        name: 'b.7z',
        size: 2048,
        relativePath: 'b.7z',
      },
      {
        path: '/Games/[vndb-v17]/a.7z',
        name: 'a.7z',
        size: 1024,
        relativePath: 'a.7z',
      },
      {
        path: '/Games/[vndb-v17]/a.7z',
        name: 'a.7z',
        size: 1024,
        relativePath: 'a.7z',
      },
    ])

    expect(res.files).toHaveLength(2)
    expect(res.files.map((f) => f.name)).toEqual(['a.7z', 'b.7z'])
    expect(res.files[0].hash).toBe(
      computeSingleFileHash('/Games/[vndb-v17]/a.7z', 1024),
    )
    expect(res.files_hash.length).toBe(32)
  })

  test('文件列表增删改或大小变化时整体列表哈希必然变化', () => {
    const base = buildHashedGameFiles([
      { path: '/Games/v1/game.7z', name: 'game.7z', size: 1000 },
    ])
    const sameDifferentOrder = buildHashedGameFiles([
      { path: '/Games/v1/game.7z', name: 'game.7z', size: 1000 },
    ])
    const resized = buildHashedGameFiles([
      { path: '/Games/v1/game.7z', name: 'game.7z', size: 2000 },
    ])
    const added = buildHashedGameFiles([
      { path: '/Games/v1/game.7z', name: 'game.7z', size: 1000 },
      { path: '/Games/v1/patch.zip', name: 'patch.zip', size: 500 },
    ])

    expect(base.files_hash).toBe(sameDifferentOrder.files_hash)
    expect(base.files_hash).not.toBe(resized.files_hash)
    expect(base.files_hash).not.toBe(added.files_hash)
  })

  test('空文件列表返回空哈希与空数组', () => {
    const res = buildHashedGameFiles([])
    expect(res.files).toEqual([])
    expect(res.files_hash).toBe('')
  })

  test('normalizeIndexedGameFiles 能兼容缺失 hash/sizeText 的旧结构并丢弃坏项', () => {
    const items = normalizeIndexedGameFiles([
      null,
      { path: '', name: 'bad.7z', size: 10 },
      { path: '/Games/v1/main.7z', name: 'main.7z', size: 1048576 },
    ])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      path: '/Games/v1/main.7z',
      name: 'main.7z',
      size: 1048576,
      sizeText: formatFileSize(1048576),
      relativePath: 'main.7z',
      hash: computeSingleFileHash('/Games/v1/main.7z', 1048576),
    })
  })
})
