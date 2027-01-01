import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@web/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@web/components/ui/dialog";
import { Input } from "@web/components/ui/input";
import { useAuthSession } from "@web/lib/use-auth-session";
import { cn } from "@web/lib/utils";
import {
	createGameFavoriteFolder,
	getGameFavoriteFolders,
	getGameFavoriteStatus,
	toggleGameFavorite,
} from "@web/server/game";
import { Bookmark, Check, Folder, Loader2, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export type GameFavoriteStatus = {
	gameId: string;
	favorited: boolean;
	favoriteCount: number;
	folderIds: number[];
};

export type GameFavoriteFolderItem = {
	id: number;
	name: string;
	isDefault: boolean;
	count: number;
	coverUrl: string | null;
	createdAt: string | null;
};

/**
 * 游戏条目封面下方的「收藏」按钮：
 * - 点击弹出收藏夹选择模态框（支持多选、取消勾选移除、以及底部「+」新建收藏夹）；
 * - 确认保存时执行乐观更新，失败自动回滚，并失效收藏夹/个人中心缓存以保证跨页数据实时。
 */
export function GameFavoriteButton({
	gameId,
	className,
}: {
	gameId: string;
	className?: string;
}) {
	const queryClient = useQueryClient();
	const { data: session, isPending: sessionPending } = useAuthSession();
	const isLoggedIn = Boolean(session?.user);

	const [open, setOpen] = useState(false);
	const [selectedIds, setSelectedIds] = useState<number[]>([]);
	const [addingFolder, setAddingFolder] = useState(false);
	const [newFolderName, setNewFolderName] = useState("");
	const [saving, setSaving] = useState(false);
	const initializedForOpenRef = useRef(false);

	const statusQueryKey = ["gameFavoriteStatus", gameId] as const;

	const { data: statusData } = useQuery<GameFavoriteStatus>({
		queryKey: statusQueryKey,
		queryFn: async () => {
			const res = await getGameFavoriteStatus({ data: { id: gameId } });
			return {
				gameId: res?.gameId ?? gameId,
				favorited: Boolean(res?.favorited),
				favoriteCount: Number(res?.favoriteCount ?? 0),
				folderIds: Array.isArray(res?.folderIds) ? res.folderIds : [],
			};
		},
		staleTime: 0,
		refetchOnMount: "always",
	});

	const {
		data: foldersData,
		isFetching: foldersFetching,
		refetch: refetchFolders,
	} = useQuery<{ folders: GameFavoriteFolderItem[]; totalGames: number }>({
		queryKey: ["gameFavoriteFolders"],
		queryFn: async () => {
			const res = await getGameFavoriteFolders();
			return {
				folders: Array.isArray(res?.folders) ? res.folders : [],
				totalGames: Number(res?.totalGames ?? 0),
			};
		},
		enabled: open && isLoggedIn,
		staleTime: 0,
		refetchOnMount: "always",
	});

	const folders = foldersData?.folders ?? [];
	const favorited = Boolean(statusData?.favorited);
	const favoriteCount = Number(statusData?.favoriteCount ?? 0);

	// 每次打开模态框时按当前收藏夹归属初始化勾选状态（未收藏则默认勾选「默认收藏夹」）
	useEffect(() => {
		if (!open) {
			initializedForOpenRef.current = false;
			setAddingFolder(false);
			setNewFolderName("");
			return;
		}
		if (initializedForOpenRef.current || folders.length === 0) return;

		const currentIds = statusData?.folderIds ?? [];
		if (currentIds.length > 0) {
			setSelectedIds(currentIds);
		} else {
			const defaultFolder = folders.find((f) => f.isDefault) ?? folders[0];
			setSelectedIds(defaultFolder ? [defaultFolder.id] : []);
		}
		initializedForOpenRef.current = true;
	}, [open, folders, statusData?.folderIds]);

	const handleOpenClick = () => {
		if (!sessionPending && !isLoggedIn) {
			toast.error("请先登录后再收藏作品喵～");
			return;
		}
		setOpen(true);
		if (isLoggedIn) {
			void refetchFolders();
		}
	};

	const toggleFolder = (folderId: number) => {
		setSelectedIds((prev) =>
			prev.includes(folderId)
				? prev.filter((id) => id !== folderId)
				: [...prev, folderId],
		);
	};

	const handleConfirm = async () => {
		if (saving) return;
		const trimmedNewName = addingFolder ? newFolderName.trim() : "";

		if (addingFolder && !trimmedNewName) {
			toast.error("请输入新收藏夹名称喵～");
			return;
		}

		setSaving(true);
		const previous =
			queryClient.getQueryData<GameFavoriteStatus>(statusQueryKey);
		const prevFavorited = Boolean(previous?.favorited);
		const prevCount = Number(previous?.favoriteCount ?? 0);
		const prevFolderIds = previous?.folderIds ?? [];

		const targetFolderIds = [...selectedIds];
		let createdFolderName: string | null = null;

		try {
			// 若用户在底部点过「+」并输入了名称，点击确认时先创建收藏夹并自动选中
			if (trimmedNewName) {
				const created = await createGameFavoriteFolder({
					data: { name: trimmedNewName },
				});
				if (created?.id) {
					createdFolderName = created.name;
					if (!targetFolderIds.includes(created.id)) {
						targetFolderIds.push(created.id);
					}
				}
			}

			const nextFavorited = targetFolderIds.length > 0;
			const countDelta =
				nextFavorited === prevFavorited ? 0 : nextFavorited ? 1 : -1;
			const nextCount = Math.max(0, prevCount + countDelta);

			// 乐观更新游戏详情页收藏状态
			queryClient.setQueryData<GameFavoriteStatus>(statusQueryKey, {
				gameId: previous?.gameId ?? gameId,
				favorited: nextFavorited,
				favoriteCount: nextCount,
				folderIds: targetFolderIds,
			});

			const res = await toggleGameFavorite({
				data: { id: gameId, folderIds: targetFolderIds },
			});

			const confirmedFolderIds = Array.isArray(res?.folderIds)
				? res.folderIds
				: targetFolderIds;
			const confirmedFavorited =
				typeof res?.favorited === "boolean"
					? res.favorited
					: confirmedFolderIds.length > 0;
			const confirmedCount =
				typeof res?.favoriteCount === "number" ? res.favoriteCount : nextCount;

			queryClient.setQueryData<GameFavoriteStatus>(statusQueryKey, {
				gameId: res?.gameId ?? gameId,
				favorited: confirmedFavorited,
				favoriteCount: confirmedCount,
				folderIds: confirmedFolderIds,
			});

			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["gameFavoriteFolders"] }),
				queryClient.invalidateQueries({ queryKey: ["userGameFavorites"] }),
			]);

			setOpen(false);
			if (createdFolderName) {
				toast.success(`已创建「${createdFolderName}」并更新收藏喵～`);
			} else if (confirmedFavorited) {
				toast.success("收藏夹已更新喵～");
			} else {
				toast.success("已从所有收藏夹移除喵～");
			}
		} catch (err) {
			queryClient.setQueryData<GameFavoriteStatus>(statusQueryKey, {
				gameId: previous?.gameId ?? gameId,
				favorited: prevFavorited,
				favoriteCount: prevCount,
				folderIds: prevFolderIds,
			});
			const message =
				err instanceof Error && err.message
					? err.message
					: "保存收藏失败喵～等会儿再试试吧";
			toast.error(message);
		} finally {
			setSaving(false);
		}
	};

	return (
		<>
			<Button
				type="button"
				variant={favorited ? "secondary" : "outline"}
				aria-pressed={favorited}
				data-game-favorite-button=""
				onClick={handleOpenClick}
				className={cn(
					"w-full gap-1.5 transition-colors",
					favorited && "text-amber-600 dark:text-amber-400",
					className,
				)}
			>
				<Bookmark
					aria-hidden="true"
					className={cn("size-4", favorited && "fill-current")}
				/>
				<span>{favorited ? "已收藏" : "收藏"}</span>
				{favoriteCount > 0 ? (
					<span className="text-xs opacity-75 tabular-nums">
						{favoriteCount}
					</span>
				) : null}
			</Button>

			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>收藏到收藏夹</DialogTitle>
						<DialogDescription>
							可同时添加到多个收藏夹，取消勾选后确认即可移除
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-1.5 py-1 max-h-[280px] overflow-y-auto">
						{foldersFetching && folders.length === 0 ? (
							<div className="flex justify-center items-center py-8 text-sm text-muted-foreground">
								<Loader2 className="mr-2 size-4 animate-spin" />
								正在加载收藏夹…
							</div>
						) : (
							folders.map((folder) => {
								const checked = selectedIds.includes(folder.id);
								return (
									<button
										key={folder.id}
										type="button"
										role="checkbox"
										aria-checked={checked}
										onClick={() => toggleFolder(folder.id)}
										className={cn(
											"flex gap-3 items-center px-3 py-2.5 w-full rounded-lg border text-left transition-colors",
											checked
												? "border-primary/60 bg-primary/5 text-foreground"
												: "border-border/60 hover:bg-muted/60 text-foreground",
										)}
									>
										<span
											className={cn(
												"flex justify-center items-center rounded border size-4 shrink-0 transition-colors",
												checked
													? "border-primary bg-primary text-primary-foreground"
													: "border-muted-foreground/40",
											)}
										>
											{checked ? <Check className="size-3" /> : null}
										</span>
										<Folder
											className="size-4 shrink-0 text-muted-foreground"
											aria-hidden="true"
										/>
										<span className="flex-1 text-sm font-medium truncate">
											{folder.name}
										</span>
										{folder.isDefault ? (
											<span className="px-1.5 py-0.5 text-[10px] rounded bg-muted text-muted-foreground shrink-0">
												默认
											</span>
										) : null}
										<span className="text-xs font-mono tabular-nums text-muted-foreground shrink-0">
											{folder.count}
										</span>
									</button>
								);
							})
						)}

						{/* 底部「+」新建收藏夹入口 */}
						{addingFolder ? (
							<div className="flex gap-2 items-center pt-1">
								<Input
									autoFocus
									value={newFolderName}
									maxLength={60}
									onChange={(e) => setNewFolderName(e.target.value)}
									placeholder="输入新收藏夹名称…"
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											void handleConfirm();
										}
									}}
								/>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => {
										setAddingFolder(false);
										setNewFolderName("");
									}}
								>
									取消
								</Button>
							</div>
						) : (
							<button
								type="button"
								data-add-favorite-folder=""
								onClick={() => setAddingFolder(true)}
								className="flex gap-2 items-center px-3 py-2.5 w-full text-sm rounded-lg border border-dashed transition-colors border-border/80 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
							>
								<Plus className="size-4 shrink-0" aria-hidden="true" />
								<span>新建收藏夹</span>
							</button>
						)}
					</div>

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={saving}
							onClick={() => setOpen(false)}
						>
							取消
						</Button>
						<Button
							type="button"
							disabled={saving}
							onClick={() => void handleConfirm()}
						>
							{saving ? (
								<Loader2 className="mr-1.5 size-4 animate-spin" />
							) : null}
							确认
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
