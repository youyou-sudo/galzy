import { describe, expect, test } from 'bun:test'
import { buildDirectoryTreeNodes } from '../src/modules/games/service'

const fmt = (size: number) => `${size}B`

describe('buildDirectoryTreeNodes', () => {
  test('去扩展名同名的 .md 会关联到对应压缩包，且 .md 自身不进入文件树', () => {
    const parent = '/GalZY/序号分类/N/[vndb-v60096]メイド教育'
    const nodes = buildDirectoryTreeNodes(
      parent,
      [
        {
          name: '【补丁】【机翻】【PC】Gemini Neon 翻译补丁.7z',
          size: 132700000,
          is_dir: false,
        },
        {
          name: '【补丁】【机翻】【PC】Gemini Neon 翻译补丁.md',
          size: 753,
          is_dir: false,
        },
        {
          name: '【PC 生肉】【原版】メイド教育.7z',
          size: 4500000000,
          is_dir: false,
        },
      ],
      fmt,
    )

    expect(nodes).toHaveLength(2)
    expect(nodes.some((n) => n.name.endsWith('.md'))).toBe(false)
    expect(nodes[0]?.redame).toBe(
      `${parent}/【补丁】【机翻】【PC】Gemini Neon 翻译补丁.md`,
    )
    expect(nodes[1]?.redame).toBeUndefined()
  })

  test('完整文件名 .7z.md 优先于去扩展名 .md，且忽略 .MD 大小写', () => {
    const parent = '/GalZY/test'
    const nodes = buildDirectoryTreeNodes(
      parent,
      [
        { name: 'patch.7z', size: 100, is_dir: false },
        { name: 'patch.zip', size: 100, is_dir: false },
        { name: 'patch.7z.md', size: 10, is_dir: false },
        { name: 'patch.MD', size: 10, is_dir: false },
      ],
      fmt,
    )

    expect(nodes.find((n) => n.name === 'patch.7z')?.redame).toBe(
      `${parent}/patch.7z.md`,
    )
    expect(nodes.find((n) => n.name === 'patch.zip')?.redame).toBe(
      `${parent}/patch.MD`,
    )
  })

  test('分卷压缩包（.7z.001 / .part1.rar）能匹配整包名或去扩展名 .md', () => {
    const parent = '/GalZY/split'
    const nodes = buildDirectoryTreeNodes(
      parent,
      [
        { name: 'A.7z.001', size: 100, is_dir: false },
        { name: 'A.7z.002', size: 100, is_dir: false },
        { name: 'A.md', size: 10, is_dir: false },
        { name: 'B.part1.rar', size: 100, is_dir: false },
        { name: 'B.rar.md', size: 10, is_dir: false },
        { name: 'C.part1.rar', size: 100, is_dir: false },
        { name: 'C.md', size: 10, is_dir: false },
      ],
      fmt,
    )

    expect(nodes.find((n) => n.name === 'A.7z.001')?.redame).toBe(
      `${parent}/A.md`,
    )
    expect(nodes.find((n) => n.name === 'B.part1.rar')?.redame).toBe(
      `${parent}/B.rar.md`,
    )
    expect(nodes.find((n) => n.name === 'C.part1.rar')?.redame).toBe(
      `${parent}/C.md`,
    )
  })
})
