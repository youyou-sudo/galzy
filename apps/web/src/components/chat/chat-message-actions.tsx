import {
	MessageAction,
	MessageActions,
} from "@web/components/ai-elements/message";
import { Link } from "@web/lib/nav";
import { buttonVariants } from "@web/components/ui/button";
import { cn } from "@web/lib/utils";
import { Check, Copy, RotateCcw, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

type Props = {
	text: string;
	question?: string;
	canRetry: boolean;
	onRetry: () => void;
};

/** 单条回答操作行：复制 / 重试 / 普通搜索（MessageActions + MessageAction）。 */
export function ChatMessageActions({ text, question, canRetry, onRetry }: Props) {
	const [copied, setCopied] = useState(false);
	const searchHref = question
		? `/games?q=${encodeURIComponent(question.slice(0, 80))}`
		: "/games";

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			toast.success("已复制回答");
			setTimeout(() => setCopied(false), 1500);
		} catch {
			toast.error("复制失败");
		}
	};

	return (
		<MessageActions className="mt-2">
			{text.trim() ? (
				<MessageAction
					label="复制回答"
					tooltip="复制回答"
					onClick={copy}
				>
					{copied ? <Check /> : <Copy />}
				</MessageAction>
			) : null}
			{canRetry ? (
				<MessageAction label="重试" tooltip="重试" onClick={onRetry}>
					<RotateCcw />
				</MessageAction>
			) : null}
			<Link
				to={searchHref}
				className={cn(buttonVariants({ variant: "ghost", size: "xs" }))}
			>
				<Search />
				普通搜索
			</Link>
		</MessageActions>
	);
}
