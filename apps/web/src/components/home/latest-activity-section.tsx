import {
	LatestCommentsSection,
	LatestCommentsSectionSkeleton,
} from "@web/components/home/latest-comments-section";
import {
	LatestTopicsSection,
	LatestTopicsSectionSkeleton,
} from "@web/components/home/latest-topics-section";

/**
 * 首页底部的「最新帖子 / 最新评论」双栏。
 *
 * 两块数据彼此独立（各自的 useQuery / 骨架 / 空态），这里只负责栅格：
 * md 以上左右并排，md 以下堆叠；外层 section 的 mb-8 与其它区块保持一致。
 * 某一栏没有数据时它自己返回 null，栅格里就只剩另一栏。
 */
export function LatestActivitySection() {
	return (
		<section className="mb-8">
			<div className="grid gap-4 md:grid-cols-2">
				<LatestTopicsSection />
				<LatestCommentsSection />
			</div>
		</section>
	);
}

/** pending 态：标题行是真实 HTML，只有行内容出骨架 */
export function LatestActivitySectionSkeleton() {
	return (
		<section className="mb-8">
			<div className="grid gap-4 md:grid-cols-2">
				<LatestTopicsSectionSkeleton />
				<LatestCommentsSectionSkeleton />
			</div>
		</section>
	);
}
