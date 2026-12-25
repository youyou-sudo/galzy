import { cn } from "@web/lib/utils";
import type { ComponentProps } from "react";

// Typography components for react-markdown
export const MarkdownComponents = {
	h1: ({ className, ...props }: ComponentProps<"h1">) => (
		<h1
			className={cn(
				"mt-8 mb-2.5 text-2xl leading-[1.28] font-semibold tracking-[-0.025em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h2: ({ className, ...props }: ComponentProps<"h2">) => (
		<h2
			className={cn(
				"mt-7 mb-2 text-xl leading-[1.32] font-semibold tracking-[-0.02em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h3: ({ className, ...props }: ComponentProps<"h3">) => (
		<h3
			className={cn(
				"mt-6 mb-1.5 text-lg leading-snug font-semibold tracking-[-0.015em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h4: ({ className, ...props }: ComponentProps<"h4">) => (
		<h4
			className={cn(
				"mt-5 mb-1 text-base leading-snug font-semibold tracking-[-0.01em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h5: ({ className, ...props }: ComponentProps<"h5">) => (
		<h5
			className={cn(
				"mt-4 mb-1 text-sm leading-snug font-semibold scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h6: ({ className, ...props }: ComponentProps<"h6">) => (
		<h6
			className={cn(
				"mt-4 mb-1 text-sm leading-snug font-semibold text-muted-foreground scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	p: ({ className, ...props }: ComponentProps<"p">) => (
		<p
			className={cn(
				"leading-[1.75] text-pretty not-first:mt-4 [h1+&]:mt-1.5 [h2+&]:mt-1.5 [h3+&]:mt-1 [h4+&]:mt-1 [h5+&]:mt-1 [h6+&]:mt-1",
				className,
			)}
			{...props}
		/>
	),
	ul: ({ className, ...props }: ComponentProps<"ul">) => (
		<ul
			className={cn(
				"my-4 ml-6 list-disc leading-[1.75] [&>li]:mt-1.5",
				className,
			)}
			{...props}
		/>
	),
	ol: ({ className, ...props }: ComponentProps<"ol">) => (
		<ol
			className={cn(
				"my-4 ml-6 list-decimal leading-[1.75] [&>li]:mt-1.5",
				className,
			)}
			{...props}
		/>
	),
	li: ({ className, ...props }: ComponentProps<"li">) => (
		<li className={cn("text-pretty", className)} {...props} />
	),
	blockquote: ({ className, ...props }: ComponentProps<"blockquote">) => (
		<blockquote
			className={cn(
				"pl-4 my-5 leading-[1.75] text-muted-foreground border-l-2 border-border/80",
				className,
			)}
			{...props}
		/>
	),
	img: ({ className, alt, ...props }: ComponentProps<"img">) => (
		<img
			className={cn("rounded-xl", className)}
			alt={alt}
			loading="lazy"
			decoding="async"
			{...props}
		/>
	),
	hr: ({ ...props }) => <hr className="my-6 border-border/60" {...props} />,
	table: ({ className, ...props }: ComponentProps<"table">) => (
		<div className="galzy-table-wrap overflow-x-auto my-5 w-full rounded-xl border border-border/60">
			<table
				className={cn("w-full text-sm tabular-nums border-collapse", className)}
				{...props}
			/>
		</div>
	),
	tr: ({ className, ...props }: ComponentProps<"tr">) => (
		<tr
			className={cn(
				"p-0 m-0 border-b border-border/50 last:border-b-0 transition-colors hover:bg-muted/30",
				className,
			)}
			{...props}
		/>
	),
	th: ({ className, ...props }: ComponentProps<"th">) => (
		<th
			className={cn(
				"px-3.5 py-2 text-xs font-medium text-left text-muted-foreground bg-muted/40 border-b border-border/60 [[align=center]]:text-center [[align=right]]:text-right",
				className,
			)}
			{...props}
		/>
	),
	td: ({ className, ...props }: ComponentProps<"td">) => (
		<td
			className={cn(
				"px-3.5 py-2 text-left [[align=center]]:text-center [[align=right]]:text-right",
				className,
			)}
			{...props}
		/>
	),
	pre: ({ className, ...props }: ComponentProps<"pre">) => (
		<pre
			className={cn(
				"overflow-x-auto p-4 my-5 font-mono text-[13px] leading-[1.6] bg-muted/70 rounded-xl border border-border/60",
				className,
			)}
			{...props}
		/>
	),
	code: ({ className, ...props }: ComponentProps<"code">) => (
		<code
			className={cn(
				"relative px-1.5 py-0.5 font-mono text-[0.875em] font-normal bg-muted/80 rounded-md [pre_&]:p-0 [pre_&]:text-[13px] [pre_&]:leading-[1.6] [pre_&]:bg-transparent [pre_&]:rounded-none",
				className,
			)}
			{...props}
		/>
	),
	a: ({ className, ...props }: ComponentProps<"a">) => (
		<a
			className={cn(
				"font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary hover:text-primary/85",
				className,
			)}
			{...props}
		/>
	),
	strong: ({ className, ...props }: ComponentProps<"strong">) => (
		<strong className={cn("font-semibold", className)} {...props} />
	),
	em: ({ className, ...props }: ComponentProps<"em">) => (
		<em className={cn("italic", className)} {...props} />
	),
};

/**
 * 文章正文（攻略 / 帖子）排版：标题缩放到页面标题（text-2xl）之下，
 * 采用「上松下紧」的亲密性留白区分层级，无需底部分隔线。
 */
export const ArticleMarkdownComponents = {
	...MarkdownComponents,
	h1: ({ className, ...props }: ComponentProps<"h1">) => (
		<h1
			className={cn(
				"mt-7 mb-2 text-xl leading-[1.3] font-semibold tracking-[-0.02em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h2: ({ className, ...props }: ComponentProps<"h2">) => (
		<h2
			className={cn(
				"mt-7 mb-2 text-lg leading-[1.34] font-semibold tracking-[-0.015em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h3: ({ className, ...props }: ComponentProps<"h3">) => (
		<h3
			className={cn(
				"mt-6 mb-1.5 text-base leading-snug font-semibold tracking-[-0.01em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h4: ({ className, ...props }: ComponentProps<"h4">) => (
		<h4
			className={cn(
				"mt-5 mb-1 text-sm leading-snug font-semibold tracking-[-0.005em] text-balance scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h5: ({ className, ...props }: ComponentProps<"h5">) => (
		<h5
			className={cn(
				"mt-4 mb-1 text-sm leading-snug font-semibold scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
	h6: ({ className, ...props }: ComponentProps<"h6">) => (
		<h6
			className={cn(
				"mt-4 mb-1 text-sm leading-snug font-semibold text-muted-foreground scroll-m-20 first:mt-0",
				className,
			)}
			{...props}
		/>
	),
};
