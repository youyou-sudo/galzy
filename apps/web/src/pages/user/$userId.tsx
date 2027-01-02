import { useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { defineRoute } from "@teyik0/furin";
import { GameCard } from "@web/components/home/card";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@web/components/shared/breadcrumb";
import { EmptyState } from "@web/components/shared/empty-state";
import { Pagination } from "@web/components/shared/pagination";
import { TopicCard } from "@web/components/topics/topic-card";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import { Sheet, SheetContent, SheetTitle } from "@web/components/ui/sheet";
import { Skeleton } from "@web/components/ui/skeleton";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@web/components/ui/tabs";
import AvatarComp from "@web/components/user/ProfileMenu/AvatarEditor";
import { useShallowSearch } from "@web/lib/admin/use-shallow-search";
import { preferredTitleFrom } from "@web/lib/game-title";
import { Link } from "@web/lib/nav";
import { useSeedQueries } from "@web/lib/query-seed";
import { seoMeta } from "@web/lib/seo";
import { useAuthSession } from "@web/lib/use-auth-session";
import { cn } from "@web/lib/utils";
import {
	getPublicUserGameFavorites,
	getPublicUserGameFolders,
	getPublicUserLikes,
	getPublicUserProfile,
	getPublicUserTopicFavorites,
} from "@web/server/users";
import { r18Store } from "@web/stores/r18Store";
import { t } from "elysia";
import {
	Bookmark,
	Calendar,
	FileText,
	Folder,
	Gamepad2,
	Heart,
	MenuIcon,
	Share2,
	UserCog,
	UserX,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

const PublicUserSearchSchema = z.object({
	tab: z._default(z.optional(z.enum(["favorites", "likes"])), "favorites"),
	favType: z._default(z.optional(z.enum(["topics", "games"])), "topics"),
	folderId: z.optional(z.coerce.number()),
	page: z._default(z.optional(z.coerce.number()), 1),
});

type PublicUserSearch = z.infer<typeof PublicUserSearchSchema>;
type PublicUserTab = PublicUserSearch["tab"];
type FavoriteCategory = PublicUserSearch["favType"];

const PUBLIC_USER_TABS = [
	{
		value: "favorites",
		label: "收藏",
		icon: Bookmark,
		cardTitle: "TA 的收藏",
		description: "公开展示的收藏帖子与游戏作品",
	},
	{
		value: "likes",
		label: "喜欢",
		icon: Heart,
		cardTitle: "喜欢的帖子",
		description: "TA 点过赞的社区帖子",
	},
] as const;

const EMPTY_TOPIC_LIST = { topics: [] as any[], total: 0, totalPages: 0 };

const EMPTY_GAME_FOLDERS = {
	folders: [] as Array<{
		id: number;
		name: string;
		isDefault: boolean;
		count: number;
		coverUrl: string | null;
		createdAt: string | null;
	}>,
	totalGames: 0,
};

const EMPTY_GAME_FAVORITES = {
	games: [] as Array<{
		id: string;
		olang: string | null;
		titles: Array<Record<string, unknown>>;
		images: Record<string, unknown> | null;
		favoritedAt: string | null;
	}>,
	total: 0,
	page: 1,
	limit: 12,
	totalPages: 0,
	folder: null as { id: number; name: string; isDefault: boolean } | null,
};

function isPublicUserTab(value: unknown): value is PublicUserTab {
	return value === "favorites" || value === "likes";
}

function isFavoriteCategory(value: unknown): value is FavoriteCategory {
	return value === "topics" || value === "games";
}

function formatJoinDate(
	value: string | Date | null | undefined,
): string | null {
	if (!value) return null;
	if (value instanceof Date) {
		return Number.isNaN(value.getTime())
			? null
			: value.toISOString().slice(0, 10);
	}
	return typeof value === "string" ? value.slice(0, 10) : null;
}

function parsePublicUserLocationSearch(params: URLSearchParams): {
	tab: PublicUserTab;
	favType: FavoriteCategory;
	folderId?: number;
	page: number;
} {
	const rawFolderId = Number(params.get("folderId"));
	const folderId =
		Number.isFinite(rawFolderId) && rawFolderId > 0
			? Math.floor(rawFolderId)
			: undefined;
	const rawTab = params.get("tab");
	const rawFavType = params.get("favType");
	const rawPage = Number(params.get("page"));
	const page =
		Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
	return {
		tab: folderId
			? "favorites"
			: isPublicUserTab(rawTab)
				? rawTab
				: "favorites",
		favType: folderId
			? "games"
			: isFavoriteCategory(rawFavType)
				? rawFavType
				: "topics",
		folderId,
		page,
	};
}

async function copyShareUrl(url: string, title?: string) {
	const isMobile =
		typeof navigator !== "undefined" &&
		/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

	if (
		isMobile &&
		typeof navigator !== "undefined" &&
		typeof navigator.share === "function"
	) {
		try {
			await navigator.share({ title: title ?? "收藏夹分享", url });
			return;
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
		}
	}

	try {
		await navigator.clipboard.writeText(url);
		toast.success("收藏夹链接已复制到剪贴板喵～");
	} catch {
		const textarea = document.createElement("textarea");
		textarea.value = url;
		textarea.style.position = "fixed";
		textarea.style.opacity = "0";
		document.body.appendChild(textarea);
		textarea.select();
		document.execCommand("copy");
		document.body.removeChild(textarea);
		toast.success("收藏夹链接已复制到剪贴板喵～");
	}
}

function PublicUserSidebarNav({
	profile,
	activeTab,
	onSelect,
	counts,
	isSelf,
	onAfterSelect,
}: {
	profile: {
		id: string;
		name: string;
		image: string | null;
		createdAt: string | Date | null;
	};
	activeTab: PublicUserTab;
	onSelect: (tab: PublicUserTab) => void;
	counts: Partial<Record<PublicUserTab, number>>;
	isSelf: boolean;
	onAfterSelect?: () => void;
}) {
	const joinDate = formatJoinDate(profile.createdAt);

	return (
		<div className="flex flex-col h-full min-h-0">
			<div className="p-3 border-b border-border/60 space-y-3">
				<div className="flex gap-3 items-center">
					<div className="shrink-0">
						<AvatarComp
							name={profile.name}
							image={profile.image ?? undefined}
							editor={false}
						/>
					</div>
					<div className="flex-1 min-w-0">
						<p className="text-sm font-semibold tracking-tight truncate text-foreground">
							{profile.name}
						</p>
						{joinDate ? (
							<p className="flex gap-1 items-center mt-0.5 text-xs text-muted-foreground">
								<Calendar className="shrink-0 size-3" aria-hidden="true" />
								<span className="truncate">加入于 {joinDate}</span>
							</p>
						) : null}
					</div>
				</div>

				{isSelf ? (
					<Button
						variant="outline"
						size="sm"
						className="w-full gap-1.5"
						nativeButton={false}
						render={<Link to="/user" />}
					>
						<UserCog className="size-3.5" aria-hidden="true" />
						前往个人中心
					</Button>
				) : null}
			</div>

			<nav
				aria-label="用户主页导航"
				className="flex-1 overflow-y-auto p-2 min-h-0"
			>
				<div
					role="tablist"
					aria-orientation="vertical"
					className="flex flex-col gap-0.5"
				>
					{PUBLIC_USER_TABS.map(({ value, label, icon: Icon }) => {
						const active = activeTab === value;
						const badgeCount = counts[value];
						return (
							<button
								key={value}
								type="button"
								role="tab"
								aria-selected={active}
								aria-current={active ? "page" : undefined}
								onClick={() => {
									onSelect(value);
									onAfterSelect?.();
								}}
								className={cn(
									"flex gap-2.5 items-center px-3 py-2.5 w-full min-h-10 rounded-lg text-left text-sm transition-colors hover:bg-muted cursor-pointer",
									active
										? "bg-muted font-medium text-foreground relative pl-3.5 before:absolute before:left-0 before:top-2 before:bottom-2 before:w-0.5 before:rounded before:bg-primary"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								<Icon className="size-4 shrink-0" aria-hidden="true" />
								<span className="flex-1 truncate">{label}</span>
								{typeof badgeCount === "number" && badgeCount > 0 ? (
									<span className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded-md bg-background/80 text-muted-foreground">
										{badgeCount}
									</span>
								) : null}
							</button>
						);
					})}
				</div>
			</nav>
		</div>
	);
}

function PublicSectionCard({
	tab,
	title,
	description,
	headerRight,
	children,
}: {
	tab: PublicUserTab;
	title?: string;
	description?: string;
	headerRight?: ReactNode;
	children: ReactNode;
}) {
	const meta = PUBLIC_USER_TABS.find((item) => item.value === tab);
	const resolvedTitle = title ?? meta?.cardTitle;
	const resolvedDescription = description ?? meta?.description;
	return (
		<Card className="ring-border/60">
			<CardHeader className="flex flex-row gap-2 justify-between items-start sm:items-center">
				<div className="min-w-0">
					<CardTitle className="text-lg font-semibold tracking-tight truncate">
						{resolvedTitle}
					</CardTitle>
					{resolvedDescription ? (
						<p className="mt-0.5 text-xs text-muted-foreground">
							{resolvedDescription}
						</p>
					) : null}
				</div>
				{headerRight ? <div className="shrink-0">{headerRight}</div> : null}
			</CardHeader>
			<CardContent>{children}</CardContent>
		</Card>
	);
}

function TopicListSkeleton() {
	return (
		<div className="space-y-3" aria-busy="true">
			{[0, 1, 2].map((i) => (
				<Skeleton key={i} className="w-full h-28 rounded-2xl" />
			))}
		</div>
	);
}

function GameGridSkeleton() {
	return (
		<div
			className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 sm:gap-4"
			aria-busy="true"
		>
			{[0, 1, 2, 3].map((i) => (
				<div key={i} className="space-y-2">
					<Skeleton className="w-full aspect-[9/13] rounded-xl" />
					<Skeleton className="w-4/5 h-4 rounded-md" />
				</div>
			))}
		</div>
	);
}

export const route = defineRoute("/user/$userId")
	.config({
		mode: "ssr",
		params: t.Object({ userId: t.String() }),
		query: PublicUserSearchSchema,
	})
	.loader(async ({ params, query }) => {
		const userId = params.userId;
		const profile = await getPublicUserProfile({ data: { userId } }).catch(
			() => null,
		);
		if (!profile) {
			return {
				profile: null,
				likes: EMPTY_TOPIC_LIST,
				topicFavorites: EMPTY_TOPIC_LIST,
				gameFolders: EMPTY_GAME_FOLDERS,
				gameFavorites: EMPTY_GAME_FAVORITES,
			};
		}

		const page = query.page;
		const folderId =
			typeof query.folderId === "number" && query.folderId > 0
				? query.folderId
				: undefined;

		const [likes, topicFavorites, gameFolders, gameFavorites] =
			await Promise.all([
				getPublicUserLikes({ data: { userId, page, limit: 10 } }).catch(
					() => EMPTY_TOPIC_LIST,
				),
				getPublicUserTopicFavorites({
					data: { userId, page, limit: 10 },
				}).catch(() => EMPTY_TOPIC_LIST),
				getPublicUserGameFolders({ data: { userId } }).catch(
					() => EMPTY_GAME_FOLDERS,
				),
				folderId
					? getPublicUserGameFavorites({
							data: { userId, page, limit: 12, folderId },
						}).catch(() => EMPTY_GAME_FAVORITES)
					: Promise.resolve(EMPTY_GAME_FAVORITES),
			]);

		return { profile, likes, topicFavorites, gameFolders, gameFavorites };
	})
	.head(({ profile }) =>
		seoMeta({
			title: profile
				? `${profile.name} 的主页 | GalZY - Galgame 资源站`
				: "用户不存在 | GalZY - Galgame 资源站",
			noindex: true,
		}),
	)
	.page(
		({ profile, likes, topicFavorites, gameFolders, gameFavorites, query }) => (
			<PublicUserPage
				profile={profile}
				likes={likes}
				topicFavorites={topicFavorites}
				gameFolders={gameFolders}
				gameFavorites={gameFavorites}
				search={query}
			/>
		),
	);

export function PublicUserPage({
	profile,
	likes = EMPTY_TOPIC_LIST,
	topicFavorites = EMPTY_TOPIC_LIST,
	gameFolders = EMPTY_GAME_FOLDERS,
	gameFavorites = EMPTY_GAME_FAVORITES,
	search,
}: {
	profile: Awaited<ReturnType<typeof getPublicUserProfile>> | null;
	likes?: Awaited<ReturnType<typeof getPublicUserLikes>>;
	topicFavorites?: Awaited<ReturnType<typeof getPublicUserTopicFavorites>>;
	gameFolders?: Awaited<ReturnType<typeof getPublicUserGameFolders>>;
	gameFavorites?: Awaited<ReturnType<typeof getPublicUserGameFavorites>>;
	search: PublicUserSearch;
}) {
	const initialFolderId =
		typeof search.folderId === "number" && search.folderId > 0
			? search.folderId
			: undefined;
	const initialTab: PublicUserTab = initialFolderId
		? "favorites"
		: isPublicUserTab(search.tab)
			? search.tab
			: "favorites";
	const initialFavType: FavoriteCategory = initialFolderId
		? "games"
		: isFavoriteCategory(search.favType)
			? search.favType
			: "topics";

	const userId = profile?.id ?? "";

	useSeedQueries(
		profile
			? ([
					[["publicUserLikes", userId, search.page], likes],
					[["publicUserTopicFavorites", userId, search.page], topicFavorites],
					[["publicUserGameFolders", userId], gameFolders],
					...(initialFolderId
						? [
								[
									[
										"publicUserGameFavorites",
										userId,
										initialFolderId,
										search.page,
									],
									gameFavorites,
								],
							]
						: []),
				] as never)
			: [],
	);

	const { data: currentSession } = useAuthSession();
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const showR18 = useSelector(r18Store, (s) => s.showR18);

	const [{ tab, favType, folderId, page }, patchSearch] = useShallowSearch<{
		tab: PublicUserTab;
		favType: FavoriteCategory;
		folderId?: number;
		page: number;
	}>(
		{
			tab: initialTab,
			favType: initialFavType,
			folderId: initialFolderId,
			page: search.page,
		},
		{ tab: "favorites", favType: "topics", folderId: undefined, page: 1 },
		{
			historyMode: "push",
			parseFromLocation: parsePublicUserLocationSearch,
		},
	);

	const activeFolderId =
		typeof folderId === "number" && folderId > 0 ? folderId : undefined;

	const { data: favTopicData, isFetching: favTopicFetching } = useQuery({
		queryKey: ["publicUserTopicFavorites", userId, page],
		queryFn: async () =>
			(await getPublicUserTopicFavorites({
				data: { userId, page, limit: 10 },
			})) ?? EMPTY_TOPIC_LIST,
		enabled: !!profile && tab === "favorites" && favType === "topics",
		staleTime: 30_000,
	});
	const favTopicLoading = favTopicFetching && !favTopicData;

	const { data: favFoldersData, isFetching: favFoldersFetching } = useQuery({
		queryKey: ["publicUserGameFolders", userId],
		queryFn: async () =>
			(await getPublicUserGameFolders({ data: { userId } })) ??
			EMPTY_GAME_FOLDERS,
		enabled: !!profile && tab === "favorites",
		staleTime: 30_000,
	});
	const favFolders = favFoldersData?.folders ?? gameFolders?.folders ?? [];
	const favFoldersLoading = favFoldersFetching && !favFoldersData;

	const { data: favGameData, isFetching: favGameFetching } = useQuery({
		queryKey: ["publicUserGameFavorites", userId, activeFolderId ?? null, page],
		queryFn: async () =>
			(await getPublicUserGameFavorites({
				data: { userId, page, limit: 12, folderId: activeFolderId },
			})) ?? EMPTY_GAME_FAVORITES,
		enabled:
			!!profile &&
			tab === "favorites" &&
			favType === "games" &&
			!!activeFolderId,
		staleTime: 30_000,
	});
	const favGameLoading = favGameFetching && !favGameData;

	const { data: likeData, isFetching: likeFetching } = useQuery({
		queryKey: ["publicUserLikes", userId, page],
		queryFn: async () =>
			(await getPublicUserLikes({ data: { userId, page, limit: 10 } })) ??
			EMPTY_TOPIC_LIST,
		enabled: !!profile && tab === "likes",
		staleTime: 30_000,
	});
	const likeLoading = likeFetching && !likeData;

	if (!profile) {
		return (
			<div className="flex flex-col flex-1 pt-2 pb-6 w-full min-h-0">
				<Breadcrumb className="mb-3 w-full shrink-0">
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink render={<Link to="/" />}>首页</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbPage>用户主页</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
				<Card className="ring-border/60">
					<CardContent className="py-12">
						<EmptyState
							size="sm"
							icon={UserX}
							title="未找到该用户"
							description="该用户可能不存在或已被移除"
							action={
								<Button
									variant="outline"
									nativeButton={false}
									render={<Link to="/" />}
								>
									返回首页
								</Button>
							}
						/>
					</CardContent>
				</Card>
			</div>
		);
	}

	const isSelf = currentSession?.user?.id === profile.id;
	const topicFavTotal = Number(
		favTopicData?.total ?? profile.stats?.topicFavoritesCount ?? 0,
	);
	const gameFavTotal = Number(
		favFoldersData?.totalGames ?? profile.stats?.gameFavoritesCount ?? 0,
	);
	const likeTotal = Number(likeData?.total ?? profile.stats?.likesCount ?? 0);

	const activeFolder = activeFolderId
		? (favFolders.find((f) => f.id === activeFolderId) ??
			favGameData?.folder ??
			null)
		: null;
	const isViewingGameFolder =
		tab === "favorites" && favType === "games" && !!activeFolderId;
	const activeMeta = PUBLIC_USER_TABS.find((item) => item.value === tab);

	const goPage = (next: number) => patchSearch({ page: next });

	const handleSelectTab = (nextTab: PublicUserTab) => {
		if (!isPublicUserTab(nextTab)) return;
		patchSearch({ tab: nextTab, folderId: undefined, page: 1 });
	};

	const handleSelectFavType = (nextFavType: unknown) => {
		if (!isFavoriteCategory(nextFavType)) return;
		patchSearch({ favType: nextFavType, folderId: undefined, page: 1 });
	};

	const handleOpenFolder = (nextFolderId: number) => {
		patchSearch({
			tab: "favorites",
			favType: "games",
			folderId: nextFolderId,
			page: 1,
		});
	};

	const handleBackToFolders = () => {
		patchSearch({
			tab: "favorites",
			favType: "games",
			folderId: undefined,
			page: 1,
		});
	};

	const handleShareCurrentFolder = () => {
		if (!activeFolderId || typeof window === "undefined") return;
		const url = `${window.location.origin}/user/${encodeURIComponent(profile.id)}?tab=favorites&favType=games&folderId=${activeFolderId}`;
		void copyShareUrl(
			url,
			`${profile.name} 的收藏夹「${activeFolder?.name ?? "收藏夹"}」`,
		);
	};

	const navProps = {
		profile,
		activeTab: tab,
		onSelect: handleSelectTab,
		counts: {
			favorites: topicFavTotal + gameFavTotal,
			likes: likeTotal,
		},
		isSelf,
	};

	return (
		<div className="flex flex-col flex-1 pt-2 pb-6 w-full min-h-0">
			<Breadcrumb className="mb-3 w-full shrink-0">
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink render={<Link to="/" />}>首页</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbPage>{profile.name} 的主页</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>

			<div className="flex flex-1 gap-5 w-full min-h-0 min-w-0">
				<aside className="hidden pr-3 border-r md:flex md:flex-col md:w-[260px] shrink-0 border-border/60">
					<PublicUserSidebarNav {...navProps} />
				</aside>

				<Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
					<SheetContent
						side="left"
						showCloseButton={false}
						className="flex flex-col p-0 w-[280px]"
					>
						<SheetTitle className="sr-only">用户主页导航</SheetTitle>
						<PublicUserSidebarNav
							{...navProps}
							onAfterSelect={() => setSidebarOpen(false)}
						/>
					</SheetContent>
				</Sheet>

				<div className="flex flex-col flex-1 min-w-0 min-h-0">
					<div className="flex gap-2 items-center mb-3 shrink-0 md:hidden">
						<button
							type="button"
							aria-label="打开用户主页菜单"
							onClick={() => setSidebarOpen(true)}
							className="inline-flex justify-center items-center rounded-lg border border-border size-9"
						>
							<MenuIcon className="size-4" />
						</button>
						<span className="flex-1 text-sm font-medium truncate">
							{isViewingGameFolder
								? (activeFolder?.name ?? "收藏夹")
								: (activeMeta?.cardTitle ?? profile.name)}
						</span>
					</div>

					{tab === "likes" ? (
						<PublicSectionCard tab="likes">
							{likeLoading ? (
								<TopicListSkeleton />
							) : !likeData?.topics?.length ? (
								<EmptyState
									size="sm"
									icon={Heart}
									title="还没有喜欢任何帖子"
									description="TA 还没有给社区帖子点过赞"
								/>
							) : (
								<div className="space-y-3">
									{likeData.topics.map((topic: any) => (
										<TopicCard key={topic.id} topic={topic} />
									))}
									<Pagination
										page={page}
										totalPages={likeData.totalPages}
										totalItems={likeData.total}
										onPageChange={goPage}
									/>
								</div>
							)}
						</PublicSectionCard>
					) : null}

					{tab === "favorites" ? (
						<Tabs
							value={favType}
							onValueChange={handleSelectFavType}
							className="w-full"
						>
							<PublicSectionCard
								tab="favorites"
								title={
									isViewingGameFolder
										? (activeFolder?.name ?? "收藏夹")
										: undefined
								}
								description={
									isViewingGameFolder
										? `${activeFolder && "count" in activeFolder ? activeFolder.count : (favGameData?.total ?? 0)} 款游戏`
										: undefined
								}
								headerRight={
									isViewingGameFolder ? (
										<Button
											variant="outline"
											size="sm"
											className="gap-1.5"
											onClick={handleShareCurrentFolder}
										>
											<Share2 className="size-3.5" aria-hidden="true" />
											分享
										</Button>
									) : undefined
								}
							>
								<div className="flex flex-wrap gap-3 justify-between items-center pb-3 mb-4 border-b border-border/60">
									<Breadcrumb className="min-w-0">
										<BreadcrumbList>
											<BreadcrumbItem>
												{favType === "games" && activeFolderId ? (
													<button
														type="button"
														onClick={handleBackToFolders}
														className="transition-colors hover:text-foreground cursor-pointer"
													>
														游戏收藏夹
													</button>
												) : (
													<BreadcrumbPage>
														{favType === "games" ? "游戏收藏夹" : "收藏的帖子"}
													</BreadcrumbPage>
												)}
											</BreadcrumbItem>
											{favType === "games" && activeFolderId ? (
												<>
													<BreadcrumbSeparator />
													<BreadcrumbItem>
														<BreadcrumbPage className="truncate max-w-[200px]">
															{activeFolder?.name ?? "收藏夹"}
														</BreadcrumbPage>
													</BreadcrumbItem>
												</>
											) : null}
										</BreadcrumbList>
									</Breadcrumb>

									<TabsList className="shrink-0">
										<TabsTrigger value="topics" className="gap-1.5">
											<FileText className="size-3.5" aria-hidden="true" />
											<span>帖子</span>
											{topicFavTotal > 0 ? (
												<span className="text-[11px] opacity-75 tabular-nums">
													{topicFavTotal}
												</span>
											) : null}
										</TabsTrigger>
										<TabsTrigger value="games" className="gap-1.5">
											<Gamepad2 className="size-3.5" aria-hidden="true" />
											<span>游戏</span>
											{gameFavTotal > 0 ? (
												<span className="text-[11px] opacity-75 tabular-nums">
													{gameFavTotal}
												</span>
											) : null}
										</TabsTrigger>
									</TabsList>
								</div>

								<TabsContent value="topics" className="mt-0">
									{favTopicLoading ? (
										<TopicListSkeleton />
									) : !favTopicData?.topics?.length ? (
										<EmptyState
											size="sm"
											icon={Bookmark}
											title="还没有收藏任何帖子"
											description="TA 还没有公开的帖子收藏"
										/>
									) : (
										<div className="space-y-3">
											{favTopicData.topics.map((topic: any) => (
												<TopicCard key={topic.id} topic={topic} />
											))}
											<Pagination
												page={page}
												totalPages={favTopicData.totalPages}
												totalItems={favTopicData.total}
												onPageChange={goPage}
											/>
										</div>
									)}
								</TabsContent>

								<TabsContent value="games" className="mt-0">
									{!activeFolderId ? (
										favFoldersLoading ? (
											<GameGridSkeleton />
										) : !favFolders.length ? (
											<EmptyState
												size="sm"
												icon={Folder}
												title="还没有游戏收藏夹"
												description="TA 还没有公开的游戏收藏"
											/>
										) : (
											<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 sm:gap-4">
												{favFolders.map((folder) => (
													<button
														key={folder.id}
														type="button"
														onClick={() => handleOpenFolder(folder.id)}
														className="group flex gap-3 items-center p-2.5 text-left rounded-xl transition-colors bg-muted/30 hover:bg-muted/70 cursor-pointer"
													>
														<div className="overflow-hidden relative flex justify-center items-center rounded-lg size-16 shrink-0 bg-muted">
															{folder.coverUrl ? (
																<img
																	src={folder.coverUrl}
																	alt={folder.name}
																	className="object-cover size-full transition-transform duration-200 group-hover:scale-105"
																/>
															) : (
																<Folder
																	className="size-6 text-muted-foreground"
																	aria-hidden="true"
																/>
															)}
														</div>
														<div className="flex-1 min-w-0">
															<div className="flex gap-1.5 items-center">
																<p className="text-sm font-semibold truncate text-foreground">
																	{folder.name}
																</p>
																{folder.isDefault ? (
																	<span className="px-1.5 py-0.5 text-[10px] rounded bg-muted text-muted-foreground shrink-0">
																		默认
																	</span>
																) : null}
															</div>
															<p className="mt-1 text-xs font-mono tabular-nums text-muted-foreground">
																{folder.count} 款游戏
															</p>
														</div>
													</button>
												))}
											</div>
										)
									) : favGameLoading ? (
										<GameGridSkeleton />
									) : !favGameData?.games?.length ? (
										<EmptyState
											size="sm"
											icon={Gamepad2}
											title="这个收藏夹还是空的"
											description="该收藏夹目前还没有收录游戏"
											action={
												<Button variant="outline" onClick={handleBackToFolders}>
													返回收藏夹列表
												</Button>
											}
										/>
									) : (
										<div className="space-y-4">
											<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 sm:gap-4">
												{favGameData.games.map((game: any) => {
													const title =
														preferredTitleFrom(game.titles, game.olang) ||
														game.id;
													const img = game.images as Record<
														string,
														unknown
													> | null;
													const src =
														(typeof img?.imageUrl === "string" &&
															img.imageUrl) ||
														(typeof img?.url === "string" && img.url) ||
														"/public/No-Image-Placeholder.svg.webp";
													return (
														<div key={game.id} className="relative">
															<GameCard.Item
																gameid={game.id}
																title={title}
																src={src}
																width={
																	typeof img?.width === "number"
																		? img.width
																		: undefined
																}
																height={
																	typeof img?.height === "number"
																		? img.height
																		: undefined
																}
																thumbhash={
																	typeof img?.thumbhash === "string"
																		? img.thumbhash
																		: undefined
																}
																cSexualAvg={
																	typeof img?.c_sexual_avg === "number"
																		? img.c_sexual_avg
																		: undefined
																}
																showR18={showR18}
															/>
														</div>
													);
												})}
											</div>
											<Pagination
												page={page}
												totalPages={favGameData.totalPages}
												totalItems={favGameData.total}
												onPageChange={goPage}
											/>
										</div>
									)}
								</TabsContent>
							</PublicSectionCard>
						</Tabs>
					) : null}
				</div>
			</div>
		</div>
	);
}
