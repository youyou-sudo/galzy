import { rehype } from 'rehype'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'

/**
 * 富文本（TipTap 输出的 HTML）入库前的服务端净化。
 *
 * 帖子正文渲染走 dangerouslySetInnerHTML，不能信任编辑器输出，
 * 这里基于 rehype-sanitize 的默认 allowlist，并额外收紧：
 * - 保留默认 `*` 属性（alt/width/height 等），额外放行 className
 * - img 仅允许 http/https src（默认 schema 已如此）
 * - 清除所有 style 属性（allowlist 中不包含即被丢弃，防止 CSS 注入）
 * - a 标签强制 rel/target，防 tabnabbing
 * - 补上 TipTap Underline 输出用的 `<u>` 标签
 * - 默认 schema 已拒绝 script/iframe/on* 事件属性
 */
const defaultAttrs = defaultSchema.attributes ?? {}
const defaultTags = defaultSchema.tagNames ?? []

const schema = {
  ...defaultSchema,
  attributes: {
    ...defaultAttrs,
    '*': [...(defaultAttrs['*'] ?? []), 'className'],
    a: [
      ...(defaultAttrs.a ?? []),
      ['rel', 'noopener noreferrer'],
      ['target', '_blank'],
    ],
    img: [...(defaultAttrs.img ?? [])],
  },
  tagNames: [...defaultTags, 'u'],
  // style 属性整体移除（allowlist 中不包含即被丢弃）
  // strip: ['script', 'style'] 由默认 schema 处理
} satisfies NonNullable<Parameters<typeof rehypeSanitize>[0]>

export function sanitizeHtml(html: string): string {
  const file = rehype()
    .data('settings', { fragment: true })
    .use(rehypeSanitize, schema)
    .processSync(html)
  return String(file)
}

/** 从 HTML 中剥离标签，得到纯文本（用于列表摘要 / 前端 meta description） */
export function stripHtml(html: string): string {
  return (
    html
      .replace(/<style[\s\S]*?<\/style\s*>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script\s*>/gi, ' ')
      // 未闭合的 style/script 整段丢弃到结尾：列表摘要按原始 HTML 截断时，
      // 截断点可能落在 style/script 内部，只剥开标签会把 CSS/JS 文本漏进预览
      .replace(/<(?:style|script)\b[\s\S]*$/i, ' ')
      // 图片不进纯文本预览：整标签替换为占位，src/class 等属性一律不暴露；
      // 属性值里可能带 >（如 alt="a>b"），按引号配对匹配才不会在半截断处漏判
      .replace(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, ' [图片] ')
      .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ')
      // 截断在标签中途的残片（没有闭合的 >）：列表摘要在 DB 里先对原始 HTML
      // 做 substring(content, 1, 400) 再剥标签，截断点切进 <img ... src="https://…
      // 中间时上面的正则都匹配不到，残片会原样漏进预览——从最后一个疑似标签
      // 起点到结尾整段剥掉（普通文本里的 < 后不是字母的保持不动）
      .replace(/<\/?[a-zA-Z!][^<]*$/, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
  )
}
