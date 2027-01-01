import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@web/components/ui/button";
import { useAuthSession } from "@web/lib/use-auth-session";
import { cn } from "@web/lib/utils";
import { getGameFavoriteStatus, toggleGameFavorite } from "@web/server/game";
import { Bookmark } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

export type GameFavoriteStatus = {
	gameId: string;
	favorited: boolean;
	favoriteCount: number;
};

/**
 * 游戏条目封面下方的「收藏」按钮：
 * - 位于「下载 / 正版购买」按钮行下方，占满封面列宽；
 * - 点击时执行乐观更新（立即翻转收藏态与计数），请求失败自动回滚并提示。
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
	const pendingRef = useRef(false);
	const [pending, setPending] = useState(false);

	const queryKey = ["gameFavoriteStatus", gameId] as const;

	const { data } = useQuery<GameFavoriteStatus>({
		queryKey,
		queryFn: async () => {
			const res = await getGameFavoriteStatus({ data: { id: gameId } });
			return {
				gameId: res?.gameId ?? gameId,
				favorited: Boolean(res?.favorited),
				favoriteCount: Number(res?.favoriteCount ?? 0),
			};
		},
		staleTime: 60_000,
	});

	const favorited = Boolean(data?.favorited);
	const favoriteCount = Number(data?.favoriteCount ?? 0);

	const handleToggle = async () => {
		if (pendingRef.current) return;
		if (!sessionPending && !session?.user) {
			toast.error("请先登录后再收藏作品喵～");
			return;
		}

		pendingRef.current = true;
		setPending(true);

		const previous = queryClient.getQueryData<GameFavoriteStatus>(queryKey);
		const previousFavorited = Boolean(previous?.favorited);
		const previousCount = Number(previous?.favoriteCount ?? 0);
		const nextFavorited = !previousFavorited;
		const nextCount = Math.max(0, previousCount + (nextFavorited ? 1 : -1));

		// 乐观更新：先翻转状态与计数，接口失败时回滚
		queryClient.setQueryData<GameFavoriteStatus>(queryKey, {
			gameId: previous?.gameId ?? gameId,
			favorited: nextFavorited,
			favoriteCount: nextCount,
		});

		try {
			const res = await toggleGameFavorite({ data: { id: gameId } });
			const confirmedFavorited =
				typeof res?.favorited === "boolean" ? res.favorited : nextFavorited;
			const confirmedCount =
				typeof res?.favoriteCount === "number" ? res.favoriteCount : nextCount;

			queryClient.setQueryData<GameFavoriteStatus>(queryKey, {
				gameId: res?.gameId ?? gameId,
				favorited: confirmedFavorited,
				favoriteCount: confirmedCount,
			});
			void queryClient.invalidateQueries({ queryKey: ["userGameFavorites"] });

			toast.success(
				confirmedFavorited
					? "收藏成功喵～在个人中心的收藏里就能找到它啦"
					: "已取消收藏喵～",
			);
		} catch {
			queryClient.setQueryData<GameFavoriteStatus>(queryKey, {
				gameId: previous?.gameId ?? gameId,
				favorited: previousFavorited,
				favoriteCount: previousCount,
			});
			toast.error("收藏失败喵～等会儿再试试吧");
		} finally {
			pendingRef.current = false;
			setPending(false);
		}
	};

	return (
		<Button
			type="button"
			variant={favorited ? "secondary" : "outline"}
			aria-pressed={favorited}
			data-game-favorite-button=""
			disabled={pending}
			onClick={() => void handleToggle()}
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
				<span className="text-xs opacity-75 tabular-nums">{favoriteCount}</span>
			) : null}
		</Button>
	);
}
