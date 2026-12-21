import { defineRoute } from "@teyik0/furin";
import { ChatPage } from "@web/components/chat/chat-page";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@web/components/shared/breadcrumb";
import { Link } from "@web/lib/nav";
import { seoMeta } from "@web/lib/seo";

export const route = defineRoute("/chat/")
	.config({ mode: "ssr" })
	.head(
		() =>
			seoMeta({
				title: "AI 问答 | GalZY",
				description: "用自然语言问站内游戏库",
				path: "/chat",
				noindex: true,
			}) as never,
	)
	.page(() => (
		<div className="flex flex-col flex-1 pt-2 pb-0 md:pb-3 w-full min-h-0">
			<Breadcrumb className="mb-2.5 w-full shrink-0">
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
