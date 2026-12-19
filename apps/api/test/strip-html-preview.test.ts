#!/usr/bin/env bun
/**
 * 论坛列表预览回归测试（stripHtml）。
 *
 * 线上症状（本文件锁死的行为）：帖子列表预览摘要里裸露原始 HTML，
 * 如「…省一点钱哦 ~ <img class="rounded-md" src="https://object.…/content/…」。
 *
 * 根因：topics/service.ts 在 DB 里先 substring(content, 1, 400) 对**原始 HTML**
 * 截断、再 stripHtml 剥标签。截断点切进 <img …> 标签中途时，残片没有闭合的
 * '>'，旧实现 /<[^>]+>/g 匹配不到，于是整段标签文本（含 src URL）漏进预览。
 * stripHtml 必须对完整标签与截断残片都成立，且图片不暴露任何属性。
 */
import { describe, expect, test } from 'bun:test'
import { stripHtml } from '../src/libs/sanitize'

const IMG_SRC =
  'https://object.potato-server-but-fast-enough.top/content/0afNz9X4RYc8kh7rnXYZ'
const IMG_TAG = `<img class="rounded-md" src="${IMG_SRC}">`

/** 断言预览里没有任何标签残片泄漏。 */
function expectNoHtmlLeak(preview: string) {
  expect(preview).not.toContain('<img')
  expect(preview).not.toContain('<')
  expect(preview).not.toContain('src=')
  expect(preview).not.toContain('class=')
  expect(preview).not.toContain(IMG_SRC)
  expect(preview).not.toContain('object.potato-server-but-fast-enough.top')
}

describe('stripHtml 列表预览', () => {
  test('完整 img 标签被替换为占位，不暴露 src/class', () => {
    const body = `<p>如果大家要去 dlsite 购买正版，可以先领取这个优惠券再买xxx 可以给大家省一点钱哦 ~</p>${IMG_TAG}<p>买完记得回来</p>`
    const preview = stripHtml(body)
    expectNoHtmlLeak(preview)
    expect(preview).toContain('如果大家要去 dlsite 购买正版，可以先领取这个优惠券再买xxx')
    expect(preview).toContain('可以给大家省一点钱哦 ~')
    expect(preview).toContain('买完记得回来')
    expect(preview).toContain('[图片]')
  })

  test('摘要截断在 img 标签中途时，残片不漏进预览（线上复现）', () => {
    const body =
      '<p>如果大家要去 dlsite 购买正版，可以先领取这个优惠券再买xxx 可以给大家省一点钱哦 ~</p><p>' +
      '字'.repeat(300) +
      `</p>${IMG_TAG}`
    // 与 topics 列表一致：先按原始 HTML 的前 400 字截断，再 stripHtml
    const truncated = body.slice(0, 400)
    expect(truncated).toContain('<img')
    expect(truncated.endsWith('>')).toBe(false)

    const preview = stripHtml(truncated)
    expectNoHtmlLeak(preview)
    expect(preview).toContain('省一点钱哦 ~')
    // 截断发生在 img 处时不应凭空多出 [图片] 占位
    expect(preview).not.toContain('[图片]')
  })

  test('截断在普通标签中途（未闭合的 <p / <a）时残片被剥掉', () => {
    const preview = stripHtml('<p>正文开始<a href="https://example.com/very/long/url')
    expectNoHtmlLeak(preview)
    expect(preview).not.toContain('example.com')
    expect(preview).toContain('正文开始')
  })

  test('属性值里的 > 不会把标签剥一半', () => {
    const preview = stripHtml(
      `<p>前文</p><img alt="a>b" src="${IMG_SRC}"><p>后文</p>`,
    )
    expectNoHtmlLeak(preview)
    expect(preview).toContain('前文')
    expect(preview).toContain('后文')
    expect(preview).toContain('[图片]')
  })

  test('未闭合的 style/script 内容不进预览', () => {
    const stylePreview = stripHtml('<p>正文</p><style>.x{color:red}正文之外的样式')
    expect(stylePreview).toBe('正文')
    const scriptPreview = stripHtml('<p>正文</p><script>alert(1)')
    expect(scriptPreview).toBe('正文')
  })

  test('已闭合的 style/script 内容保持剥除（原有行为不变）', () => {
    expect(stripHtml('<style>.x{}</style><p>保留</p><script>y()</script>尾')).toBe(
      '保留 尾',
    )
  })

  test('普通文本与实体解码保持完整', () => {
    expect(stripHtml('<p>a &amp; b&nbsp;&lt;标签&gt;</p>')).toBe('a & b <标签>')
    expect(stripHtml('纯文本没有标签')).toBe('纯文本没有标签')
    expect(stripHtml('价格 < 100 元，不算标签')).toBe('价格 < 100 元，不算标签')
  })

  test('img 自闭合与大写写法同样被占位替换', () => {
    const preview = stripHtml(`<p>图前</p><IMG SRC="${IMG_SRC}" /><p>图后</p>`)
    expectNoHtmlLeak(preview)
    expect(preview).toContain('[图片]')
    expect(preview).toBe('图前 [图片] 图后')
  })
})
