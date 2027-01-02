import { defineRoute } from "@teyik0/furin";
import { AdminPageHeader } from "@web/components/admin/admin-page-header";
import { EmbeddersTab } from "@web/components/admin/meilisearch/embedders-tab";
import { IndexesTab } from "@web/components/admin/meilisearch/indexes-tab";
import { OverviewTab } from "@web/components/admin/meilisearch/overview-tab";
import { PropertiesTab } from "@web/components/admin/meilisearch/properties-tab";
import { SearchableTab } from "@web/components/admin/meilisearch/searchable-tab";
import type { IndexType } from "@web/components/admin/meilisearch/types";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@web/components/ui/select";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@web/components/ui/tabs";
import { useShallowSearch } from "@web/lib/admin/use-shallow-search";
import { seoMeta } from "@web/lib/seo";
import {
	BracesIcon,
	DatabaseIcon,
	ListIcon,
	SearchIcon,
	ServerIcon,
} from "lucide-react";
import { useState } from "react";
import * as z from "zod/mini";

const MEILI_TABS = [
	"indexes",
	"searchable",
	"properties",
	"embedders",
] as const;

type MeiliTab = (typeof MEILI_TABS)[number];

const meiliSearchSchema = z.object({
	indexType: z._default(
		z.optional(z.enum(["game", "tag", "producer"])),
		"game",
	),
	// 兼容旧链接中的 tab=overview，页面内回落到默认管理标签
	tab: z._default(z.optional(z.enum(["overview", ...MEILI_TABS])), "indexes"),
});

type MeiliSearch = z.infer<typeof meiliSearchSchema>;

const MEILI_SEARCH_DEFAULTS: MeiliSearch = {
	indexType: "game",
	tab: "indexes",
};

const ADMIN_TITLE = "管理后台 | GalZY - Galgame 资源站";

export const route = defineRoute("/admin/meilisearch")
	.config({ mode: "ssr", query: meiliSearchSchema })
	.head(() => seoMeta({ title: ADMIN_TITLE, noindex: true }))
	.page(({ query }) => <MeilisearchPage initialQuery={query} />);

function MeilisearchPage({ initialQuery }: { initialQuery: MeiliSearch }) {
	const [query, patchSearch] = useShallowSearch<MeiliSearch>(
		initialQuery,
		MEILI_SEARCH_DEFAULTS,
	);
	const { indexType } = query;
	const activeTab: MeiliTab = query.tab === "overview" ? "indexes" : query.tab;

	const [visitedTabs, setVisitedTabs] = useState<Set<MeiliTab>>(
		() => new Set<MeiliTab>([activeTab]),
	);

	const handleTabChange = (value: string | number | null) => {
		if (typeof value !== "string") return;
		const nextTab = value as MeiliTab;
		setVisitedTabs((previous) => {
			if (previous.has(nextTab)) return previous;
			const next = new Set(previous);
			next.add(nextTab);
			return next;
		});
		patchSearch({ tab: nextTab });
	};

	return (
		<div className="flex flex-col gap-6">
			<AdminPageHeader
				icon={DatabaseIcon}
				eyebrow="系统"
				title="Meilisearch 管理"
				description="管理 Meilisearch 搜索引擎的索引、属性与 Embedders（AI 问答对话模型请在「AI 问答配置」中独立设置）"
			/>

			{/* 顶部：全局总览（所有索引及其状态） */}
			<section aria-label="索引总览" className="flex flex-col gap-3">
				<div className="flex gap-2 items-center">
					<ServerIcon className="size-4 text-muted-foreground" />
					<h2 className="text-sm font-semibold">索引总览</h2>
					<span className="text-xs text-muted-foreground">
						所有索引的文档规模与实时状态
					</span>
				</div>
				<OverviewTab
					activeIndexType={indexType}
					onSelectIndex={(next) => patchSearch({ indexType: next })}
				/>
			</section>

			{/* 下方：分层后的索引配置与管理区（右上角切换器控制当前管理的索引） */}
			<section
				aria-label="索引配置与管理"
				className="flex flex-col gap-4 pt-6 border-t border-border/60"
			>
				<div className="flex flex-wrap gap-3 justify-between items-center">
					<div>
						<h2 className="text-sm font-semibold">索引配置与管理</h2>
						<p className="mt-0.5 text-xs text-muted-foreground">
							通过右侧切换器选择索引，管理对应索引的重建日志、搜索属性与字段列表
						</p>
					</div>
					<div className="flex gap-2 items-center shrink-0">
						<span className="text-xs text-muted-foreground">当前索引</span>
						<Select
							value={indexType}
							onValueChange={(value) =>
								patchSearch({ indexType: value as IndexType })
							}
						>
							<SelectTrigger size="sm" className="w-36">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="game">游戏索引</SelectItem>
								<SelectItem value="tag">标签索引</SelectItem>
								<SelectItem value="producer">厂商索引</SelectItem>
							</SelectContent>
						</Select>
					</div>
				</div>

				<Tabs
					value={activeTab}
					onValueChange={handleTabChange}
					className="w-full"
				>
					<div className="overflow-x-auto pb-[5px] -mb-[5px] max-w-full">
						<TabsList variant="line">
							<TabsTrigger value="indexes">
								<DatabaseIcon className="size-4" />
								索引管理
							</TabsTrigger>
							<TabsTrigger value="searchable">
								<SearchIcon className="size-4" />
								搜索属性
							</TabsTrigger>
							<TabsTrigger value="properties">
								<ListIcon className="size-4" />
								属性列表
							</TabsTrigger>
							<TabsTrigger value="embedders">
								<BracesIcon className="size-4" />
								Embedders
							</TabsTrigger>
						</TabsList>
					</div>

					<TabsContent value="indexes" keepMounted className="mt-4">
						{visitedTabs.has("indexes") && <IndexesTab indexType={indexType} />}
					</TabsContent>
					<TabsContent value="searchable" keepMounted className="mt-4">
						{visitedTabs.has("searchable") && (
							<SearchableTab indexType={indexType} />
						)}
					</TabsContent>
					<TabsContent value="properties" keepMounted className="mt-4">
						{visitedTabs.has("properties") && (
							<PropertiesTab indexType={indexType} />
						)}
					</TabsContent>
					<TabsContent value="embedders" keepMounted className="mt-4">
						{visitedTabs.has("embedders") && <EmbeddersTab />}
					</TabsContent>
				</Tabs>
			</section>
		</div>
	);
}
