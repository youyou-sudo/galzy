/**
 * 相对时间（「3 分钟前」）。
 *
 * 抽出一份共用：帖子卡片、首页最新帖子/最新评论、评论列表与帖子详情页原本各
 * 抄了一份阈值完全相同的实现，改口径时容易漏改。这里只保留一种行为——
 * 传入 null/undefined/非法时间返回「未知」，30 天以上退化成日期。
 *
 * 兼容 string 与 Date 两种形态：API 经 Eden/Elysia 返回的时间戳是 ISO 字符串，
 * 而 SSR 序列化（seroval）或某些内部路径可能给到真正的 Date 对象。
 */
export function formatRelativeTime(
	dateStr: Date | string | null | undefined,
): string {
	if (!dateStr) return "未知";
	const date = dateStr instanceof Date ? dateStr : new Date(dateStr);
	const diff = Date.now() - date.getTime();
	if (Number.isNaN(diff)) return "未知";

	const minutes = Math.floor(diff / 60000);
	const hours = Math.floor(diff / 3600000);
	const days = Math.floor(diff / 86400000);

	if (minutes < 1) return "刚刚";
	if (minutes < 60) return `${minutes} 分钟前`;
	if (hours < 24) return `${hours} 小时前`;
	if (days < 30) return `${days} 天前`;
	return date.toLocaleDateString("zh-CN");
}
