import { Message, MessageContent } from "@web/components/ai-elements/message";
import { ChatErrorCard } from "./chat-error-card";
import { ChatMarkdown } from "./chat-markdown";
import { ChatMessageActions } from "./chat-message-actions";
import { ChatSources } from "./chat-sources";
import { ChatStatusLine } from "./chat-status-line";
import type { AssistantDisplayItem } from "./chat-types";

type Props = {
	item: AssistantDisplayItem;
	question?: string;
	onRetry: () => void;
};

export function ChatAssistantMessage({ item, question, onRetry }: Props) {
	const isStreaming =
		item.status === "submitting" ||
		item.status === "searching" ||
		item.status === "streaming";
	const searchHref = question
		? `/games?q=${encodeURIComponent(question.slice(0, 80))}`
		: "/games";
	const showActions =
		item.status === "done" || item.status === "stopped" || item.status === "error";
	const showSources = item.sources.length > 0;

	return (
		<Message
			from="assistant"
			data-chat-assistant
			className="max-w-full gap-1.5 animate-in fade-in duration-150"
			aria-live="polite"
			aria-busy={isStreaming}
		>
			<MessageContent className="gap-1.5 w-full max-w-full overflow-visible">
				<ChatStatusLine
					lines={item.statusLines}
					active={item.status === "searching" || item.status === "submitting"}
				/>

				{item.status === "submitting" && item.text === "" ? (
					<p className="text-sm text-muted-foreground">正在检索…</p>
				) : null}

				{item.text ? <ChatMarkdown>{item.text}</ChatMarkdown> : null}
				{isStreaming && item.text ? (
					<span className="inline-block ml-0.5 w-2 h-4 align-middle bg-foreground/70 animate-pulse" />
				) : null}

				{item.status === "stopped" ? (
					<p className="mt-1 text-xs text-muted-foreground">已停止生成</p>
				) : null}

				{showSources ? <ChatSources items={item.sources} /> : null}

				{item.status === "no_results" ? (
					<p className="text-sm text-muted-foreground">
						没有找到相关游戏，换一种说法试试，或使用普通搜索。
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
