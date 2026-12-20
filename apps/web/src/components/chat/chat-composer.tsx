import {
	PromptInput,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTextarea,
} from "@web/components/ai-elements/prompt-input";
import { Link } from "@web/lib/nav";
import { buttonVariants } from "@web/components/ui/button";
import { cn } from "@web/lib/utils";
import { LogIn } from "lucide-react";
import type { KeyboardEvent } from "react";
import { CHAT_LOGIN_URL } from "./chat-auth";

const MAX_CHARS = 2000;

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
 * 输入区：AI Elements PromptInput（只取文本输入部分：PromptInput / PromptInputTextarea /
 * PromptInputFooter / PromptInputSubmit，不装附件、截图、语音、模型选择器、工具菜单）。
 * 游客可直接提问并显示剩余次数；到限或游客功能关闭时替换为登录提示（规格 §5.3 / §6.3）。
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
	const tooLong = value.length > MAX_CHARS;
	const guestBlocked = !authenticated && (guestDisabled || guestLimitReached);
	const canSend =
		!guestBlocked &&
		!isGenerating &&
		!conversationLoading &&
		cooldown <= 0 &&
		value.trim().length > 0 &&
		!tooLong;

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Escape" && isGenerating) {
			event.preventDefault();
			onStop();
			return;
		}
		if (event.key !== "Enter" || event.shiftKey) return;
		if (event.nativeEvent.isComposing) return;
		if (isCoarsePointer()) {
			// 移动端 Enter 换行（PromptInputTextarea 内部默认 Enter 提交，
			// 这里先 preventDefault 让它跳过内部提交并手动插入换行）。
			event.preventDefault();
			onChange(`${value}\n`);
			return;
		}
		// 桌面端 Enter 由 PromptInputTextarea 内部 requestSubmit 触发表单提交
	};

	if (!authenticated && guestDisabled) {
		return (
			<div
				data-chat-composer
				className="sticky bottom-0 z-10 shrink-0 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-background/95 backdrop-blur border-t border-border"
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
				className="sticky bottom-0 z-10 shrink-0 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-background/95 backdrop-blur border-t border-border"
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
			className="sticky bottom-0 z-10 shrink-0 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-background/95 backdrop-blur border-t border-border"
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
							<Link
								to={CHAT_LOGIN_URL}
								className="underline text-foreground"
							>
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
					className="max-h-32 min-h-10 text-sm"
				/>
				<PromptInputFooter>
					<div className="flex justify-between w-full text-xs text-muted-foreground">
						<span aria-live="polite">
							{tooLong ? (
								"最多 2000 字"
							) : !authenticated && guestQuota ? (
								`游客剩余 ${guestQuota.remaining}/${guestQuota.limit} 次`
							) : (
								""
							)}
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
