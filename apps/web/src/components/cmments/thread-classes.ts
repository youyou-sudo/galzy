/**
 * 评论线程几何类的唯一出口：游戏详情评论区（components/cmments）与论坛帖子
 * 详情（pages/topics/$topicId）都从这里取，避免同一串 class 抄两份之后两处的
 * 缩进与引导线慢慢走偏。
 *
 * 尺寸全部来自 styles.css 的 .comment-thread 一组变量（由 --spacing 派生）：
 *   --comment-avatar       一级头像宽高
 *   --comment-gap          头像与正文的间距
 *   --comment-reply-avatar 二级头像宽高
 *   --comment-rail         引导线中心 = 上级头像中轴
 *   --comment-inset        二级回复正文列 = 上级头像宽 + 间距
 */

/** 线程根：挂 --comment-* 几何变量，评论列表最外层容器使用。 */
export const commentThread = "comment-thread";

/** 一级评论行：头像 + --comment-gap + 正文列（正文列左缘 = --comment-inset）。 */
export const commentPrimaryRow = "flex gap-(--comment-gap)";

/** 一级评论头像：宽高 = --comment-avatar。 */
export const commentPrimaryAvatar = "size-(--comment-avatar)";

/** 二级回复头像：宽高 = --comment-reply-avatar。 */
export const commentReplyAvatar = "size-(--comment-reply-avatar)";

/**
 * 二级回复容器（只给 depth === 0 用）：左内边距缩进到上级正文列，1px 引导线
 * 用 ::before 画在 --comment-rail 上；-translate-x-1/2 让 1px 的线骑在中轴上
 * （13.5–14.5px），而不是从 14px 往右长。
 *
 * 颜色用 bg-border + opacity-60，不用 bg-border/60：Tailwind v4 把 60% 的
 * color-mix 包在「嵌套 @supports { & { … } }」里，伪元素上 Chrome 会把这一支
 * 整条丢弃、回落到不透明的 --border（实测），透明度写在 opacity 上才能和旁边
 * divide-border/60 的分隔线亮度一致，深浅主题都跟随。
 */
export const commentReplyRail =
	"relative mt-3 pl-(--comment-inset) before:absolute before:inset-y-0 before:left-(--comment-rail) before:w-px before:-translate-x-1/2 before:bg-border before:opacity-60";
