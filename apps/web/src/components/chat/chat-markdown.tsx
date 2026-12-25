import { MessageResponse } from "@web/components/ai-elements/message";
import { Link } from "@web/lib/nav";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

function safeUrl(url: string): string {
	const trimmed = url.trim();
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
	return "";
}

/**
 * AI 回答内的 Markdown 表格容器：
 * 高度超过半屏（50dvh）时启用纵向滚动条，并在可继续上/下滚动的方向显示深浅色自适应渐变遮罩。
 */
function ChatMarkdownTable({ children }: { children: ReactNode }) {
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const tableRef = useRef<HTMLTableElement | null>(null);
	const [canUp, setCanUp] = useState(false);
	const [canDown, setCanDown] = useState(false);

	const updateScrollState = useCallback(() => {
		const el = scrollerRef.current;
		if (!el) return;
		setCanUp(el.scrollTop > 2);
		setCanDown(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
	}, []);

	useEffect(() => {
		updateScrollState();
		const el = scrollerRef.current;
		const table = tableRef.current;
		if (!el) return;
		const onResize = () => updateScrollState();
		window.addEventListener("resize", onResize);
		const observer =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(onResize)
				: null;
		observer?.observe(el);
		if (table) observer?.observe(table);
		return () => {
			window.removeEventListener("resize", onResize);
			observer?.disconnect();
		};
	}, [updateScrollState]);

	return (
		<div
			data-chat-table
			className="overflow-hidden relative my-3 w-full rounded-xl border border-border/60 bg-card/30 not-prose"
		>
			<div
				ref={scrollerRef}
				onScroll={updateScrollState}
				data-fade-top={canUp ? "true" : undefined}
				data-fade-bottom={canDown ? "true" : undefined}
				className="overflow-auto max-h-[50dvh]"
			>
				<table
					ref={tableRef}
					className="w-full text-[13px] leading-[1.55] tabular-nums border-collapse"
				>
					{children}
				</table>
			</div>
			{canUp ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 top-9 z-10 h-6 bg-gradient-to-b from-card/90 via-card/45 to-transparent"
				/>
			) : null}
			{canDown ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-gradient-to-t from-card/95 via-card/65 to-transparent"
				/>
			) : null}
		</div>
	);
}

/**
 * 模型输出的安全 Markdown 渲染（Streamdown）：
 * - 禁用原始 HTML / 图片 / 脚本；
 * - 表格定制为圆角细边框卡片风格（超过半屏自动滚动并带渐变遮罩）；
 * - 站内单斜杠链接走 @web/lib/nav 的 Link，外链新标签打开。
 */
export function ChatMarkdown({ children }: { children: string }) {
	return (
		<MessageResponse
			className="max-w-none break-words prose prose-sm dark:prose-invert text-[15px] leading-[1.65] prose-p:my-2.5 prose-p:leading-[1.68] prose-pre:my-3 prose-ul:my-2.5 prose-ol:my-2.5 prose-li:my-0.5 prose-headings:tracking-tight"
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
					<ChatMarkdownTable>{tableChildren}</ChatMarkdownTable>
				),
				thead: ({ children: headChildren }) => (
					<thead className="sticky top-0 z-10 text-xs font-medium text-left border-b border-border/60 bg-card/90 backdrop-blur-sm text-muted-foreground">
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
								className="font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary"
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
