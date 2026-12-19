import { describe, expect, test } from 'bun:test'
import { buildRestEmbedders, DEFAULT_EMBEDDER_NAME } from './embedders'

const input = {
  url: 'https://example.com/v1/embeddings',
  embeddingApiKey: 'sk-test',
  model: 'text-embedding-3-small',
  documentTemplateMaxBytes: 1024,
  documentTemplate: '{{doc.title}}',
}

describe('buildRestEmbedders', () => {
  test('嵌入器名是 default 而非多包一层的 body', () => {
    const embedders = buildRestEmbedders(input)
    expect(Object.keys(embedders ?? {})).toEqual([DEFAULT_EMBEDDER_NAME])
    expect(DEFAULT_EMBEDDER_NAME).toBe('default')
    expect(embedders).not.toHaveProperty('body')
  })

  test('配置结构与 Meilisearch REST embedder 一致', () => {
    expect(buildRestEmbedders(input)).toEqual({
      default: {
        source: 'rest',
        url: input.url,
        headers: { Authorization: input.embeddingApiKey },
        request: { model: input.model, input: ['{{text}}', '{{..}}'] },
        documentTemplateMaxBytes: input.documentTemplateMaxBytes,
        response: { data: [{ embedding: '{{embedding}}' }, '{{..}}'] },
        documentTemplate: input.documentTemplate,
      },
    })
  })

  test('文档模板为空/未传时省略该字段回落 Meilisearch 默认值', () => {
    const { documentTemplate: _omit, ...withoutTemplate } = input
    const empty = buildRestEmbedders({ ...input, documentTemplate: '' })
    const omitted = buildRestEmbedders(withoutTemplate)
    expect(empty?.default).not.toHaveProperty('documentTemplate')
    expect(omitted?.default).not.toHaveProperty('documentTemplate')
  })

  test('可指定其它嵌入器名', () => {
    expect(Object.keys(buildRestEmbedders(input, 'custom') ?? {})).toEqual([
      'custom',
    ])
  })
})
