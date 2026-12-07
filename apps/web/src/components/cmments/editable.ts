/**
 * 评论编辑窗口：用户本人发表的评论在 12 小时内可编辑 / 可删除。
 *
 * 这里只是「要不要显示按钮」的前端判定，真正的强校验在 API：非 admin 必须
 * 是作者本人且 createdAt 距今 ≤ 12 小时，否则 API 直接 403。因此本模块可以
 * 完全独立于 API 的改动先落地，时间窗口的两端（这里与 API）必须保持一致。
 */
export const COMMENT_EDIT_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * 判断一条评论当前是否可以编辑 / 删除。
 *
 * @param comment      至少包含作者 id 与创建时间（ISO 字符串或 Date 均可）
 * @param currentUserId 当前登录用户 id；未登录传 null / undefined
 * @param now          当前时间戳，便于测试注入
 */
export function isCommentEditable(
	comment: { userId?: string | null; createdAt: string | Date },
	currentUserId?: string | null,
	now = Date.now(),
): boolean {
	if (!currentUserId || !comment.userId) return false;
	if (comment.userId !== currentUserId) return false;
	const created = new Date(comment.createdAt).getTime();
	if (Number.isNaN(created)) return false;
	return now - created <= COMMENT_EDIT_WINDOW_MS;
}
