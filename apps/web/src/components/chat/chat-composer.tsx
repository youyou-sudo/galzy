import { Link } from "@web/lib/nav";
import { Button, buttonVariants } from "@web/components/ui/button";
import { cn } from "@web/lib/utils";
import { Textarea } from "@web/components/ui/textarea";
import { LogIn, Send, Square } from "lucide-react";
import type { KeyboardEvent } from "react";
import { CHAT_LOGIN_URL } from "./chat-auth";

const MAX_CHARS = 2000;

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
};

/** 输入区：未登录显示登录按钮；生成中显示停止按钮（§5.3 / §6.2）。 */
export function ChatComposer({
	value,
	onChange,
	onSend,
	onStop,
	isGenerating,
	authenticated,
	cooldown,
	banner,
}: Props) {
	const tooLong = value.length > MAX_CHARS;
	const canSend =
		authenticated &&
		!isGenerating &&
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
		if (isCoarsePointer()) return;
		event.preventDefault();
		if (canSend) onSend();
	};

	if (!authenticated) {
		return (
			<div className="sticky bottom-0 z-10 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-background/95 backdrop-blur border-t border-border">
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

	return (
		<div className="sticky bottom-0 z-10 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-background/95 backdrop-blur border-t border-border">
			{banner ? (
				<p
					className="mb-2 text-xs text-amber-600 dark:text-amber-400"
					role="status"
				>
					{banner}
				</p>
			) : null}
			<div className="flex gap-2 items-end">
				<Textarea
					value={value}
					onChange={(event) => onChange(event.target.value)}
					onKeyDown={onKeyDown}
					placeholder="问点什么，比如：有没有时间循环题材的纯爱游戏？"
					rows={1}
					disabled={isGenerating}
					aria-label="输入问题"
					className="max-h-32 min-h-10 resize-none"
				/>
				{isGenerating ? (
					<Button
						type="button"
						size="icon"
						variant="outline"
						onClick={onStop}
						aria-label="停止生成"
					>
						<Square />
					</Button>
				) : (
					<Button
						type="button"
						size="icon"
						onClick={onSend}
						disabled={!canSend}
						aria-label="发送"
					>
						<Send />
					</Button>
				)}
			</div>
			<div className="flex justify-between mt-1 text-xs text-muted-foreground">
				<span>{tooLong ? "最多 2000 字" : ""}</span>
				{cooldown > 0 ? <span>请 {cooldown} 秒后再试</span> : null}
			</div>
		</div>
	);
}
