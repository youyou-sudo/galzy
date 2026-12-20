import { Button, buttonVariants } from "@web/components/ui/button";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { AlertCircle, RotateCcw, Search } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ChatErrorInfo } from "./chat-types";

export function chatErrorText(code: string, fallback: string): string {
	switch (code) {
		case "user_daily_limit_reached":
			return "唔…喵～，今天的次数已经榨不出来了喵～，明天再来找喵喵吧";
		case "user_rate_limited":
			return "问得太快啦喵～，让喵喵喘口气再试吧";
		case "busy":
			return "唔…上一个回答喵喵还在努力写呢，等一下下喵～";
		case "rate_limited":
			return "现在来 rua 喵喵的人太多啦，稍等一下再试喵～";
		case "chat_disabled":
			return "喵喵正在午睡中，AI 问答暂未开放喵～";
		case "upstream_timeout":
			return "呜呜，喵喵想太久超时了，再点一次重试吧喵～";
		case "upstream_unavailable":
			return "喵呜…AI 大脑暂时掉线了，先用普通搜索找找看吧喵～";
		case "context_too_long":
			return "这轮聊得太长啦，喵喵小脑袋装不下，已帮你开启新对话喵～";
		case "internal_error":
			return "呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～";
		default:
			return fallback || "呜呜，喵喵好像不小心绊了一跤，稍后再试吧喵～";
	}
}

type Props = {
	error: ChatErrorInfo;
	onRetry?: () => void;
	searchHref?: string;
	showSearch?: boolean;
};

/** 助手块错误/降级卡片（§6.6）：文案 + 重试 + 普通搜索。 */
export function ChatErrorCard({
	error,
	onRetry,
	searchHref,
	showSearch = true,
}: Props) {
	const retryRef = useRef<HTMLButtonElement>(null);
	const message = chatErrorText(error.code, error.message);
	const canRetry = error.retryable && !!onRetry;

	useEffect(() => {
		retryRef.current?.focus();
	}, [error.code, error.message]);

	return (
		<div
			className="flex flex-col gap-3 p-3 mt-2 rounded-xl border border-destructive/30 bg-destructive/5"
			role="alert"
		>
			<div className="flex gap-2 items-start text-sm">
				<AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
				<div className="min-w-0">
					<p>{message}</p>
					{error.code === "internal_error" && error.requestId ? (
						<p className="mt-1 text-xs text-muted-foreground break-all">
							requestId: {error.requestId}
						</p>
					) : null}
				</div>
			</div>
			<div className="flex flex-wrap gap-2">
				{canRetry ? (
					<Button
						ref={retryRef}
						type="button"
						variant="outline"
						size="sm"
						onClick={onRetry}
					>
						<RotateCcw />
						重试
					</Button>
				) : null}
				{showSearch && searchHref ? (
					<Link
						to={searchHref}
						className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
					>
						<Search />
						普通搜索
					</Link>
				) : null}
			</div>
		</div>
	);
}
