/**
 * 搜索关键词归一。
 *
 * Meilisearch 的 `q` 是自由文本（只有 filter 表达式才需要语法转义），但旧实现把
 * `+ - * / = < > ! & | % ^ $ # @ ~ ? : ; ' " , ( ) [ ] { } \` 全部删掉，
 * 把 `9-nine`、`Fate/stay night`、`K-ON!`、`v1.0` 这类标题直接搜坏。
 *
 * 不过 Meilisearch v1.8+ 把词首的 `-`（查询开头或空白后紧跟非空白字符）解析为
 * 否定算子（排除包含该词/短语的文档），这会导致 `亚托莉 -我挚爱的时光-`、
 * `ATRI -My Dear Moments-`、`CLANNAD -After Story-` 等带副标题连字符的游戏标题
 * 把自身从结果中排除掉。
 *
 * 因此这里做空白归一并仅剥离会触发否定算子的词首 `-`，保留词内连字符与其它符号。
 */
export function normalizeSearchQuery(q?: string | null): string {
  return (q ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|\s)-+(?=\S)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
