import { describe, expect, test } from 'bun:test'
import { normalizeSearchQuery } from '../src/libs/search-query'

describe('normalizeSearchQuery', () => {
  test('剥离会触发 Meilisearch 否定算子的词首连字符，修复带副标题破折号的标题搜索', () => {
    expect(normalizeSearchQuery('亚托莉 -我挚爱的时光-')).toBe(
      '亚托莉 我挚爱的时光-',
    )
    expect(normalizeSearchQuery('ATRI -My Dear Moments-')).toBe(
      'ATRI My Dear Moments-',
    )
    expect(normalizeSearchQuery('CLANNAD -After Story-')).toBe(
      'CLANNAD After Story-',
    )
    expect(normalizeSearchQuery('-我挚爱的时光-')).toBe('我挚爱的时光-')
    expect(normalizeSearchQuery('亚托莉 --我挚爱的时光--')).toBe(
      '亚托莉 我挚爱的时光--',
    )
    expect(normalizeSearchQuery('亚托莉 -"我挚爱的时光"')).toBe(
      '亚托莉 "我挚爱的时光"',
    )
  })

  test('保留词内连字符与其他合法标题符号', () => {
    expect(normalizeSearchQuery('9-nine-')).toBe('9-nine-')
    expect(normalizeSearchQuery('K-ON!')).toBe('K-ON!')
    expect(normalizeSearchQuery('Fate/stay night')).toBe('Fate/stay night')
    expect(normalizeSearchQuery('v1.0')).toBe('v1.0')
    expect(normalizeSearchQuery('亚托莉 - 我挚爱的时光 -')).toBe(
      '亚托莉 - 我挚爱的时光 -',
    )
  })

  test('折叠多余空白与全角空格', () => {
    expect(normalizeSearchQuery('  亚托莉\u3000-我挚爱的时光-  \n')).toBe(
      '亚托莉 我挚爱的时光-',
    )
    expect(normalizeSearchQuery(null)).toBe('')
    expect(normalizeSearchQuery(undefined)).toBe('')
  })
})
