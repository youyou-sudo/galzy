import { Link } from "@web/lib/nav";
import { AlertCircle, RotateCcw, Search } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button, buttonVariants } from "@web/components/ui/button";
import { cn } from "@web/lib/utils";
import type { ChatErrorInfo } from "./chat-types";

export function chatErrorText(code: string, fallback: string): string {
	switch (code) {
		case "user_rate_limited":
			return "问得太快了，请稍后再试";
		case "busy":
			return "上一个回答还在生成";
		case "rate_limited":
			return "现在问的人有点多，稍等一下再试";
		case "chat_disabled":
			return "AI 问答暂未开放";
		case "upstream_timeout":
			return "回答超时了，请重试";
		case "upstream_unavailable":
			return "AI 服务暂时不可用，可以先用普通搜索";
		case "context_too_long":
			return "这轮对话太长了，已开启新对话";
		case "internal_error":
			return "出了点问题，请稍后再试";
		default:
			return fallback || "出了点问题，请稍后再试";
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
