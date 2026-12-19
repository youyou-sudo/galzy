import { Link } from "@web/lib/nav";
import { Button, buttonVariants } from "@web/components/ui/button";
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

/** 单条回答操作行：复制 / 重试 / 普通搜索。 */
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
		<div className="flex flex-wrap gap-1 mt-2">
			{text.trim() ? (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					onClick={copy}
					aria-label="复制回答"
				>
					{copied ? <Check /> : <Copy />}
					复制
				</Button>
			) : null}
			{canRetry ? (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					onClick={onRetry}
					aria-label="重试"
				>
					<RotateCcw />
					重试
				</Button>
			) : null}
			<Link
				to={searchHref}
				className={cn(buttonVariants({ variant: "ghost", size: "xs" }))}
			>
				<Search />
				普通搜索
			</Link>
		</div>
	);
}
