import { ChatAssistantMessage } from "./chat-assistant-message";
import type { DisplayItem } from "./chat-types";
import { ChatUserMessage } from "./chat-user-message";

type Props = {
	items: DisplayItem[];
	onRetry: (assistantId: string) => void;
	questionFor: (assistantId: string) => string | undefined;
};

export function ChatMessages({ items, onRetry, questionFor }: Props) {
	return (
		<div className="flex flex-col gap-5">
			{items.map((item) =>
				item.role === "user" ? (
					<ChatUserMessage key={item.id} content={item.content} />
				) : (
					<ChatAssistantMessage
						key={item.id}
						item={item}
						question={questionFor(item.id)}
						onRetry={() => onRetry(item.id)}
					/>
				),
			)}
		</div>
	);
}
