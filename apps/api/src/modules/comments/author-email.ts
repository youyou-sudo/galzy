/**
 * 评论作者信息的邮箱可见性裁剪。
 *
 * 数据库查出的作者行总是带 email，但公开评论接口（getComments）对外返回时
 * 只有作者本人能看到自己的邮箱：他人与未登录访客拿到的作者对象里不应
 * 出现 email 键。本模块只做这一步纯裁剪，方便单测锁死契约。
 */

/** SQL 查出的原始作者行（含 email），公开返回前必须过 withEmailOnlyForSelf。 */
export type CommentAuthorRow = {
  id: string
  name: string
  email: string
  image: string
}

/** 对外返回的作者信息：email 仅作者本人那份才有值，其余不出这个键。 */
export type CommentAuthor = {
  id: string
  name: string
  email?: string | null
  image: string
}

/**
 * 按 viewer 裁剪作者邮箱：仅当作者 id === viewerUserId 时保留 email，
 * 其余情况返回不含 email 键的对象，保证 `'email' in author === false`
 * 且 JSON 序列化结果不带该字段。原始行对象不被修改。
 */
export function withEmailOnlyForSelf(
  author: CommentAuthorRow | null | undefined,
  viewerUserId?: string | null,
): CommentAuthor | null {
  if (!author) return null
  if (viewerUserId != null && author.id === viewerUserId) {
    return author
  }
  return { id: author.id, name: author.name, image: author.image }
}
