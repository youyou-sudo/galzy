import { MessageResponse } from "@web/components/ai-elements/message";
import { Link } from "@web/lib/nav";

function safeUrl(url: string): string {
	const trimmed = url.trim();
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
	return "";
}

/**
 * 模型输出的安全 Markdown 渲染（Streamdown）：
 * - 禁用原始 HTML / 图片 / 脚本；
 * - 表格定制为圆角细边框卡片风格（对齐截图视觉）；
 * - 站内单斜杠链接走 @web/lib/nav 的 Link，外链新标签打开。
 */
export function ChatMarkdown({ children }: { children: string }) {
	return (
		<MessageResponse
			className="max-w-none break-words prose prose-sm dark:prose-invert prose-p:my-2 prose-pre:my-2 prose-ul:my-2 prose-ol:my-2"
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
				table: ({ children: tableChildren }) => (
					<div className="overflow-x-auto my-3 w-full rounded-xl border border-border/60 bg-card/30 not-prose">
						<table className="w-full text-sm border-collapse">
							{tableChildren}
						</table>
					</div>
				),
				thead: ({ children: headChildren }) => (
					<thead className="text-xs font-medium text-left border-b border-border/60 bg-muted/25 text-muted-foreground">
						{headChildren}
					</thead>
				),
				tbody: ({ children: bodyChildren }) => (
					<tbody className="divide-y divide-border/40">{bodyChildren}</tbody>
				),
				tr: ({ children: rowChildren }) => (
					<tr className="transition-colors hover:bg-muted/20">{rowChildren}</tr>
				),
				th: ({ children: cellChildren }) => (
					<th className="px-4 py-2.5 font-medium">{cellChildren}</th>
				),
				td: ({ children: cellChildren }) => (
					<td className="px-4 py-2.5 text-foreground">{cellChildren}</td>
				),
				a: ({ href, children: linkChildren }) => {
					const target = typeof href === "string" ? href.trim() : "";
					if (target.startsWith("/") && !target.startsWith("//")) {
						return (
							<Link
								to={target}
								className="font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary"
							>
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
								className="underline text-primary"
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
