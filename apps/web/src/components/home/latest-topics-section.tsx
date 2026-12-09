import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import {
	SectionHeader,
	sectionActionClass,
} from "@web/components/shared/section-header";
import { Avatar, AvatarFallback, AvatarImage } from "@web/components/ui/avatar";
import { Card, CardContent } from "@web/components/ui/card";
import { Skeleton } from "@web/components/ui/skeleton";
import { formatRelativeTime } from "@web/lib/format-relative-time";
import { Link } from "@web/lib/nav";
import { getTopics } from "@web/server/topics";
import { r18Store } from "@web/stores/r18Store";
import { FileText, MessageSquare } from "lucide-react";

/** 首页只取 6 条：与「最新评论」卡同一屏高，两列并排时上下不齐得太明显。 */
const LATEST_TOPICS_LIMIT = 6;

// 骨架行数与真实行数一致
const TOPIC_SKELETON_KEYS = Array.from(
	{ length: LATEST_TOPICS_LIMIT },
	(_, index) => `latest-topic-skeleton-${index}`,
);

type LatestTopicsData = NonNullable<Awaited<ReturnType<typeof getTopics>>>;
type LatestTopic = LatestTopicsData["topics"][number];

export function LatestTopicsSectionHeader() {
	return (
		<SectionHeader
			icon={FileText}
			title="最新帖子"
			action={
				<Link
					to="/topics"
					search={{ page: 1 }}
					className={sectionActionClass}
				>
					更多帖子 →
				</Link>
			}
		/>
	);
}

/**
 * 首页「最新帖子」：一行一条的紧凑行，不复用 TopicCard。
 *
 * TopicCard 是列表页的整卡（头像行 + 标题 + 两行摘要 + 互动数，一两百像素高），
 * 首页这里要跟「最新评论」并排、一屏塞 6 条，所以只保留「头像 + 标题 + 昵称/时间」。
 * 代价是首页这一栏没有 TopicCard 的 view-transition 配对；首页不是列表页，
 * 共享元素过渡本来就是列表 → 详情那一段的收益，这里不补。
 */
export function LatestTopicsSection() {
	const showR18 = useSelector(r18Store, (s) => s.showR18);
	// 与其它首页区块一致：不用 useSuspenseQuery，SSR 不被这两块数据拖住首字节，
	// 服务端只出「标题行 + 骨架」，数据在客户端补齐。
	const { data: topics, isLoading } = useQuery({
		queryKey: ["homeLatestTopics", showR18],
		queryFn: async () => {
			// publicOnly 跳过会话读取：首页是公共缓存页，不需要「自己的隐藏帖」
			const res = await getTopics({
				data: { page: 1, limit: LATEST_TOPICS_LIMIT, publicOnly: true },
			});
			return res?.topics ?? [];
		},
		staleTime: 5 * 60_000,
	});

	if (isLoading) return <LatestTopicsSectionSkeleton />;

	if (!topics || topics.length === 0) return null;

	return (
		<Card>
			<CardContent>
				<LatestTopicsSectionHeader />
				<div className="flex flex-col gap-0.5">
					{topics.map((topic) => (
						<LatestTopicRow key={topic.id} topic={topic} />
					))}
				</div>
			</CardContent>
		</Card>
	);
}

function LatestTopicRow({ topic }: { topic: LatestTopic }) {
	return (
		<Link
			to="/topics/:topicId"
			params={{ topicId: String(topic.id) }}
			className="group flex gap-2.5 items-center rounded-lg px-2 py-2 outline-none transition-colors duration-200 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60"
		>
			<Avatar className="shrink-0 size-5">
				<AvatarImage src={topic.user?.image || ""} alt={topic.user?.name} />
				<AvatarFallback className="text-[10px] text-muted-foreground bg-muted">
					{topic.user?.name?.slice(0, 2).toUpperCase()}
				</AvatarFallback>
			</Avatar>
			<div className="flex-1 min-w-0">
				<h3 className="text-sm font-medium truncate text-foreground transition-colors duration-200 group-hover:text-primary">
					{topic.title}
				</h3>
				<div className="flex gap-2 items-center mt-0.5 text-xs tabular-nums text-muted-foreground">
					<span className="truncate">{topic.user?.name}</span>
					<span className="shrink-0">
						{formatRelativeTime(topic.createdAt)}
					</span>
					<span className="flex shrink-0 gap-1 items-center">
						<MessageSquare className="size-3" aria-hidden="true" />
						<span>{topic.replyCount ?? 0}</span>
					</span>
				</div>
			</div>
		</Link>
	);
}

// 标题行始终是真实 HTML，只有行内容出加载态
export function LatestTopicsSectionSkeleton() {
	return (
		<Card>
			<CardContent>
				<LatestTopicsSectionHeader />
				<div className="flex flex-col gap-0.5">
					{TOPIC_SKELETON_KEYS.map((key) => (
						<div key={key} className="flex gap-2.5 items-center px-2 py-2">
							<Skeleton className="shrink-0 size-5 rounded-full" />
							<div className="flex-1 min-w-0">
								<Skeleton className="h-3.5 w-4/5" />
								<Skeleton className="mt-1 h-3 w-1/3" />
							</div>
						</div>
					))}
				</div>
			</CardContent>
		</Card>
	);
}
