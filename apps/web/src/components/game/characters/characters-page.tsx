import { useQuery } from "@tanstack/react-query";
import {
	GameDescription,
	gameSectionTitleClass,
} from "@web/components/game/game-description";
import {
	type GameScreenshotItem,
	GameScreenshotsSection,
} from "@web/components/game/game-screenshots-section";
import { useBrowserBackModal } from "@web/hooks/use-browser-back-modal";
import { useCallback, useMemo, useState } from "react";
import { CharacterDialog } from "./character-dialog";
import { CharacterList } from "./character-list";
import { characterInfoQueryOptions } from "./character-queries";
import {
	type CharacterView,
	readCharacterList,
	toCharacterInfoView,
} from "./character-types";

/**
 * 「详情」页签容器：名册来自 route loader（SSR 首屏就有），
 * 角色资料在打开弹窗时按需拉取（见 character-queries.ts）。
 *
 * 关闭弹窗后保留 selected：「退场动画的 100ms 里内容不能突然变空」，
 * 同时焦点也能正常还给被点的卡片。
 */
export function CharactersPage({
	data,
	description,
	gameTitle,
	screenshots = [],
}: {
	data: unknown;
	/** 游戏简介完整版：排在角色列表上方（概览卡点「查看更多」跳到这里） */
	description?: string | null;
	gameTitle?: string;
	screenshots?: GameScreenshotItem[];
}) {
	const characters = useMemo(() => readCharacterList(data), [data]);
	const [selected, setSelected] = useState<CharacterView | null>(null);
	const [open, setOpen] = useState(false);

	const detail = useQuery({
		...characterInfoQueryOptions(selected?.id ?? ""),
		enabled: open && Boolean(selected?.id),
	});

	/**
	 * 弹窗走浏览器历史：打开时 pushState 一条带 modalId 的历史记录。
	 * 手机端返回手势 / 返回按钮只会弹掉这条记录并关掉弹窗，不会直接退回上一个路由
	 * （与下载弹窗 DownCardDialog 同一套机制）。
	 */
	const { openModal, onOpenChange } = useBrowserBackModal({
		// 固定 id：同页只会有一个角色弹窗。若把角色 id 拼进来，换角色时 modalId
		// 变化会触发 hook 的「切换即关闭 + 清掉历史记录」分支，弹窗刚开就被关掉。
		modalId: "character-info",
		open,
		onOpen: () => setOpen(true),
		onClose: () => setOpen(false),
	});

	const handleSelect = useCallback(
		(character: CharacterView) => {
			setSelected(character);
			// 同步进历史栈：早于 Dialog 渲染遮罩，返回手势才有记录可弹
			openModal();
		},
		[openModal],
	);

	const handleRetry = useCallback(() => {
		void detail.refetch();
	}, [detail]);

	const info = useMemo(
		() => (detail.data ? toCharacterInfoView(detail.data) : null),
		[detail.data],
	);

	return (
		<div className="space-y-6">
			<GameDescription description={description} />
			<section className="space-y-3">
				{/* 标题与「游戏简介」同档字号：同一列里两个区块的层级要读得出来 */}
				<h2 className={gameSectionTitleClass}>登场角色</h2>
				<CharacterList characters={characters} onSelect={handleSelect} />
			</section>
			<GameScreenshotsSection gameTitle={gameTitle} screenshots={screenshots} />
			<CharacterDialog
				character={selected}
				info={info}
				isDetailError={detail.isError && !detail.isFetching}
				isDetailLoading={
					detail.isPending || (detail.isFetching && detail.data === undefined)
				}
				onOpenChange={onOpenChange}
				onRetry={handleRetry}
				open={open}
			/>
		</div>
	);
}
