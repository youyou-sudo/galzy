import { Sparkles } from "lucide-react";
import { Button } from "@web/components/ui/button";

export const CHAT_SAMPLE_QUESTIONS = [
	"有没有类似《CLANNAD》的校园日常向纯爱游戏？",
	"最近一年评分最高的悬疑向作品有哪些？",
	"推荐几款 10 小时以内能通关的短篇 Galgame。",
	"有哪些讲时间循环或轮回题材的作品？",
] as const;

type Props = {
	onPick: (question: string) => void;
	disabled?: boolean;
};

export function ChatEmpty({ onPick, disabled }: Props) {
	return (
		<div className="flex flex-col justify-center items-center py-10 text-center">
			<div className="flex justify-center items-center mb-4 size-12 text-primary bg-primary/10 rounded-2xl">
				<Sparkles className="size-6" />
			</div>
			<h2 className="text-xl font-semibold">问问 GalZY</h2>
			<p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
				用自然语言找游戏、问设定、要推荐。回答基于站内游戏库检索，引用的条目可点开查看。
			</p>
			<div className="grid grid-cols-1 gap-2 mt-6 w-full sm:grid-cols-2">
				{CHAT_SAMPLE_QUESTIONS.map((question) => (
					<Button
						key={question}
						type="button"
						variant="outline"
						disabled={disabled}
						className="justify-start h-auto py-3 text-left whitespace-normal"
						onClick={() => onPick(question)}
					>
						{question}
					</Button>
				))}
			</div>
		</div>
	);
}
