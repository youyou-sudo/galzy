import { BBCodeRenderer, getDescriptionPreview } from "@web/components/bbcode";
import {
	GAME_DESCRIPTION_ANCHOR_ID,
	handleGameDescriptionLinkClick,
} from "@web/components/game/game-description";
import { TagsCard } from "@web/components/home/game/tags";
import { formatLooseDate } from "@web/lib";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import type { getGameDetail } from "@web/server/game";
import { producerHeroActions } from "@web/stores/producerHeroStore";
import { Search } from "lucide-react";

type GameData = NonNullable<Awaited<ReturnType<typeof getGameDetail>>>;

/** 元信息标签：与值分列，长列表换行时仍能对齐阅读 */
const metaLabelClass = "shrink-0 pt-0.5 w-8 text-xs text-muted-foreground";
const eyebrowClass = "text-xs font-medium tracking-wide text-muted-foreground";

export function GameInfo({ game, gameId }: { game: GameData; gameId: string }) {
	const description = game?.otherData?.description || game?.vn?.description;
	const descriptionPreview = description
		? getDescriptionPreview(description)
		: null;

	// 先算出过滤结果再决定是否渲染整行：producers 为空数组（kungal-only 条目
	// 常无厂商数据）时，只判断 game?.producers 仍会渲染出「开发」「发行」
	// 两个只有标签没有内容的空行。
	const developers =
		game?.producers
			?.filter((producer) => producer.type === "co")
			.filter((producer) => producer.is_dev === true) ?? [];
	const publishers =
		game?.producers?.filter((producer) => producer.is_pub === true) ?? [];
	// 同一厂商会同时出现在开发/发行两栏：VT 同名快照重复会让浏览器中止
	// 整场过渡（Unexpected duplicate view-transition-name），因此每个 pid
	// 只给首个出现的元素挂名。
	const vtNamedPids = new Set<string>();
	const vtNameFor = (pid: string) => {
		if (vtNamedPids.has(pid)) return undefined;
		vtNamedPids.add(pid);
		return {
			viewTransitionName: `producer-name-${pid}`,
			viewTransitionClass: "producer-name vt-text",
		};
	};

	const released = game?.released_first
		? formatLooseDate(game.released_first)
		: null;

	const renderProducers = (
		list: typeof developers,
		options?: { muteNg?: boolean },
	) =>
		list.map((producer, index) => (
			<span key={producer.id} className="wrap-break-word">
				<Link
					to={"/producer/:pid"}
					params={{ pid: producer.id }}
					preload="viewport"
					onClick={() =>
						producerHeroActions.fromProducer({
							id: producer.id,
							name: producer.name,
						})
					}
				>
					<span
						className={cn(
							"wrap-break-word transition-colors duration-200 hover:underline",
							options?.muteNg && producer.type === "ng"
								? "text-muted-foreground/70"
								: "text-foreground/85 hover:text-primary",
						)}
						style={vtNameFor(producer.id)}
					>
						{producer.name}
					</span>
				</Link>
				{index < list.length - 1 ? "、" : ""}
			</span>
		));

	const hasMeta = !!released || developers.length > 0 || publishers.length > 0;

	return (
		<>
			{hasMeta && (
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 items-baseline mt-3 max-w-4xl text-sm">
					{released && (
						<>
							<dt className={metaLabelClass}>发售</dt>
							<dd className="min-w-0">
								<Link
									to="/search"
									search={{
										startDate: `${released.year}-01-01`,
										endDate: `${released.year}-12-31`,
									}}
									className="group inline-flex gap-1 items-center tabular-nums text-foreground/85 transition-colors duration-200 hover:text-primary"
								>
									{released.year}-{released.formatted}
									<Search
										aria-hidden="true"
										className="size-3 text-muted-foreground transition-colors group-hover:text-primary"
									/>
								</Link>
							</dd>
						</>
					)}

					{developers.length > 0 && (
						<>
							<dt className={metaLabelClass}>开发</dt>
							<dd className="min-w-0">{renderProducers(developers)}</dd>
						</>
					)}

					{publishers.length > 0 && (
						<>
							<dt className={metaLabelClass}>发行</dt>
							<dd className="min-w-0">
								{renderProducers(publishers, { muteNg: true })}
							</dd>
						</>
					)}
				</dl>
			)}

			{description && descriptionPreview && (
				<div className="mt-4 max-w-3xl">
					<div className={eyebrowClass}>游戏简介</div>
					<div className="mt-1 text-[15px] leading-[1.7] text-foreground/85">
						<div className="line-clamp-2 sm:line-clamp-3">
							<BBCodeRenderer inline text={descriptionPreview.text} />
						</div>
						{/* 完整版在「详情」页签的角色列表上方：跳过去并带上锚点，
						    到页后由 GameDescription 用 anchor-scroll 缓慢滚过去。
						    resetScroll={false} 是为了不让 furin 的位置复位盖掉那段慢滚
						    （和 GameTabs 切攻略页签时同一处处理）。 */}
						<Link
							to="/:id/characters"
							params={{ id: gameId }}
							hash={GAME_DESCRIPTION_ANCHOR_ID}
							onClick={handleGameDescriptionLinkClick}
							resetScroll={false}
							className="inline-flex items-center justify-center h-6 px-0 text-xs text-primary underline-offset-4 hover:underline"
						>
							查看更多
						</Link>
					</div>
				</div>
			)}

			{/* Tags section */}
			<TagsCard gameId={gameId} />
		</>
	);
}
