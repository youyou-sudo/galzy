import { describe, expect, test } from 'bun:test'
import { normalizeWork } from '../src/libs/kungal-api/normalize'
import type { KungalWorkItem } from '../src/libs/kungal-api/types'

describe('normalizeWork titles', () => {
  test('合并 localized 与详情 titles，保留同语言多标题与别名并去重', () => {
    const item: KungalWorkItem = {
      id: '5239',
      display_name: 'メイド教育',
      olang: 'ja',
      localized: {
        en: { value: 'Maid Kyouiku', is_machine: false },
        ja: { value: 'メイド教育', is_machine: false },
        'zh-Hans': { value: '女仆教育', is_machine: false },
        'zh-Hant': { value: '女僕教育', is_machine: false },
      },
      titles: [
        {
          lang: 'en',
          title: 'Maid Kyouiku',
          latin: null,
          title_kind: 'official',
          is_machine: false,
        },
        {
          lang: 'ja',
          title: 'メイド教育',
          latin: 'Maid Kyouiku',
          title_kind: 'official',
          is_machine: false,
        },
        {
          lang: 'ja',
          title: 'メイド教育ー没落貴族・瑠璃川椿とメイドたちー',
          latin:
            'Maid Kyouiku -Botsuraku Kizoku Rurikawa Tsubaki to Maid-tachi-',
          title_kind: 'official',
          is_machine: false,
        },
        {
          lang: 'zh-Hans',
          title: '女仆教育',
          latin: null,
          title_kind: 'official',
          is_machine: false,
        },
        {
          lang: 'zh-Hant',
          title: '女僕教育',
          latin: null,
          title_kind: 'official',
          is_machine: false,
        },
        {
          lang: 'en',
          title:
            'Maid Kyouiku -Botsuraku Kizoku Rurikawa Tsubaki to Maid-tachi-',
          latin: null,
          title_kind: 'alias',
          is_machine: false,
        },
        {
          lang: 'zh-Hans',
          title: '女仆教育 -没落贵族 瑠璃川椿与女仆们',
          latin: null,
          title_kind: 'alias',
          is_machine: false,
        },
      ],
      refs: [{ source: 'vndb', external_id: 'v60096' }],
    }

    const { work, titles } = normalizeWork(item, 'v60096')

    expect(work.vndbId).toBe('v60096')
    expect(titles).toHaveLength(7)

    // localized 主标题排在前面，且复用详情里的 latin / official
    expect(titles.slice(0, 4).map((t) => `${t.lang}:${t.title}`)).toEqual([
      'en:Maid Kyouiku',
      'ja:メイド教育',
      'zh-Hans:女仆教育',
      'zh-Hant:女僕教育',
    ])

    const jaMain = titles.find(
      (t) => t.lang === 'ja' && t.title === 'メイド教育',
    )
    expect(jaMain).toMatchObject({
      official: true,
      main: true,
      latin: 'Maid Kyouiku',
    })

    // 详情里的第二条 official 标题排在 alias 之前
    const rest = titles.slice(4)
    expect(rest.map((t) => `${t.lang}:${t.official}:${t.title}`)).toEqual([
      'ja:true:メイド教育ー没落貴族・瑠璃川椿とメイドたちー',
      'en:false:Maid Kyouiku -Botsuraku Kizoku Rurikawa Tsubaki to Maid-tachi-',
      'zh-Hans:false:女仆教育 -没落贵族 瑠璃川椿与女仆们',
    ])
    expect(rest[0]?.latin).toBe(
      'Maid Kyouiku -Botsuraku Kizoku Rurikawa Tsubaki to Maid-tachi-',
    )
    expect(titles.filter((t) => t.main)).toHaveLength(1)
  })

  test('详情 titles 缺失时回退到 localized', () => {
    const item: KungalWorkItem = {
      id: '100',
      display_name: 'テスト作品',
      olang: 'ja',
      localized: {
        ja: { value: 'テスト作品', is_machine: false },
        'zh-Hans': { value: '测试作品', is_machine: true },
      },
    }

    const { titles } = normalizeWork(item, null)
    expect(titles).toEqual([
      {
        workId: '100',
        lang: 'ja',
        official: true,
        title: 'テスト作品',
        latin: null,
        main: true,
      },
      {
        workId: '100',
        lang: 'zh-Hans',
        official: false,
        title: '测试作品',
        latin: null,
        main: false,
      },
    ])
  })

  test('localized 与 titles 均未覆盖主名时兜底 display_name 与 latin', () => {
    const item: KungalWorkItem = {
      id: '200',
      display_name: '原題テスト',
      latin: 'Gendai Test',
      olang: 'ja',
      localized: {
        'zh-Hans': { value: '中文译名', is_machine: false },
      },
      titles: [],
    }

    const { titles } = normalizeWork(item, null)
    expect(titles).toEqual([
      {
        workId: '200',
        lang: 'zh-Hans',
        official: true,
        title: '中文译名',
        latin: null,
        main: false,
      },
      {
        workId: '200',
        lang: 'ja',
        official: true,
        title: '原題テスト',
        latin: 'Gendai Test',
        main: true,
      },
    ])
  })
})
