import { defineRoute } from "@teyik0/furin";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@web/components/shared/breadcrumb";
import { ChatPage } from "@web/components/chat/chat-page";
import { seoMeta } from "@web/lib/seo";
import { Link } from "@web/lib/nav";

export const route = defineRoute("/chat/")
	.config({ mode: "ssr" })
	.head(() =>
		seoMeta({
			title: "AI 问答 | GalZY",
			description: "用自然语言问站内游戏库",
			path: "/chat",
			noindex: true,
		}) as never,
	)
	.page(() => (
		<div className="px-4 py-4">
			<Breadcrumb className="mx-auto mb-4 max-w-3xl">
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink render={<Link to="/" />}>首页</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbPage>AI 问答</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>
			<ChatPage />
		</div>
	));
