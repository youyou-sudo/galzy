import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@web/components/ui/alert-dialog";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@web/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@web/components/ui/dropdown-menu";
import { Input } from "@web/components/ui/input";
import { Sheet, SheetContent, SheetTitle } from "@web/components/ui/sheet";
import { Skeleton } from "@web/components/ui/skeleton";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@web/components/ui/tabs";
import AvatarComp from "@web/components/user/ProfileMenu/AvatarEditor";
import PreferencesTab from "@web/components/user/ProfileMenu/PreferencesTab";
import ProfileTab from "@web/components/user/ProfileMenu/ProfileTab";
import SecurityTab from "@web/components/user/ProfileMenu/SecurityTab";
import { elysiaErrorF } from "@web/lib";
import { useShallowSearch } from "@web/lib/admin/use-shallow-search";
import { preferredTitleFrom } from "@web/lib/game-title";
import { Link, redirect } from "@web/lib/nav";
import { useSeedQueries } from "@web/lib/query-seed";
import { seoMeta } from "@web/lib/seo";
import { cn } from "@web/lib/utils";
import { getSession, listAccounts } from "@web/server/auth/auth.functions";
import { authClient } from "@web/server/auth/auth-client";
import {
	deleteGameFavoriteFolder,
	getGameFavoriteFolders,
	getUserGameFavorites,
	removeGameFromFavoriteFolder,
	renameGameFavoriteFolder,
} from "@web/server/game";
import { getUserFavorites, getUserLikes } from "@web/server/topics";
import { getUserPreferences } from "@web/server/users";
import { r18Store } from "@web/stores/r18Store";
import {
	Bookmark,
	BookmarkX,
	FileText,
	Folder,
	Gamepad2,
	Heart,
	Loader2,
	Mail,
	MenuIcon,
	MoreHorizontal,
	Pencil,
	Share2,
	Shield,
	SlidersHorizontal,
	Trash2,
	User,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

const errorMessages: Record<string, string> = {
	"email_doesn't_match":
		"当前账户邮箱与第三方账户邮箱不一致，无法绑定。如需绑定不同邮箱的账户，请联系管理员喵～",
	account_already_linked_to_different_user:
		"该第三方账户已绑定到其他用户，无法重复绑定。",
	unable_to_link_account: "账户关联失败，请稍后重试。",
};

const UserSearchSchema = z.object({
	error: z.optional(z.string()),
	error_description: z.optional(z.string()),
	tab: z._default(
		z.optional(
			z.enum(["profile", "security", "preferences", "favorites", "likes"]),
		),
		"profile",
	),
	favType: z._default(z.optional(z.enum(["topics", "games"])), "topics"),
	folderId: z.optional(z.coerce.number()),
	page: z._default(z.optional(z.coerce.number()), 1),
});

/** 账户页的静态导航配置：真实页与 pending 骨架共用，标签文案/图标只写一份 */
const USER_TABS = [
	{
		value: "profile",
		label: "个人资料",
		icon: User,
		cardTitle: "个人资料",
		description: "修改昵称、头像与基础账户信息",
	},
	{
		value: "security",
		label: "安全",
		icon: Shield,
		cardTitle: "安全设置",
		description: "管理登录密码与第三方绑定账号",
	},
	{
		value: "preferences",
		label: "个性设置",
		icon: SlidersHorizontal,
		cardTitle: "个性设置",
		description: "管理账户的内容显示偏好",
	},
	{
		value: "likes",
		label: "喜欢",
		icon: Heart,
		cardTitle: "喜欢的帖子",
		description: "你点过赞的社区帖子",
	},
	{
		value: "favorites",
		label: "收藏",
		icon: Bookmark,
		cardTitle: "我的收藏",
		description: "管理收藏的帖子与游戏作品",
	},
] as const;

type UserSearch = z.infer<typeof UserSearchSchema>;
type UserTab = UserSearch["tab"];
type FavoriteCategory = UserSearch["favType"];

function isUserTab(value: unknown): value is UserTab {
	return USER_TABS.some((tab) => tab.value === value);
}

function isFavoriteCategory(value: unknown): value is FavoriteCategory {
	return value === "topics" || value === "games";
}

function parseUserLocationSearch(params: URLSearchParams): {
	tab: UserTab;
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
		tab: folderId ? "favorites" : isUserTab(rawTab) ? rawTab : "profile",
		favType: folderId
			? "games"
			: isFavoriteCategory(rawFavType)
				? rawFavType
				: "topics",
		folderId,
		page,
	};
}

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

/** 左侧栏导航主体（桌面侧栏与移动抽屉共用，对齐 AI 问答页面结构） */
function UserSidebarNav({
	user,
	activeTab,
	onSelect,
	counts,
	onAfterSelect,
}: {
	user?: { name?: string | null; email?: string | null; image?: string | null };
	activeTab: UserTab;
	onSelect: (tab: UserTab) => void;
	counts?: Partial<Record<UserTab, number>>;
	onAfterSelect?: () => void;
}) {
	return (
		<div className="flex flex-col h-full min-h-0">
			{/* 侧栏顶部：用户头像与基础身份信息 */}
			<div className="p-3 border-b border-border/60">
				{user ? (
					<div className="flex gap-3 items-center">
						<div className="shrink-0">
							<AvatarComp
								name={user.name ?? ""}
								image={user.image ?? undefined}
								editor
							/>
						</div>
						<div className="flex-1 min-w-0">
							<p className="text-sm font-semibold tracking-tight truncate text-foreground">
								{user.name}
							</p>
							<p className="flex gap-1 items-center mt-0.5 text-xs text-muted-foreground">
								<Mail className="shrink-0 size-3" aria-hidden="true" />
								<span className="truncate">{user.email}</span>
							</p>
							<p className="mt-1 text-[11px] text-muted-foreground/70 select-none">
								点击头像可更换
							</p>
						</div>
					</div>
				) : (
					<div className="flex gap-3 items-center">
						<Skeleton className="rounded-full size-10 shrink-0" />
						<div className="flex-1 space-y-1.5 min-w-0">
							<Skeleton className="w-24 h-4" />
							<Skeleton className="w-36 h-3" />
						</div>
					</div>
				)}
			</div>

			{/* 侧栏导航列表：与 AI 问答侧栏一致的选中竖条样式 */}
			<nav
				aria-label="个人中心导航"
				className="flex-1 overflow-y-auto p-2 min-h-0"
			>
				<div
					role="tablist"
					aria-orientation="vertical"
					className="flex flex-col gap-0.5"
				>
					{USER_TABS.map(({ value, label, icon: Icon }) => {
						const active = activeTab === value;
						const badgeCount = counts?.[value];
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
									"flex gap-2.5 items-center px-3 py-2.5 w-full min-h-10 rounded-lg text-left text-sm transition-colors hover:bg-muted",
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

/** 复制收藏夹分享链接：桌面端直接复制链接，移动端优先系统分享并回退复制 */
async function shareFavoriteFolderLink(url: string, title: string) {
	const isMobile =
		typeof navigator !== "undefined" &&
		/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

	if (
		isMobile &&
		typeof navigator !== "undefined" &&
		typeof navigator.share === "function"
	) {
		try {
			await navigator.share({ title, url });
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

/** 右侧主内容卡片外壳 */
function UserSectionCard({
	tab,
	title,
	description,
	headerRight,
	children,
}: {
	tab: UserTab;
	title?: string;
	description?: string;
	headerRight?: ReactNode;
	children: ReactNode;
}) {
	const meta = USER_TABS.find((item) => item.value === tab);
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

/** 帖子列表加载态 */
function TopicListSkeleton() {
	return (
		<div className="space-y-3" aria-busy="true">
			{[0, 1, 2].map((i) => (
				<Skeleton key={i} className="w-full h-28 rounded-2xl" />
			))}
		</div>
	);
}

/** 游戏网格加载态 */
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

/** 个人资料/安全设置的表单加载态 */
function FormSkeleton() {
	return (
		<div className="space-y-4" aria-busy="true">
			{[0, 1, 2].map((i) => (
				<div key={i} className="space-y-2">
					<Skeleton className="w-16 h-3" />
					<Skeleton className="w-full h-9 rounded-xl" />
				</div>
			))}
			<Skeleton className="w-24 h-9 rounded-lg" />
		</div>
	);
}

export const route = defineRoute("/user/")
	.config({ mode: "ssr", query: UserSearchSchema })
	.loader(async ({ query }) => {
		const session = await getSession();
		if (!session) {
			throw redirect({ to: "/auth/login" });
		}

		const page = query.page;
		const [accounts, favorites, gameFavorites, likes, preferences] =
			await Promise.all([
				listAccounts().then(({ data, error }) => {
					elysiaErrorF(error);
					return data ?? [];
				}),
				getUserFavorites({ data: { page, limit: 10 } }),
				getUserGameFavorites({ data: { page, limit: 12 } }).catch(
					() => EMPTY_GAME_FAVORITES,
				),
				getUserLikes({ data: { page, limit: 10 } }),
				getUserPreferences().catch(() => ({ showR18: false })),
			]);

		return { session, accounts, favorites, gameFavorites, likes, preferences };
	})
	.head(() =>
		seoMeta({
			title: "个人中心 | GalZY - Galgame 资源站",
			noindex: true,
		}),
	)
	.page(
		({
			session,
			accounts,
			favorites,
			gameFavorites,
			likes,
			preferences,
			query,
		}) => (
			<UserPage
				session={session}
				accounts={accounts}
				favorites={favorites}
				gameFavorites={gameFavorites}
				likes={likes}
				preferences={preferences ?? { showR18: false }}
				search={query}
			/>
		),
	);

/** 个人中心主体（导出以便单测直接渲染；路由只认本文件的 `route`）。 */
export function UserPage({
	session,
	accounts,
	favorites,
	gameFavorites = EMPTY_GAME_FAVORITES,
	likes,
	preferences = { showR18: false },
	search,
}: {
	session: Awaited<ReturnType<typeof getSession>>;
	accounts: Awaited<ReturnType<typeof listAccounts>>["data"];
	favorites: Awaited<ReturnType<typeof getUserFavorites>>;
	gameFavorites?: Awaited<ReturnType<typeof getUserGameFavorites>>;
	likes: Awaited<ReturnType<typeof getUserLikes>>;
	preferences?: { showR18: boolean };
	search: UserSearch;
}) {
	const initialFavType: FavoriteCategory = isFavoriteCategory(search.favType)
		? search.favType
		: "topics";
	const initialFolderId =
		typeof search.folderId === "number" && search.folderId > 0
			? search.folderId
			: undefined;

	useSeedQueries([
		[["linked-accounts"], accounts],
		[["userFavorites", search.page], favorites],
		[
			["userGameFavorites", initialFolderId ?? null, search.page],
			gameFavorites,
		],
		[["userLikes", search.page], likes],
		[["userPreferences"], preferences],
	] as never);

	const queryClient = useQueryClient();
	const { error: errorCode, error_description: errorDescription } = search;
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [removingGameId, setRemovingGameId] = useState<string | null>(null);
	const [renameOpen, setRenameOpen] = useState(false);
	const [renameValue, setRenameValue] = useState("");
	const [renaming, setRenaming] = useState(false);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const showR18 = useSelector(r18Store, (s) => s.showR18);

	/**
	 * 页签 / 收藏分类 / 收藏夹 / 分页为页内状态：使用 `useShallowSearch` 写入浏览器历史并同步地址栏，
	 * 切换侧栏与收藏子页签不触发整页 SSR 重跑，同时支持浏览器前进/后退返回上一级收藏夹。
	 */
	const [{ tab, favType, folderId, page }, patchSearch] = useShallowSearch<{
		tab: UserTab;
		favType: FavoriteCategory;
		folderId?: number;
		page: number;
	}>(
		{
			tab: search.tab,
			favType: initialFavType,
			folderId: initialFolderId,
			page: search.page,
		},
		{ tab: "profile", favType: "topics", folderId: undefined, page: 1 },
		{
			historyMode: "push",
			parseFromLocation: parseUserLocationSearch,
		},
	);
	const activeFolderId =
		typeof folderId === "number" && folderId > 0 ? folderId : undefined;

	const { data: clientSession, refetch: refetchSession } =
		authClient.useSession();
	const user = clientSession?.user ?? session?.user;

	useEffect(() => {
		if (errorCode) {
			const message =
				errorMessages[errorCode] ??
				errorDescription ??
				`账户关联时发生错误（${errorCode}），请稍后重试或联系管理员喵～`;
			toast.error(message);
		}
	}, [errorCode, errorDescription]);

	const { data: favTopicData, isFetching: favTopicFetching } = useQuery({
		queryKey: ["userFavorites", page],
		queryFn: async () => await getUserFavorites({ data: { page, limit: 10 } }),
		staleTime: 0,
		refetchOnMount: "always",
	});
	const favTopicLoading = favTopicFetching && !favTopicData;

	const { data: favFoldersData, isFetching: favFoldersFetching } = useQuery({
		queryKey: ["gameFavoriteFolders"],
		queryFn: async () => (await getGameFavoriteFolders()) ?? EMPTY_GAME_FOLDERS,
		enabled: tab === "favorites",
		staleTime: 0,
		refetchOnMount: "always",
	});
	const favFolders = favFoldersData?.folders ?? [];
	const favFoldersLoading = favFoldersFetching && !favFoldersData;

	const { data: favGameData, isFetching: favGameFetching } = useQuery({
		queryKey: ["userGameFavorites", activeFolderId ?? null, page],
		queryFn: async () =>
			await getUserGameFavorites({
				data: { page, limit: 12, folderId: activeFolderId },
			}),
		enabled: tab === "favorites" && favType === "games" && !!activeFolderId,
		staleTime: 0,
		refetchOnMount: "always",
	});
	const favGameLoading = favGameFetching && !favGameData;

	const { data: likeData, isFetching: likeFetching } = useQuery({
		queryKey: ["userLikes", page],
		queryFn: async () => await getUserLikes({ data: { page, limit: 10 } }),
		staleTime: 0,
		refetchOnMount: "always",
	});
	const likeLoading = likeFetching && !likeData;

	const goPage = (next: number) => patchSearch({ page: next });

	const handleSelectTab = (nextTab: UserTab) => {
		if (!isUserTab(nextTab)) return;
		patchSearch({ tab: nextTab, folderId: undefined, page: 1 });
	};

	const handleSelectFavType = (nextFavType: unknown) => {
		if (!isFavoriteCategory(nextFavType)) return;
		patchSearch({ favType: nextFavType, folderId: undefined, page: 1 });
	};

	const handleOpenFolder = (nextFolderId: number) => {
		patchSearch({ favType: "games", folderId: nextFolderId, page: 1 });
	};

	const handleBackToFolders = () => {
		patchSearch({ favType: "games", folderId: undefined, page: 1 });
	};

	const handleRemoveFromFolder = async (
		gameId: string,
		targetFolderId: number,
	) => {
		if (removingGameId) return;
		setRemovingGameId(gameId);
		try {
			await removeGameFromFavoriteFolder({
				data: { gameId, folderId: targetFolderId },
			});
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["userGameFavorites"] }),
				queryClient.invalidateQueries({ queryKey: ["gameFavoriteFolders"] }),
				queryClient.invalidateQueries({
					queryKey: ["gameFavoriteStatus", gameId],
				}),
			]);
			toast.success("已从当前收藏夹移除喵～");
		} catch {
			toast.error("移除失败喵～等会儿再试试吧");
		} finally {
			setRemovingGameId(null);
		}
	};

	if (!user) return null;

	const topicFavTotal = Number(favTopicData?.total ?? favorites?.total ?? 0);
	const gameFavTotal = Number(
		favFoldersData?.totalGames ?? gameFavorites?.total ?? 0,
	);
	const activeFolder = activeFolderId
		? (favFolders.find((f) => f.id === activeFolderId) ??
			favGameData?.folder ??
			null)
		: null;
	const isViewingGameFolder =
		tab === "favorites" && favType === "games" && !!activeFolderId;
	const likeTotal = Number(likeData?.total ?? likes?.total ?? 0);
	const activeMeta = USER_TABS.find((item) => item.value === tab);

	const handleShareFolder = () => {
		if (!activeFolderId || typeof window === "undefined") return;
		const url = `${window.location.origin}/user/${encodeURIComponent(user.id)}?tab=favorites&favType=games&folderId=${activeFolderId}`;
		void shareFavoriteFolderLink(
			url,
			`${user.name ?? "用户"} 的收藏夹「${activeFolder?.name ?? "收藏夹"}」`,
		);
	};

	const handleOpenRenameDialog = () => {
		setRenameValue(activeFolder?.name ?? "");
		setRenameOpen(true);
	};

	const handleRenameFolder = async () => {
		if (!activeFolderId || renaming) return;
		const trimmed = renameValue.trim();
		if (!trimmed) {
			toast.error("收藏夹名称不能为空喵～");
			return;
		}
		setRenaming(true);
		try {
			await renameGameFavoriteFolder({
				data: { folderId: activeFolderId, name: trimmed },
			});
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["gameFavoriteFolders"] }),
				queryClient.invalidateQueries({ queryKey: ["userGameFavorites"] }),
			]);
			setRenameOpen(false);
			toast.success("收藏夹已重命名喵～");
		} catch (err) {
			toast.error(
				err instanceof Error && err.message
					? err.message
					: "重命名失败喵～请稍后重试",
			);
		} finally {
			setRenaming(false);
		}
	};

	const handleDeleteFolder = async () => {
		if (!activeFolderId || deleting) return;
		setDeleting(true);
		try {
			await deleteGameFavoriteFolder({ data: { folderId: activeFolderId } });
			setDeleteOpen(false);
			handleBackToFolders();
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["gameFavoriteFolders"] }),
				queryClient.invalidateQueries({ queryKey: ["userGameFavorites"] }),
			]);
			toast.success("收藏夹已删除喵～");
		} catch (err) {
			toast.error(
				err instanceof Error && err.message
					? err.message
					: "删除失败喵～请稍后重试",
			);
		} finally {
			setDeleting(false);
		}
	};

	const navProps = {
		user,
		activeTab: tab,
		onSelect: handleSelectTab,
		counts: {
			likes: likeTotal,
			favorites: topicFavTotal + gameFavTotal,
		},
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
						<BreadcrumbPage>个人中心</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>

			<div className="flex flex-1 gap-5 w-full min-h-0 min-w-0">
				{/* 桌面左侧栏：与 AI 问答页面一致的 260px 侧栏结构 */}
				<aside className="hidden pr-3 border-r md:flex md:flex-col md:w-[260px] shrink-0 border-border/60">
					<UserSidebarNav {...navProps} />
				</aside>

				{/* 移动端侧栏抽屉 */}
				<Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
					<SheetContent
						side="left"
						showCloseButton={false}
						className="flex flex-col p-0 w-[280px]"
					>
						<SheetTitle className="sr-only">个人中心导航</SheetTitle>
						<UserSidebarNav
							{...navProps}
							onAfterSelect={() => setSidebarOpen(false)}
						/>
					</SheetContent>
				</Sheet>

				{/* 右侧主内容区 */}
				<div className="flex flex-col flex-1 min-w-0 min-h-0">
					{/* 移动端顶栏：打开侧栏抽屉 + 当前栏目名 */}
					<div className="flex gap-2 items-center mb-3 shrink-0 md:hidden">
						<button
							type="button"
							aria-label="打开个人中心菜单"
							onClick={() => setSidebarOpen(true)}
							className="inline-flex justify-center items-center rounded-lg border border-border size-9"
						>
							<MenuIcon className="size-4" />
						</button>
						<span className="flex-1 text-sm font-medium truncate">
							{isViewingGameFolder
								? (activeFolder?.name ?? "收藏夹")
								: (activeMeta?.cardTitle ?? "个人中心")}
						</span>
					</div>

					{tab === "profile" ? (
						<UserSectionCard tab="profile">
							<ProfileTab user={user} onProfileUpdated={refetchSession} />
						</UserSectionCard>
					) : null}

					{tab === "security" ? (
						<UserSectionCard tab="security">
							<SecurityTab />
						</UserSectionCard>
					) : null}

					{tab === "preferences" ? (
						<UserSectionCard tab="preferences">
							<PreferencesTab />
						</UserSectionCard>
					) : null}

					{tab === "likes" ? (
						<UserSectionCard tab="likes">
							{likeLoading ? (
								<TopicListSkeleton />
							) : !likeData?.topics?.length ? (
								<EmptyState
									size="sm"
									icon={Heart}
									title="还没有喜欢任何帖子"
									description="看到喜欢的帖子点个赞，就会出现在这里"
									action={
										<Button
											variant="outline"
											render={<Link to="/topics" search={{ page: 1 }} />}
										>
											去论坛逛逛
										</Button>
									}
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
						</UserSectionCard>
					) : null}

					{tab === "favorites" ? (
						<Tabs
							value={favType}
							onValueChange={handleSelectFavType}
							className="w-full"
						>
							<UserSectionCard
								tab="favorites"
								title={
									isViewingGameFolder
										? (activeFolder?.name ?? "收藏夹")
										: undefined
								}
								description={
									isViewingGameFolder
										? `${activeFolder && "count" in activeFolder ? activeFolder.count : (favGameData?.total ?? 0)} 款游戏${activeFolder?.isDefault ? " · 默认收藏夹" : ""}`
										: undefined
								}
								headerRight={
									isViewingGameFolder ? (
										<DropdownMenu>
											<DropdownMenuTrigger
												aria-label="收藏夹更多操作"
												className="inline-flex justify-center items-center rounded-lg border border-border/60 size-8 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
											>
												<MoreHorizontal className="size-4" />
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												<DropdownMenuItem
													className="cursor-pointer"
													onClick={handleShareFolder}
												>
													<Share2 className="mr-2 size-4" />
													分享
												</DropdownMenuItem>
												<DropdownMenuItem
													className="cursor-pointer"
													onClick={handleOpenRenameDialog}
												>
													<Pencil className="mr-2 size-4" />
													重命名
												</DropdownMenuItem>
												<DropdownMenuItem
													className="text-destructive focus:text-destructive cursor-pointer"
													disabled={Boolean(activeFolder?.isDefault)}
													onClick={() => setDeleteOpen(true)}
												>
													<Trash2 className="mr-2 size-4" />
													{activeFolder?.isDefault
														? "删除（默认不可删）"
														: "删除"}
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									) : undefined
								}
							>
								{/* 收藏页顶部工具行：最左侧面包屑 + 右侧「帖子 / 游戏」切换器 */}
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
											description="在帖子详情页点收藏，这里就能找回来"
											action={
												<Button
													variant="outline"
													render={<Link to="/topics" search={{ page: 1 }} />}
												>
													去论坛逛逛
												</Button>
											}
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
												description="在游戏详情页封面下方点击收藏，即可创建或加入收藏夹"
												action={
													<Button
														variant="outline"
														render={<Link to="/games" />}
													>
														去游戏库逛逛
													</Button>
												}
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
											description="在游戏详情页点击收藏按钮，将游戏加入此收藏夹"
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
														<div key={game.id} className="relative group/fav">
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
															<DropdownMenu>
																<DropdownMenuTrigger
																	aria-label={`${title} 更多操作`}
																	className="flex justify-center items-center top-2 right-2 absolute z-10 rounded-full size-7 bg-background/85 text-foreground shadow-sm border border-border/60 backdrop-blur-sm transition-opacity hover:bg-background cursor-pointer"
																	onClick={(e) => {
																		e.preventDefault();
																		e.stopPropagation();
																	}}
																>
																	<MoreHorizontal className="size-4" />
																</DropdownMenuTrigger>
																<DropdownMenuContent align="end">
																	<DropdownMenuItem
																		className="text-destructive focus:text-destructive cursor-pointer"
																		disabled={removingGameId === game.id}
																		onClick={() =>
																			void handleRemoveFromFolder(
																				game.id,
																				activeFolderId,
																			)
																		}
																	>
																		<BookmarkX className="mr-2 size-4" />
																		取消收藏
																	</DropdownMenuItem>
																</DropdownMenuContent>
															</DropdownMenu>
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
							</UserSectionCard>
						</Tabs>
					) : null}
				</div>
			</div>

			{/* 重命名收藏夹弹窗 */}
			<Dialog open={renameOpen} onOpenChange={setRenameOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>重命名收藏夹</DialogTitle>
						<DialogDescription>
							为当前游戏收藏夹输入新的名称（最多 60 个字符）。
						</DialogDescription>
					</DialogHeader>
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void handleRenameFolder();
						}}
						className="space-y-4"
					>
						<Input
							value={renameValue}
							onChange={(e) => setRenameValue(e.target.value)}
							maxLength={60}
							placeholder="请输入收藏夹名称"
							autoFocus
						/>
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								onClick={() => setRenameOpen(false)}
								disabled={renaming}
							>
								取消
							</Button>
							<Button type="submit" disabled={renaming || !renameValue.trim()}>
								{renaming ? (
									<Loader2 className="size-4 animate-spin" />
								) : (
									"保存"
								)}
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>

			{/* 删除收藏夹确认弹窗 */}
			<AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>删除收藏夹</AlertDialogTitle>
						<AlertDialogDescription>
							确定要删除收藏夹「{activeFolder?.name ?? "当前收藏夹"}
							」吗？该收藏夹内的游戏收藏记录会一并移除，此操作不可撤销。
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={deleting}
							onClick={() => void handleDeleteFolder()}
						>
							{deleting ? (
								<Loader2 className="size-4 animate-spin" />
							) : (
								"确认删除"
							)}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/**
 * 路由 pending 骨架：与真实页共享左侧栏 + 右侧主内容区的双栏结构。
 */
export function UserPageSkeleton({
	tab,
	onTabChange,
}: {
	tab: UserSearch["tab"];
	onTabChange: (value: UserSearch["tab"]) => void;
}) {
	return (
		<div className="flex flex-col flex-1 pt-2 pb-6 w-full min-h-0">
			<Breadcrumb className="mb-3 w-full shrink-0">
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink render={<Link to="/" />}>首页</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbPage>个人中心</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>

			<div className="flex flex-1 gap-5 w-full min-h-0 min-w-0">
				<aside className="hidden pr-3 border-r md:flex md:flex-col md:w-[260px] shrink-0 border-border/60">
					<UserSidebarNav activeTab={tab} onSelect={onTabChange} />
				</aside>
				<div className="flex-1 min-w-0">
					<UserSectionCard tab={tab}>
						{tab === "profile" || tab === "security" ? (
							<FormSkeleton />
						) : (
							<TopicListSkeleton />
						)}
					</UserSectionCard>
				</div>
			</div>
		</div>
	);
}
