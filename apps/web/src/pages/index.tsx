import { Await, defer, defineRoute, useAsyncError } from "@teyik0/furin";
import { CollectionsSection } from "@web/components/home/collections-section";
import { HomeHero } from "@web/components/home/home-hero";
import { HomePagePending } from "@web/components/home/home-page-pending";
import {
	HotGamesSection,
	HotGamesSectionSkeleton,
} from "@web/components/home/hot-games-section";
import {
	HotTagsSection,
	HotTagsSectionSkeleton,
} from "@web/components/home/hot-tags-section";
import { LatestActivitySection } from "@web/components/home/latest-activity-section";
import SearchInput from "@web/components/home/search/Search";
import { seoTemplate } from "@web/config/seoTemplate";
import { useIdlePreload } from "@web/hooks/use-idle-preload";
import { useSeedQueries } from "@web/lib/query-seed";
import { seoMeta } from "@web/lib/seo";
import { getCritical } from "@web/server/game";

type Rankings = Awaited<ReturnType<typeof getCritical>>;

export const route = defineRoute("/")
	.config({ mode: "ssr" })
	.loader(() => {
		// R18 visibility lives in a client store; the server always renders the
		// safe variant and the client refetches with its own flag (same as before).
		const showR18 = false;
		// 榜单是首页最慢的两路数据：defer 让 Hero / 搜索 / 合集 / 动态先出壳，
		// 热门标签与热游在后续 chunk 补齐（首屏与站内切页都是同一份字段）。
		// getCritical 内部把两路 API 失败都收成 null；两路都拿不到时让 deferred
		// promise 拒绝，由 <Await errorElement> 局部提示，而不是静默消失。
		const rankings = getCritical({ data: { showR18 } }).then((result) => {
			if (result.game === null && result.tag === null) {
				throw new Error("热门榜单接口暂不可用");
			}
			return result;
		});
		return defer({ rankings, showR18 });
	})
	.head(() =>
		seoMeta({
			title: seoTemplate.title,
			description: seoTemplate.description,
			path: "/",
		}),
	)
	// 站内切页超过 200ms 才出骨架，出后至少停留 300ms；首屏文档请求不渲染它。
	.pending(HomePagePending, { ms: 200, minMs: 300 })
	.page(({ rankings, showR18 }) => (
		<HomePage rankings={rankings} showR18={showR18} />
	));

function HomePage({
	rankings,
	showR18,
}: {
	rankings: Promise<Rankings>;
	showR18: boolean;
}) {
	// 空闲时只预取首页最常点的两个列表入口（更多游戏 / 更多合集）；
	// 标签、会社、热门分类页交给点击，不占用空闲预取预算。
	// 之前 5 条一起预取，实测会把浏览器同源连接占满，反而拖慢首屏交互。
	useIdlePreload([
		(router) => {
			void router.prefetch({
				to: "/games",
				search: { sortBy: "hot", order: "desc" },
			});
		},
		(router) => {
			void router.prefetch({ to: "/collections", search: { page: 1 } });
		},
	]);

	return (
		<>
			<HomeHero />
			<div className="px-1 mx-auto mt-4 mb-6 w-full max-w-2xl">
				<SearchInput />
			</div>
			<Await
				resolve={rankings}
				fallback={<HomeRankingsFallback />}
				errorElement={<HomeRankingsError />}
			>
				{(resolved) => <HomeRankings rankings={resolved} showR18={showR18} />}
			</Await>
			<CollectionsSection />
			<LatestActivitySection />
		</>
	);
}

/** 榜单解析后的内容：把热门列表播种进查询缓存，切 R18 时由组件自行补拉。 */
function HomeRankings({
	rankings,
	showR18,
}: {
	rankings: Rankings;
	showR18: boolean;
}) {
	useSeedQueries([[["hotGames", showR18], rankings.game]] as never);
	return (
		<>
			<HotTagsSection tags={rankings.tag} />
			<HotGamesSection games={rankings.game} />
		</>
	);
}

/** 榜单未到时保持与首页区块同构的骨架外壳。 */
function HomeRankingsFallback() {
	return (
		<>
			<HotTagsSectionSkeleton />
			<HotGamesSectionSkeleton />
		</>
	);
}

/** 延迟字段失败只影响榜单两栏，Hero / 搜索 / 合集 / 动态照常渲染。 */
function HomeRankingsError() {
	const error = useAsyncError();
	const detail = error instanceof Error ? error.message : null;
	return (
		<section
			role="alert"
			className="mb-8 rounded-xl border border-dashed p-6 text-sm text-muted-foreground"
		>
			<p className="font-medium text-foreground">热门榜单暂时加载失败</p>
			<p className="mt-1">页面其它内容不受影响，请稍后刷新重试。</p>
			{detail ? <p className="mt-1 text-xs">{detail}</p> : null}
		</section>
	);
}
