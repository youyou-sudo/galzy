import { Message, MessageContent } from "@web/components/ai-elements/message";

export function ChatUserMessage({ content }: { content: string }) {
	return (
		<Message from="user" className="max-w-[85%] animate-in fade-in duration-150">
			<MessageContent className="whitespace-pre-wrap break-words">
				{content}
			</MessageContent>
		</Message>
	);
}
