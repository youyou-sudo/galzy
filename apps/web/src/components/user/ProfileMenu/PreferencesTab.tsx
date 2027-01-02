import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { cn } from "@web/lib/utils";
import { getUserPreferences, updateUserPreferences } from "@web/server/users";
import { r18Actions, r18Store } from "@web/stores/r18Store";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

/**
 * 个性设置面板：当前仅展示账户级 R18 内容显示开关。
 * 预留列表式结构，便于后续接入跨平台关联账号偏好联动。
 */
export default function PreferencesTab() {
	const queryClient = useQueryClient();
	const storeShowR18 = useSelector(r18Store, (s) => s.showR18);
	const [saving, setSaving] = useState(false);

	const { data: prefs } = useQuery({
		queryKey: ["userPreferences"],
		queryFn: async () => await getUserPreferences(),
		staleTime: 60_000,
	});

	// 服务端偏好就绪后同步到前端 r18Store，确保账户开关与顶栏状态一致
	useEffect(() => {
		if (typeof prefs?.showR18 === "boolean") {
			r18Actions.set(prefs.showR18);
		}
	}, [prefs?.showR18]);

	const showR18 =
		typeof prefs?.showR18 === "boolean" ? prefs.showR18 : storeShowR18;

	const handleToggleR18 = async () => {
		if (saving) return;
		const next = !showR18;
		const prev = showR18;
		setSaving(true);
		r18Actions.set(next);
		queryClient.setQueryData(["userPreferences"], { showR18: next });
		try {
			const updated = await updateUserPreferences({ data: { showR18: next } });
			const finalValue = updated?.showR18 ?? next;
			r18Actions.set(finalValue);
			queryClient.setQueryData(["userPreferences"], { showR18: finalValue });
			toast.success(
				finalValue
					? "已开启 R18 内容显示喵～"
					: "已关闭 R18 内容显示，进入健康模式喵～",
			);
		} catch {
			r18Actions.set(prev);
			queryClient.setQueryData(["userPreferences"], { showR18: prev });
			toast.error("保存设置失败喵～请稍后重试");
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="divide-y divide-border/60">
			<div className="flex gap-4 justify-between items-center py-2 first:pt-0 last:pb-0">
				<div className="flex gap-3 items-start min-w-0">
					<div
						className={cn(
							"flex justify-center items-center mt-0.5 rounded-lg size-9 shrink-0 transition-colors",
							showR18
								? "bg-pink-500/10 text-pink-500"
								: "bg-muted text-muted-foreground",
						)}
					>
						{showR18 ? (
							<Eye className="size-4" aria-hidden="true" />
						) : (
							<EyeOff className="size-4" aria-hidden="true" />
						)}
					</div>
					<div className="min-w-0">
						<div className="flex gap-2 items-center">
							<p className="text-sm font-medium text-foreground">
								R18 内容显示
							</p>
							<span
								className={cn(
									"px-1.5 py-0.5 text-[11px] rounded-md font-medium",
									showR18
										? "bg-pink-500/10 text-pink-600 dark:text-pink-400"
										: "bg-muted text-muted-foreground",
								)}
							>
								{showR18 ? "已开启" : "已关闭"}
							</span>
						</div>
						<p className="mt-1 text-xs leading-relaxed text-muted-foreground">
							开启后将展示 R18
							游戏封面与相关条目；关闭时默认过滤与模糊敏感内容。该设置会同步保存至当前账户。
						</p>
					</div>
				</div>

				<button
					type="button"
					role="switch"
					aria-checked={showR18}
					aria-label="R18 内容显示开关"
					disabled={saving}
					onClick={() => void handleToggleR18()}
					className={cn(
						"relative inline-flex items-center shrink-0 h-6 w-11 rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed",
						showR18 ? "bg-primary" : "bg-input",
					)}
				>
					<span
						className={cn(
							"pointer-events-none flex justify-center items-center rounded-full bg-background shadow-sm ring-0 transition-transform size-5",
							showR18 ? "translate-x-5" : "translate-x-0",
						)}
					>
						{saving ? (
							<Loader2 className="size-3 animate-spin text-muted-foreground" />
						) : null}
					</span>
				</button>
			</div>
		</div>
	);
}
