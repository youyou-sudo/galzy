import { Message, MessageContent } from "@web/components/ai-elements/message";
import { ChatDownloadCard } from "./chat-download-card";
import { linkifyChatEntities } from "./chat-entity-links";
import { ChatErrorCard } from "./chat-error-card";
import { ChatMarkdown } from "./chat-markdown";
import { ChatMessageActions } from "./chat-message-actions";
import { ChatSources } from "./chat-sources";
import { ChatStatusLine } from "./chat-status-line";
import { ChatTagRankingCard } from "./chat-tag-ranking";
import type { AssistantDisplayItem } from "./chat-types";

type Props = {
	item: AssistantDisplayItem;
	question?: string;
	onRetry: () => void;
};

/**
 * 将回复拆成「首段导语 + 后续正文」以便把富组件（热门标签榜 / 横向作品轮播）
 * 自然地嵌入在首段导语之后、详细表格与总结之前（对齐截图排版）。
 */
function splitIntroAndRest(
	text: string,
	hasRichWidget: boolean,
): { intro: string; rest: string } {
	if (!hasRichWidget || !text) return { intro: text, rest: "" };
	const match = text.match(/^([^\n]+)\n\n+([\s\S]+)$/);
	if (!match) return { intro: text, rest: "" };
	const firstLine = match[1].trim();
	// 首行本身就是表格、代码块或过长正文时不拆分，富组件放在底部
	if (
		!firstLine ||
		firstLine.length > 180 ||
		firstLine.startsWith("|") ||
		firstLine.startsWith("```")
	) {
		return { intro: text, rest: "" };
	}
	return { intro: match[1], rest: match[2] };
}

export function ChatAssistantMessage({ item, question, onRetry }: Props) {
	const isStreaming =
		item.status === "submitting" ||
		item.status === "searching" ||
		item.status === "streaming";
	const searchHref = question
		? `/games?q=${encodeURIComponent(question.slice(0, 80))}`
		: "/games";
	const showActions =
		item.status === "done" ||
		item.status === "stopped" ||
		item.status === "error";
	const showSources = item.sources.length > 0;
	const showTagRanking = !!item.tagRanking && item.tagRanking.items.length > 0;
	const showDownloads =
		!!item.downloads && item.downloads.games.some((g) => g.files.length > 0);
	const hasRichWidget = showSources || showTagRanking || showDownloads;

	const { intro, rest } = splitIntroAndRest(item.text, hasRichWidget);
	const linkedIntro = intro
		? linkifyChatEntities(intro, {
				sources: item.sources,
				tagRanking: item.tagRanking,
			})
		: "";
	const linkedRest = rest
		? linkifyChatEntities(rest, {
				sources: item.sources,
				tagRanking: item.tagRanking,
			})
		: "";

	const widgetsBlock = hasRichWidget ? (
		<>
			{showTagRanking && item.tagRanking ? (
				<ChatTagRankingCard widget={item.tagRanking} />
			) : null}
			{showDownloads && item.downloads ? (
				<ChatDownloadCard widget={item.downloads} />
			) : null}
			{showSources ? <ChatSources items={item.sources} /> : null}
		</>
	) : null;

	return (
		<Message
			from="assistant"
			data-chat-assistant
			className="gap-1.5 w-full max-w-full duration-150 animate-in fade-in"
			aria-live="polite"
			aria-busy={isStreaming}
		>
			<MessageContent className="overflow-visible gap-1.5 w-full max-w-full">
				<ChatStatusLine
					lines={item.statusLines}
					active={item.status === "searching" || item.status === "submitting"}
				/>

				{item.status === "submitting" && item.text === "" ? (
					<p className="text-sm text-muted-foreground">
						喵喵正在动小脑瓜思考和翻资料喵…
					</p>
				) : null}

				{linkedIntro ? <ChatMarkdown>{linkedIntro}</ChatMarkdown> : null}

				{widgetsBlock}

				{linkedRest ? <ChatMarkdown>{linkedRest}</ChatMarkdown> : null}

				{isStreaming && item.text ? (
					<span className="inline-block ml-0.5 w-2 h-4 align-middle animate-pulse bg-foreground/70" />
				) : null}

				{item.status === "stopped" ? (
					<p className="mt-1 text-xs text-muted-foreground">
						好哒，喵喵已经停下啦～
					</p>
				) : null}

				{item.status === "no_results" ? (
					<p className="text-sm text-muted-foreground">
						呜呜，站内游戏库里没翻到相关游戏喵…换种说法再问问喵喵，或者试试普通搜索吧～
					</p>
				) : null}

				{item.error ? (
					<ChatErrorCard
						error={item.error}
						onRetry={onRetry}
						searchHref={searchHref}
					/>
				) : null}

				{showActions && !item.error ? (
					<ChatMessageActions
						text={item.text}
						question={question}
						canRetry
						onRetry={onRetry}
					/>
				) : null}
			</MessageContent>
		</Message>
	);
}
