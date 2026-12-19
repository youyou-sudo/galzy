import { Suggestion, Suggestions } from "@web/components/ai-elements/suggestion";
import { Sparkles } from "lucide-react";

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
			<Suggestions className="flex-wrap justify-center gap-2 mt-6 w-full whitespace-normal">
				{CHAT_SAMPLE_QUESTIONS.map((question) => (
					<Suggestion
						key={question}
						suggestion={question}
						onClick={onPick}
						disabled={disabled}
						className="h-auto max-w-full py-2 text-left whitespace-normal rounded-xl"
					>
						{question}
					</Suggestion>
				))}
			</Suggestions>
		</div>
	);
}
