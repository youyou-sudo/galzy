import { ChatSurface } from "./chat-surface";

/** `/chat` 页面：完整版对话界面（含会话列表 / 移动顶栏），与悬浮面板共用 ChatSurface。 */
export function ChatPage() {
	return <ChatSurface variant="page" />;
}
