import { MessageResponse } from "@web/components/ai-elements/message";
import { Link } from "@web/lib/nav";

function safeUrl(url: string): string {
	const trimmed = url.trim();
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
	return "";
}

/**
 * 模型输出的安全 Markdown 渲染（§5.5），使用 AI Elements 的 MessageResponse（Streamdown）。
 * - 不挂 rehype-raw：原始 HTML 保持转义文本，不成为 DOM；
 * - 禁用图片（disallowedElements + img 组件兜底）；
 * - urlTransform 只放行 http(s) 与站内单斜杠路径，javascript: 等危险协议不生成可点 href；
 * - 外链带 target=_blank + rel=noopener noreferrer nofollow，站内链接走 @web/lib/nav 的 Link。
 */
export function ChatMarkdown({ children }: { children: string }) {
	return (
		<MessageResponse
			className="prose prose-sm dark:prose-invert max-w-none break-words prose-p:my-2 prose-pre:my-2 prose-ul:my-2 prose-ol:my-2"
			disallowedElements={[
				"img",
				"script",
				"style",
				"iframe",
				"object",
				"embed",
			]}
			urlTransform={safeUrl}
			components={{
				img: () => null,
				a: ({ href, children: linkChildren }) => {
					const target = typeof href === "string" ? href.trim() : "";
					if (target.startsWith("/") && !target.startsWith("//")) {
						return (
							<Link to={target} className="text-primary underline">
								{linkChildren}
							</Link>
						);
					}
					if (/^https?:\/\//i.test(target)) {
						return (
							<a
								href={target}
								target="_blank"
								rel="noopener noreferrer nofollow"
								className="text-primary underline"
							>
								{linkChildren}
							</a>
						);
					}
					return <span>{linkChildren}</span>;
				},
			}}
		>
			{children}
		</MessageResponse>
	);
}
