import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AdminPageHeader } from "@web/components/admin/admin-page-header";
import {
	Table,
	TableCard,
	TableScroll,
	TBody,
	Td,
	THead,
	Th,
	Tr,
} from "@web/components/admin/admin-table";
import {
	type AdminColumn,
	AdminDataTable,
	type AdminSort,
	DataTablePagination,
	DataTableToolbar,
} from "@web/components/admin/data-table";
import { EmptyState } from "@web/components/shared/empty-state";
import { Avatar, AvatarFallback } from "@web/components/ui/avatar";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Skeleton } from "@web/components/ui/skeleton";
import { useAdminTableState } from "@web/hooks/use-admin-table-state";
import {
	CHAT_STATS_DEFAULTS,
	CHAT_STATS_PAGE_SIZE,
	CHAT_STATS_SORT_LABEL,
	CHAT_STATS_TIMEZONE,
	CHAT_STATS_USERS_COLUMN_META,
	type ChatStatsSearch,
	type ChatUsageSeriesBucket,
	type ChatUsageSeriesResponse,
	type ChatUsageUserItem,
	type ChatUsageUsersResponse,
	chatStatsSeriesFilters,
	chatStatsUsersFilters,
	formatTokenCount,
	nextChatStatsSortPatch,
	resolveChatStatsRange,
} from "@web/lib/admin/chat-stats";
import { adminKeys } from "@web/lib/admin/query-keys";
import { useShallowSearch } from "@web/lib/admin/use-shallow-search";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import {
	adminGetChatUsageSeries,
	adminGetChatUsageUsers,
} from "@web/server/admin/chat";
import {
	ChartColumnIcon,
	CircleAlertIcon,
	RefreshCwIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

/**
 * Chat 用量统计页（docs/chat-page-spec.md §13.1.4）。
 *
 * 两块内容共用同一个时间段：
 * 1. 请求与 token：4 个汇总数字 + Asia/Shanghai 自然日分桶图 + 可选的按模型拆分；
 * 2. 用户用量排行：服务端排序 / 分页 / 昵称与邮箱搜索，游客与已删除合并为一行。
 *
 * 筛选、排序、分页状态走 useShallowSearch 写入地址栏，交互只重新请求对应 query，
 * 不触发 furin 导航、不整页刷新。
 */

const RANGE_PRESETS: Array<{
	value: ChatStatsSearch["range"];
	label: string;
}> = [
	{ value: "7d", label: "最近 7 天" },
	{ value: "30d", label: "最近 30 天" },
	{ value: "custom", label: "自定义" },
];

const MODEL_COLORS = [
	"var(--primary)",
	"#10b981",
	"#f59e0b",
	"#8b5cf6",
	"#ef4444",
	"#06b6d4",
	"#ec4899",
	"#84cc16",
];

function errorMessageOf(error: unknown): string {
	if (!error) return "请求数据时出错，请稍后重试。";
	if (typeof error === "string") return error;
	if (error instanceof Error)
		return error.message || "请求数据时出错，请稍后重试。";
	if (typeof error === "object" && "message" in error) {
		const message = (error as { message?: unknown }).message;
		if (typeof message === "string" && message) return message;
	}
	return "请求数据时出错，请稍后重试。";
}

function formatAbsoluteTime(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "-";
	return date.toLocaleString("zh-CN", {
		hour12: false,
		timeZone: CHAT_STATS_TIMEZONE,
	});
}

export default function ChatStatsPage({
	initialSearch,
}: {
	initialSearch: ChatStatsSearch;
}) {
	const [search, patchSearch] = useShallowSearch<ChatStatsSearch>(
		initialSearch,
		CHAT_STATS_DEFAULTS,
	);

	const range = resolveChatStatsRange(search);
	const seriesFilters = chatStatsSeriesFilters(search);
	const usersFilters = chatStatsUsersFilters(search);

	const seriesQuery = useQuery({
		queryKey: adminKeys.chatStatsSeries(seriesFilters),
		queryFn: async () =>
			(await adminGetChatUsageSeries({
				data: {
					from: seriesFilters.from,
					to: seriesFilters.to,
					splitBy: seriesFilters.splitBy,
				},
			})) as unknown as ChatUsageSeriesResponse,
		placeholderData: keepPreviousData,
	});

	const usersQuery = useQuery({
		queryKey: adminKeys.chatStatsUsers(usersFilters),
		queryFn: async () =>
			(await adminGetChatUsageUsers({
				data: {
					from: usersFilters.from,
					to: usersFilters.to,
					sort: usersFilters.sort,
					order: usersFilters.order,
					search: usersFilters.search || undefined,
					limit: usersFilters.limit,
					offset: usersFilters.offset,
				},
			})) as unknown as ChatUsageUsersResponse,
		placeholderData: keepPreviousData,
	});

	const setRangePreset = (preset: ChatStatsSearch["range"]) => {
		if (preset === "custom") {
			patchSearch({
				range: "custom",
				from: range.from,
				to: range.to,
				page: 1,
			});
			return;
		}
		patchSearch({ range: preset, from: "", to: "", page: 1 });
	};

	return (
		<div className="flex flex-col gap-6">
			<AdminPageHeader
				icon={ChartColumnIcon}
				eyebrow="系统"
				title="问答统计"
				description="按时间段查看 Chat 请求量与 token 用量，以及用户用量排行"
				actions={
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							void seriesQuery.refetch();
							void usersQuery.refetch();
						}}
					>
						<RefreshCwIcon className="size-3.5" />
						刷新
					</Button>
				}
			/>

			{/* ── 时间段选择 ─────────────────────────────────────── */}
			<div className="flex flex-col gap-3 p-3 bg-card rounded-2xl ring-1 ring-border/60 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4 sm:p-4">
				<div className="inline-flex gap-0.5 p-0.5 w-fit bg-muted rounded-lg">
					{RANGE_PRESETS.map((preset) => (
						<Button
							key={preset.value}
							variant={search.range === preset.value ? "default" : "ghost"}
							size="sm"
							className={cn(
								"h-7 px-3 rounded-md font-normal",
								search.range !== preset.value && "text-muted-foreground",
							)}
							aria-pressed={search.range === preset.value}
							onClick={() => setRangePreset(preset.value)}
						>
							{preset.label}
						</Button>
					))}
				</div>

				{search.range === "custom" ? (
					<div className="flex flex-wrap gap-2 items-center">
						<Input
							type="date"
							aria-label="开始日期"
							value={search.from}
							className="h-8 w-36 text-sm tabular-nums"
							onChange={(event) =>
								patchSearch({ from: event.target.value, page: 1 })
							}
						/>
						<span className="text-xs text-muted-foreground">至</span>
						<Input
							type="date"
							aria-label="结束日期"
							value={search.to}
							className="h-8 w-36 text-sm tabular-nums"
							onChange={(event) =>
								patchSearch({ to: event.target.value, page: 1 })
							}
						/>
					</div>
				) : (
					<span className="text-xs tabular-nums text-muted-foreground">
						{range.from} ~ {range.to}
					</span>
				)}

				<span className="text-xs text-muted-foreground sm:ml-auto">
					时区：{CHAT_STATS_TIMEZONE}
				</span>
			</div>

			{/* ── 第一块：请求与 token ───────────────────────────── */}
			<section className="flex flex-col gap-3">
				<div className="flex flex-wrap gap-2 items-center">
					<h2 className="text-sm font-semibold">请求与 token</h2>
					<Button
						variant={search.split === "model" ? "default" : "outline"}
						size="sm"
						className="h-8 rounded-lg font-normal sm:ml-auto"
						aria-pressed={search.split === "model"}
						onClick={() =>
							patchSearch({
								split: search.split === "model" ? "none" : "model",
							})
						}
					>
						按模型拆分
					</Button>
				</div>

				{seriesQuery.isLoading && !seriesQuery.data ? (
					<SeriesSkeleton />
				) : seriesQuery.error && !seriesQuery.data ? (
					<TableCard>
						<EmptyState
							icon={CircleAlertIcon}
							title="用量数据加载失败"
							description={errorMessageOf(seriesQuery.error)}
							size="sm"
							action={
								<Button
									variant="outline"
									size="sm"
									onClick={() => void seriesQuery.refetch()}
								>
									<RefreshCwIcon className="size-3.5" />
									重试
								</Button>
							}
						/>
					</TableCard>
				) : seriesQuery.data ? (
					<SeriesContent
						data={seriesQuery.data}
						split={search.split}
						isFetching={seriesQuery.isFetching && !seriesQuery.isLoading}
					/>
				) : null}
			</section>

			{/* ── 第二块：用户用量排行 ──────────────────────────── */}
			<section className="flex flex-col gap-3">
				<h2 className="text-sm font-semibold">用户用量排行</h2>
				<UsersRanking
					search={search}
					patchSearch={patchSearch}
					query={usersQuery}
				/>
			</section>
		</div>
	);
}

// ── 第一块内容 ────────────────────────────────────────────────

function SeriesSkeleton() {
	return (
		<div className="flex flex-col gap-4" aria-busy="true">
			<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
				{Array.from({ length: 4 }).map((_, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: 骨架卡无稳定 id
						key={index}
						className="flex flex-col gap-2 p-4 bg-card rounded-2xl ring-1 ring-border/60"
					>
						<Skeleton className="w-20 h-3" />
						<Skeleton className="w-28 h-7" />
					</div>
				))}
			</div>
			<div className="p-4 bg-card rounded-2xl ring-1 ring-border/60">
				<Skeleton className="w-full h-52" />
			</div>
		</div>
	);
}

function SummaryCard({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex flex-col gap-1 p-4 bg-card rounded-2xl ring-1 ring-border/60">
			<span className="text-xs text-muted-foreground">{label}</span>
			<span className="text-2xl font-semibold tabular-nums">{value}</span>
		</div>
	);
}

function SeriesContent({
	data,
	split,
	isFetching,
}: {
	data: ChatUsageSeriesResponse;
	split: ChatStatsSearch["split"];
	isFetching: boolean;
}) {
	const hasRequests = data.totals.requests > 0;
	const modelNames = useMemo(() => {
		const names = new Set<string>();
		for (const bucket of data.buckets) {
			for (const item of bucket.models ?? []) names.add(item.model);
		}
		for (const item of data.models ?? []) names.add(item.model);
		return [...names].sort((a, b) => a.localeCompare(b));
	}, [data]);
	const modelColor = useMemo(
		() =>
			new Map(
				modelNames.map((name, index) => [
					name,
					MODEL_COLORS[index % MODEL_COLORS.length] ?? "var(--primary)",
				]),
			),
		[modelNames],
	);

	return (
		<div
			className={cn(
				"flex flex-col gap-4 transition-opacity duration-200",
				isFetching && "opacity-70",
			)}
			aria-busy={isFetching}
		>
			<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
				<SummaryCard
					label="请求数"
					value={formatTokenCount(data.totals.requests)}
				/>
				<SummaryCard
					label="prompt tokens"
					value={formatTokenCount(data.totals.promptTokens)}
				/>
				<SummaryCard
					label="completion tokens"
					value={formatTokenCount(data.totals.completionTokens)}
				/>
				<SummaryCard
					label="total tokens"
					value={formatTokenCount(data.totals.totalTokens)}
				/>
			</div>

			<TableCard>
				<div className="flex flex-col gap-4 p-4">
					<div className="flex flex-wrap gap-2 items-baseline justify-between">
						<h3 className="text-xs font-medium text-muted-foreground">
							按日分桶（{data.range.from} ~ {data.range.to}）
						</h3>
						{split === "model" && modelNames.length > 0 && (
							<div className="flex flex-wrap gap-x-3 gap-y-1 items-center">
								{modelNames.map((name) => (
									<span
										key={name}
										className="inline-flex gap-1.5 items-center text-[11px] text-muted-foreground"
									>
										<span
											className="size-2.5 rounded-sm shrink-0"
											style={{
												backgroundColor:
													modelColor.get(name) ?? "var(--primary)",
											}}
										/>
										{name || "（未指定模型）"}
									</span>
								))}
							</div>
						)}
					</div>

					{hasRequests ? (
						<UsageBarChart
							buckets={data.buckets}
							split={split}
							modelColor={modelColor}
						/>
					) : (
						<EmptyState
							icon={ChartColumnIcon}
							title="所选时间段没有请求"
							description="换一个时间段，或放宽到最近 30 天再看看"
							size="sm"
						/>
					)}
				</div>
			</TableCard>

			{split === "model" && data.models && data.models.length > 0 && (
				<TableCard>
					<div className="px-4 py-3 text-xs font-medium border-b border-border/60 text-muted-foreground">
						区间按模型汇总
					</div>
					<TableScroll>
						<Table minWidth="min-w-[560px]">
							<THead>
								<Tr>
									<Th>模型</Th>
									<Th align="right">请求数</Th>
									<Th align="right">prompt tokens</Th>
									<Th align="right">completion tokens</Th>
									<Th align="right">total tokens</Th>
								</Tr>
							</THead>
							<TBody>
								{data.models.map((item) => (
									<Tr key={item.model || "__empty__"}>
										<Td>
											<span className="inline-flex gap-1.5 items-center">
												<span
													className="size-2.5 rounded-sm shrink-0"
													style={{
														backgroundColor:
															modelColor.get(item.model) ?? "var(--primary)",
													}}
												/>
												<span className="font-medium">
													{item.model || "（未指定模型）"}
												</span>
											</span>
										</Td>
										<Td align="right" className="tabular-nums">
											{formatTokenCount(item.requests)}
										</Td>
										<Td align="right" className="tabular-nums">
											{formatTokenCount(item.promptTokens)}
										</Td>
										<Td align="right" className="tabular-nums">
											{formatTokenCount(item.completionTokens)}
										</Td>
										<Td align="right" className="font-medium tabular-nums">
											{formatTokenCount(item.totalTokens)}
										</Td>
									</Tr>
								))}
							</TBody>
						</Table>
					</TableScroll>
				</TableCard>
			)}
		</div>
	);
}

function UsageBarChart({
	buckets,
	split,
	modelColor,
}: {
	buckets: ChatUsageSeriesBucket[];
	split: ChatStatsSearch["split"];
	modelColor: Map<string, string>;
}) {
	const max = Math.max(1, ...buckets.map((bucket) => bucket.totalTokens));

	return (
		<div className="overflow-x-auto w-full">
			<div
				className="flex gap-1 items-end h-52 min-w-full pt-2"
				role="img"
				aria-label="按日 token 用量柱状图"
			>
				{buckets.map((bucket) => {
					const heightPct = (bucket.totalTokens / max) * 100;
					const title = [
						bucket.date,
						`请求数：${formatTokenCount(bucket.requests)}`,
						`prompt tokens：${formatTokenCount(bucket.promptTokens)}`,
						`completion tokens：${formatTokenCount(bucket.completionTokens)}`,
						`total tokens：${formatTokenCount(bucket.totalTokens)}`,
						...(split === "model" && bucket.models?.length
							? bucket.models.map(
									(item) =>
										`${item.model || "（未指定模型）"}：${formatTokenCount(item.totalTokens)}`,
								)
							: []),
					].join("\n");
					const segments = bucket.models?.filter(
						(item) => item.totalTokens > 0,
					);

					return (
						<div
							key={bucket.date}
							className="flex flex-col flex-1 items-center gap-1 min-w-4"
							title={title}
						>
							<div className="flex flex-col justify-end w-full max-w-10 h-40">
								{bucket.totalTokens > 0 ? (
									<div
										className="flex flex-col justify-end w-full rounded-t-sm overflow-hidden"
										style={{ height: `${Math.max(heightPct, 1)}%` }}
									>
										{split === "model" && segments && segments.length > 0 ? (
											segments.map((item) => (
												<div
													key={item.model || "__empty__"}
													style={{
														height: `${(item.totalTokens / (bucket.totalTokens || 1)) * 100}%`,
														backgroundColor:
															modelColor.get(item.model) ?? "var(--primary)",
													}}
												/>
											))
										) : (
											<div
												className="w-full h-full rounded-t-sm"
												style={{ backgroundColor: "var(--primary)" }}
											/>
										)}
									</div>
								) : (
									<div className="w-full h-px bg-border" />
								)}
							</div>
							<span className="text-[10px] tabular-nums text-muted-foreground whitespace-nowrap">
								{bucket.date.slice(5)}
							</span>
						</div>
					);
				})}
			</div>
		</div>
	);
}

// ── 第二块：用户排行 ──────────────────────────────────────────

type UsersQueryLike = {
	data?: ChatUsageUsersResponse;
	isLoading: boolean;
	isFetching: boolean;
	error: unknown;
	refetch: () => unknown;
};

function UsersRanking({
	search,
	patchSearch,
	query,
}: {
	search: ChatStatsSearch;
	patchSearch: (patch: Partial<ChatStatsSearch>) => void;
	query: UsersQueryLike;
}) {
	const [searchInput, setSearchInput] = useState(search.search);

	// 搜索防抖 300ms：输入停止后才落 URL / 重新请求，并回到第 1 页
	useEffect(() => {
		if (searchInput === search.search) return;
		const timer = setTimeout(() => {
			patchSearch({ search: searchInput.trim(), page: 1 });
		}, 300);
		return () => clearTimeout(timer);
	}, [searchInput, search.search, patchSearch]);

	// 外部清空搜索（重置按钮）时同步输入框
	useEffect(() => {
		if (search.search === "") setSearchInput("");
	}, [search.search]);

	const table = useAdminTableState({
		storageKey: "chat-stats",
		defaultPageSize: CHAT_STATS_PAGE_SIZE,
		columns: CHAT_STATS_USERS_COLUMN_META,
	});

	const items = query.data?.items ?? [];
	const total = Number(query.data?.total ?? 0);
	const pageCount = Math.max(1, Math.ceil(total / CHAT_STATS_PAGE_SIZE));

	// 数据变短或深链带旧页码时回落到最后一页，避免停在空页
	useEffect(() => {
		if (search.page > pageCount) patchSearch({ page: pageCount });
	}, [search.page, pageCount, patchSearch]);

	const columns: AdminColumn<ChatUsageUserItem>[] = [
		{
			id: "user",
			header: "用户",
			mobile: "title",
			cell: (item) => {
				const isGuest = item.userId === null;
				const avatar = (
					<Avatar className="size-8 shrink-0">
						<AvatarFallback className="text-xs">
							{isGuest ? (
								<UsersIcon className="size-3.5" />
							) : (
								item.name.slice(0, 1) || "用"
							)}
						</AvatarFallback>
					</Avatar>
				);
				const text = (
					<div className="flex flex-col min-w-0">
						<span className="text-sm font-medium truncate">{item.name}</span>
						{isGuest ? (
							<span className="text-xs text-muted-foreground">
								游客与已删除账号合并统计
							</span>
						) : (
							<span className="text-xs break-all text-muted-foreground">
								{item.email}
							</span>
						)}
					</div>
				);

				if (isGuest) {
					return (
						<div className="flex gap-2.5 items-center min-w-0">
							{avatar}
							{text}
						</div>
					);
				}

				const href = item.email
					? `/admin/users?searchField=email&searchValue=${encodeURIComponent(item.email)}`
					: `/admin/users?searchField=name&searchValue=${encodeURIComponent(item.name)}`;
				return (
					<Link
						to={href}
						className="flex gap-2.5 items-center min-w-0 rounded-md transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
						title={`查看用户 ${item.name}`}
					>
						{avatar}
						{text}
					</Link>
				);
			},
		},
		{
			id: "requests",
			header: "请求数",
			label: CHAT_STATS_SORT_LABEL.requests,
			sortable: true,
			align: "right",
			mobile: "meta",
			cell: (item) => (
				<span className="tabular-nums">{formatTokenCount(item.requests)}</span>
			),
		},
		{
			id: "promptTokens",
			header: "prompt tokens",
			label: CHAT_STATS_SORT_LABEL.promptTokens,
			sortable: true,
			align: "right",
			cell: (item) => (
				<span className="tabular-nums">
					{formatTokenCount(item.promptTokens)}
				</span>
			),
		},
		{
			id: "completionTokens",
			header: "completion tokens",
			label: CHAT_STATS_SORT_LABEL.completionTokens,
			sortable: true,
			align: "right",
			cell: (item) => (
				<span className="tabular-nums">
					{formatTokenCount(item.completionTokens)}
				</span>
			),
		},
		{
			id: "totalTokens",
			header: "total tokens",
			label: CHAT_STATS_SORT_LABEL.totalTokens,
			sortable: true,
			align: "right",
			mobile: "meta",
			cell: (item) => (
				<span className="font-medium tabular-nums">
					{formatTokenCount(item.totalTokens)}
				</span>
			),
		},
		{
			id: "lastUsedAt",
			header: "最后使用时间",
			label: CHAT_STATS_SORT_LABEL.lastUsedAt,
			sortable: true,
			align: "right",
			cell: (item) => (
				<span
					className="text-xs whitespace-nowrap tabular-nums text-muted-foreground"
					title={item.lastUsedAt}
				>
					{formatAbsoluteTime(item.lastUsedAt)}
				</span>
			),
		},
	];

	const sort: AdminSort = {
		id: search.sort,
		desc: search.order === "desc",
	};
	const hasSearch = search.search.trim().length > 0;

	return (
		<AdminDataTable
			columns={columns}
			rows={items}
			getRowId={(item) => item.userId ?? "__guest__"}
			isLoading={query.isLoading}
			isFetching={query.isFetching && !query.isLoading}
			skeletonRows={8}
			minWidth="min-w-[860px]"
			density={table.density}
			error={query.error}
			onRetry={() => void query.refetch()}
			errorTitle="用户排行加载失败"
			visibleColumnIds={table.visibleColumnIds}
			sort={sort}
			onSortChange={(next) => patchSearch(nextChatStatsSortPatch(next))}
			empty={{
				icon: UsersIcon,
				title: hasSearch ? "没有匹配的用户" : "所选时间段没有请求",
				description: hasSearch
					? "换个昵称或邮箱关键词再试试"
					: "换一个时间段，或放宽到最近 30 天再看看",
			}}
			toolbar={
				<DataTableToolbar
					search={{
						value: searchInput,
						onChange: (value) => {
							setSearchInput(value);
							if (!value && search.search !== "") {
								patchSearch({ search: "", page: 1 });
							}
						},
						onSubmit: (value) => patchSearch({ search: value.trim(), page: 1 }),
						placeholder: "搜索昵称或邮箱…",
						ariaLabel: "搜索昵称或邮箱",
					}}
					isFiltered={hasSearch}
					onReset={() => {
						setSearchInput("");
						patchSearch({ search: "", page: 1 });
					}}
					visibility={table.visibility}
					density={table.density}
					onDensityChange={table.setDensity}
				/>
			}
			footer={
				<DataTablePagination
					page={search.page}
					pageCount={pageCount}
					total={total}
					pageSize={CHAT_STATS_PAGE_SIZE}
					pageSizeOptions={[CHAT_STATS_PAGE_SIZE]}
					onPageChange={(page) => patchSearch({ page })}
				/>
			}
		/>
	);
}
