import {
	PromptInput,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTextarea,
} from "@web/components/ai-elements/prompt-input";
import { buttonVariants } from "@web/components/ui/button";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { LogIn } from "lucide-react";
import type { KeyboardEvent } from "react";
import { CHAT_LOGIN_URL } from "./chat-auth";

export type GuestQuotaInfo = {
	limit: number;
	used: number;
	remaining: number;
};

function isCoarsePointer(): boolean {
	if (typeof window === "undefined" || !window.matchMedia) return false;
	return window.matchMedia("(pointer: coarse)").matches;
}

type Props = {
	value: string;
	onChange: (value: string) => void;
	onSend: () => void;
	onStop: () => void;
	isGenerating: boolean;
	authenticated: boolean;
	cooldown: number;
	banner: string | null;
	guestQuota?: GuestQuotaInfo | null;
	guestLimitReached?: boolean;
	guestDisabled?: boolean;
	bannerLink?: boolean;
	conversationLoading?: boolean;
};

/**
 * 输入区：放开原先 2000 字长度限制（超长对话由后端在 300K tokens 时自动压缩上下文）。
 */
export function ChatComposer({
	value,
	onChange,
	onSend,
	onStop,
	isGenerating,
	authenticated,
	cooldown,
	banner,
	guestQuota = null,
	guestLimitReached = false,
	guestDisabled = false,
	bannerLink = false,
	conversationLoading = false,
}: Props) {
	const guestBlocked = !authenticated && (guestDisabled || guestLimitReached);
	const canSend =
		!guestBlocked &&
		!isGenerating &&
		!conversationLoading &&
		cooldown <= 0 &&
		value.trim().length > 0;

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Escape" && isGenerating) {
			event.preventDefault();
			onStop();
			return;
		}
		if (event.key !== "Enter" || event.shiftKey) return;
		if (event.nativeEvent.isComposing) return;
		if (isCoarsePointer()) {
			event.preventDefault();
			onChange(`${value}\n`);
			return;
		}
	};

	if (!authenticated && guestDisabled) {
		return (
			<div
				data-chat-composer
				className="pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shrink-0 bg-background/95 backdrop-blur border-t border-border"
			>
				<div className="flex flex-col gap-2 items-center">
					<p className="text-sm text-muted-foreground">登录后即可提问</p>
					<Link
						to={CHAT_LOGIN_URL}
						className={cn(buttonVariants({ size: "lg" }))}
					>
						<LogIn />
						登录后提问
					</Link>
				</div>
			</div>
		);
	}

	if (!authenticated && guestLimitReached) {
		return (
			<div
				data-chat-composer
				className="pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shrink-0 bg-background/95 backdrop-blur border-t border-border"
			>
				<div className="flex flex-col gap-2 items-center text-center">
					<p className="text-sm font-medium">游客提问次数已用完</p>
					<p className="text-xs text-muted-foreground">
						登录或注册后可以继续提问
					</p>
					<Link
						to={CHAT_LOGIN_URL}
						className={cn(buttonVariants({ size: "lg" }))}
					>
						<LogIn />
						登录 / 注册
					</Link>
					<p className="text-[11px] text-muted-foreground">
						已聊过的内容仍保存在这台设备上
					</p>
				</div>
			</div>
		);
	}

	return (
		<div
			data-chat-composer
			className="pt-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shrink-0 bg-background/95 backdrop-blur border-t border-border/60"
		>
			{banner ? (
				<p
					className="mb-2 text-xs text-amber-600 dark:text-amber-400"
					role="status"
				>
					{banner}
					{bannerLink ? (
						<>
							{" "}
							<Link to={CHAT_LOGIN_URL} className="underline text-foreground">
								去登录
							</Link>
						</>
					) : null}
				</p>
			) : null}
			<PromptInput
				className="w-full"
				onSubmit={({ text }) => {
					if (!canSend) return;
					if (text.trim().length === 0) return;
					onSend();
				}}
			>
				<PromptInputTextarea
					value={value}
					onChange={(event) => onChange(event.target.value)}
					onKeyDown={onKeyDown}
					placeholder="问点什么，比如：有没有时间循环题材的纯爱游戏？"
					disabled={isGenerating || conversationLoading}
					aria-label="输入问题"
					className="max-h-36 min-h-10 text-sm"
				/>
				<PromptInputFooter>
					<div className="flex justify-between w-full text-xs text-muted-foreground">
						<span aria-live="polite">
							{!authenticated && guestQuota
								? `游客剩余 ${guestQuota.remaining}/${guestQuota.limit} 次`
								: ""}
						</span>
						{cooldown > 0 ? <span>请 {cooldown} 秒后再试</span> : null}
					</div>
					<PromptInputSubmit
						status={isGenerating ? "streaming" : "ready"}
						onStop={onStop}
						disabled={isGenerating ? false : !canSend}
						aria-label={isGenerating ? "停止生成" : "发送"}
					/>
				</PromptInputFooter>
			</PromptInput>
		</div>
	);
}
