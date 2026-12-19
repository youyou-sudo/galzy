import { Link } from "@web/lib/nav";
import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

function isSafeExternal(href: string): boolean {
	return /^https?:\/\//i.test(href);
}

function isInternalPath(href: string): boolean {
	return href.startsWith("/") && !href.startsWith("//");
}

/**
 * 模型输出的安全 Markdown 渲染（§5.5）：
 * 不挂 rehype-raw，原始 HTML 不会变成 DOM；图片一律不渲染；
 * 链接只允许 http(s) 或站内单斜杠路径，javascript: 等危险协议不生成可点 href。
 */
export function ChatMarkdown({ children }: { children: string }) {
	return (
		<div className="prose prose-sm dark:prose-invert max-w-none break-words prose-p:my-2 prose-pre:my-2 prose-ul:my-2 prose-ol:my-2">
			<Markdown
				remarkPlugins={[remarkGfm, remarkBreaks]}
				components={{
					img: () => null,
					a: ({ href, children: linkChildren }) => {
						const target = typeof href === "string" ? href.trim() : "";
						if (isInternalPath(target)) {
							return (
								<Link to={target} className="text-primary underline">
									{linkChildren}
								</Link>
							);
						}
						if (isSafeExternal(target)) {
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
			</Markdown>
		</div>
	);
}
