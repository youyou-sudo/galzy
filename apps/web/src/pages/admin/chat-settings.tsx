import { defineRoute } from "@teyik0/furin";
import { AdminPageHeader } from "@web/components/admin/admin-page-header";
import { ModelConfigTab } from "@web/components/admin/meilisearch/model-config-tab";
import { seoMeta } from "@web/lib/seo";
import { SparklesIcon } from "lucide-react";

const ADMIN_TITLE = "管理后台 | GalZY - Galgame 资源站";

export const route = defineRoute("/admin/chat-settings")
	.config({ mode: "ssr" })
	.head(() => seoMeta({ title: ADMIN_TITLE, noindex: true }))
	.page(() => (
		<div className="flex flex-col gap-6">
			<AdminPageHeader
				icon={SparklesIcon}
				eyebrow="系统"
				title="AI 问答配置"
				description="独立管理 Chat 对话大模型接口、系统提示词、站点资料与启用状态（与 Meilisearch Embedders 分开配置）"
			/>
			<ModelConfigTab />
		</div>
	));
