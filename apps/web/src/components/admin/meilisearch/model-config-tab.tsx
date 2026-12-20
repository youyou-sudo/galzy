import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusPill } from "@web/components/admin/admin-table";
import { ConfirmDialog } from "@web/components/admin/confirm-dialog";
import { Button } from "@web/components/ui/button";
import { Card, CardContent, CardHeader } from "@web/components/ui/card";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldLabel,
	FieldTitle,
} from "@web/components/ui/field";
import { Input } from "@web/components/ui/input";
import { Separator } from "@web/components/ui/separator";
import { Toggle } from "@web/components/ui/toggle";
import { adminKeys } from "@web/lib/admin/query-keys";
import { cn } from "@web/lib/utils";
import {
	getChatAiSettings,
	updateChatAiSettings,
} from "@web/server/admin/meilisearch";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	InfoIcon,
	RotateCcwIcon,
	SaveIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	CardSkeleton,
	ErrorDisplay,
	extractError,
	ignoreAbort,
	Panel,
	SectionHeader,
} from "./shared";
import type { ChatAiSettingsData, ChatAiSettingsSync } from "./types";

/** 提交给服务端的部分更新载荷（与 updateChatAiSettings 的 validator 对齐）。 */
type ChatAiSettingsPayload = {
	enabled: boolean;
	apiBase: string;
	/** undefined = 保留已保存密钥；"" = 清空；非空 = 覆盖。 */
	apiKey?: string;
	chatModel: string;
	embeddingModel: string;
	/** 改生效 embeddingModel 时必须为 true（服务端门禁，否则 409）。 */
	confirmEmbeddingModelChange?: boolean;
};

function parseSync(raw: unknown): ChatAiSettingsSync | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const value = raw as { ok?: unknown; issues?: unknown };
	if (typeof value.ok !== "boolean") return undefined;
	return {
		ok: value.ok,
		issues: Array.isArray(value.issues) ? value.issues.map(String) : [],
	};
}

function parseSettings(raw: unknown): ChatAiSettingsData | null {
	if (!raw || typeof raw !== "object") return null;
	const value = raw as Partial<ChatAiSettingsData>;
	if (typeof value.apiBase !== "string") return null;
	return {
		enabled: Boolean(value.enabled),
		apiBase: value.apiBase,
		chatModel: typeof value.chatModel === "string" ? value.chatModel : "",
		embeddingModel:
			typeof value.embeddingModel === "string" ? value.embeddingModel : "",
		hasApiKey: Boolean(value.hasApiKey),
		configured: Boolean(value.configured),
		updatedAt: value.updatedAt ?? null,
		sync: parseSync(value.sync),
	};
}

export function ModelConfigTab() {
	const queryClient = useQueryClient();
	const { data, isLoading, isFetching, error, refetch } = useQuery({
		queryKey: adminKeys.meiliChatSettings(),
		queryFn: ignoreAbort(getChatAiSettings),
	});

	// 表单状态
	const [enabled, setEnabled] = useState(false);
	const [apiBase, setApiBase] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [clearKey, setClearKey] = useState(false);
	const [chatModel, setChatModel] = useState("");
	const [embeddingModel, setEmbeddingModel] = useState("");

	// 最近一次保存返回的同步结果；GET 返回的 sync 也用于顶部告警条
	const [lastSync, setLastSync] = useState<ChatAiSettingsSync | null>(null);
	const [rebuildNotice, setRebuildNotice] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [pendingPayload, setPendingPayload] =
		useState<ChatAiSettingsPayload | null>(null);

	const serverConfig = useMemo(() => parseSettings(data), [data]);
	const hasSavedApiKey = serverConfig?.hasApiKey ?? false;
	const activeSync = lastSync ?? serverConfig?.sync ?? null;

	// 密钥永不回填：服务端只回 hasApiKey，输入框始终为空
	const baseline = useMemo(
		() => ({
			enabled: serverConfig?.enabled ?? false,
			apiBase: serverConfig?.apiBase ?? "",
			chatModel: serverConfig?.chatModel ?? "",
			embeddingModel: serverConfig?.embeddingModel ?? "",
		}),
		[serverConfig],
	);
	const dataFingerprint = useMemo(
		() => (serverConfig ? JSON.stringify(serverConfig) : "__none__"),
		[serverConfig],
	);
	const lastFingerprintRef = useRef<string | null>(null);

	// 仅在服务端数据变化时回填表单（非用户编辑导致的 refetch）
	useEffect(() => {
		if (lastFingerprintRef.current === dataFingerprint) return;
		lastFingerprintRef.current = dataFingerprint;
		setEnabled(baseline.enabled);
		setApiBase(baseline.apiBase);
		setApiKey("");
		setClearKey(false);
		setChatModel(baseline.chatModel);
		setEmbeddingModel(baseline.embeddingModel);
	}, [baseline, dataFingerprint]);

	const isDirty = useMemo(
		() =>
			enabled !== baseline.enabled ||
			apiBase !== baseline.apiBase ||
			apiKey !== "" ||
			clearKey ||
			chatModel !== baseline.chatModel ||
			embeddingModel !== baseline.embeddingModel,
		[enabled, apiBase, apiKey, clearKey, chatModel, embeddingModel, baseline],
	);

	const handleReset = useCallback(() => {
		setEnabled(baseline.enabled);
		setApiBase(baseline.apiBase);
		setApiKey("");
		setClearKey(false);
		setChatModel(baseline.chatModel);
		setEmbeddingModel(baseline.embeddingModel);
		toast.info(serverConfig ? "已还原至服务端配置" : "已清空表单");
	}, [baseline, serverConfig]);

	const saveMutation = useMutation({
		mutationFn: async (payload: ChatAiSettingsPayload) => {
			const res = await updateChatAiSettings({ data: payload });
			return res as unknown as ChatAiSettingsData;
		},
		onSuccess: async (res, payload) => {
			const sync = parseSync(res?.sync) ?? null;
			setLastSync(sync);
			if (sync && !sync.ok) {
				toast.error(
					`已保存，但未同步到 Meilisearch：${sync.issues.join("；") || "未知原因"}`,
				);
			} else {
				toast.success("已保存并同步到 Meilisearch");
			}
			// 嵌入模型变更成功后提示需全量重建索引（不自动重建）
			if (
				payload.embeddingModel &&
				payload.embeddingModel !== baseline.embeddingModel
			) {
				setRebuildNotice(true);
				toast.info(
					"嵌入模型已更改，需要在 Meilisearch 重建 galzy_games 索引后生效",
				);
			}
			// 提交成功后清掉密钥输入与清空标记
			setApiKey("");
			setClearKey(false);
			await queryClient.invalidateQueries({
				queryKey: adminKeys.meiliChatSettings(),
			});
		},
		onError: (err) => {
			toast.error(`保存失败：${extractError(err)}`);
		},
	});

	const buildPayload = useCallback((): ChatAiSettingsPayload | null => {
		const base = apiBase.trim();
		if (!base) {
			toast.error("请填写 API 地址");
			return null;
		}
		if (!/^https?:\/\//i.test(base)) {
			toast.error("API 地址必须以 http:// 或 https:// 开头");
			return null;
		}
		const payload: ChatAiSettingsPayload = {
			enabled,
			apiBase: base,
			chatModel: chatModel.trim(),
			embeddingModel: embeddingModel.trim(),
		};
		const cleanKey = apiKey.trim();
		if (clearKey) payload.apiKey = "";
		else if (cleanKey) payload.apiKey = cleanKey;
		return payload;
	}, [enabled, apiBase, apiKey, clearKey, chatModel, embeddingModel]);

	const handleSave = () => {
		const payload = buildPayload();
		if (!payload) return;
		// 改 embedding_model 需二次确认：换模型后 Meilisearch 需全量重建索引
		if (payload.embeddingModel !== baseline.embeddingModel) {
			setPendingPayload({ ...payload, confirmEmbeddingModelChange: true });
			setConfirmOpen(true);
			return;
		}
		saveMutation.mutate(payload);
	};

	const handleRetrySync = () => {
		const payload = buildPayload();
		if (!payload) return;
		// 表单里的 embeddingModel 可能仍与旧 baseline 不同（refetch 未到），补确认标记
		if (payload.embeddingModel !== baseline.embeddingModel) {
			saveMutation.mutate({ ...payload, confirmEmbeddingModelChange: true });
			return;
		}
		saveMutation.mutate(payload);
	};

	if (isLoading) {
		return (
			<Card>
				<CardSkeleton rows={5} />
			</Card>
		);
	}

	if (error) {
		return (
			<Card>
				<CardContent className="pt-2">
					<ErrorDisplay
						message={extractError(error)}
						onRetry={() => refetch()}
					/>
				</CardContent>
			</Card>
		);
	}

	const isSaving = saveMutation.isPending;

	return (
		<Card>
			<CardHeader>
				<SectionHeader
					title="大模型模型配置"
					description="Chat 与 Meilisearch 嵌入模型使用的 OpenAI 兼容接口配置；保存后立即生效并推送到 Meilisearch"
					action={
						<div className="flex gap-2 items-center">
							{isSaving && (
								<StatusPill tone="info" icon={SaveIcon} spin>
									保存中
								</StatusPill>
							)}
							{isDirty && !isSaving && (
								<StatusPill tone="warning">有未保存的更改</StatusPill>
							)}
							{isDirty && (
								<Button
									variant="ghost"
									size="sm"
									onClick={handleReset}
									disabled={isSaving}
									className="text-muted-foreground"
								>
									<RotateCcwIcon className="size-3" />
									还原
								</Button>
							)}
						</div>
					}
				/>
			</CardHeader>
			<CardContent
				className={cn(
					"flex flex-col gap-4 transition-opacity duration-200",
					(isFetching || isSaving) && "opacity-70",
				)}
			>
				{serverConfig && !serverConfig.configured && (
					<p className="text-xs text-muted-foreground">
						数据库尚无模型配置，当前显示的是环境变量回落值；保存后将以此处配置为准。
					</p>
				)}

				{activeSync && !activeSync.ok && (
					<div
						role="alert"
						className="flex gap-3 items-start p-3 text-destructive bg-destructive/5 rounded-xl ring-1 ring-destructive/30"
					>
						<AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
						<div className="flex flex-col gap-1 min-w-0 text-sm">
							<p className="font-medium">
								未同步：与 Meilisearch 当前配置不一致
								{lastSync
									? "（数据库已保存，值未回滚）"
									: "（重新保存可重新推送）"}
							</p>
							{activeSync.issues.length > 0 ? (
								<ul className="flex flex-col gap-1 break-all list-disc list-inside text-destructive/90">
									{activeSync.issues.map((issue) => (
										<li key={issue}>{issue}</li>
									))}
								</ul>
							) : (
								<p className="break-all text-destructive/90">未知原因</p>
							)}
						</div>
						{lastSync && (
							<Button
								variant="outline"
								size="sm"
								className="ml-auto shrink-0"
								disabled={isSaving}
								onClick={handleRetrySync}
							>
								重新保存
							</Button>
						)}
					</div>
				)}

				{rebuildNotice && (
					<div
						role="status"
						className="flex gap-3 items-start p-3 text-sm rounded-xl bg-info/5 ring-1 ring-info/30"
					>
						<InfoIcon className="mt-0.5 size-4 shrink-0" />
						<p>
							嵌入模型已更改，需要在 Meilisearch 重建{" "}
							<code className="text-xs">galzy_games</code>{" "}
							索引后生效（重建期间请留意嵌入接口 429 限流）。
						</p>
					</div>
				)}

				<Panel className="flex flex-col gap-4">
					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>启用 AI 问答</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<div className="flex gap-2 items-center">
								<Toggle
									variant="outline"
									size="sm"
									pressed={enabled}
									onPressedChange={setEnabled}
								>
									{enabled ? "已启用" : "已停用"}
								</Toggle>
							</div>
							<FieldDescription>
								关闭后对话接口一律返回「AI 问答暂未开放」；不保存时由环境变量
								CHAT_ENABLED 决定。
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>API 地址（Base URL）</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								value={apiBase}
								onChange={(event) => setApiBase(event.target.value)}
								placeholder="https://your-gateway.example.com/v1"
							/>
							<FieldDescription>
								OpenAI 兼容接口的基址，需以 https:// 或 http://
								开头；嵌入器地址为{" "}
								<code className="text-xs">{"{API 地址}"}/embeddings</code>
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>API Key</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								type="password"
								value={apiKey}
								onChange={(event) => setApiKey(event.target.value)}
								disabled={clearKey}
								placeholder={hasSavedApiKey ? "已配置，留空保持不变" : "未配置"}
							/>
							<FieldDescription>
								{hasSavedApiKey
									? "已保存的 API Key 不会回显；留空保存将沿用已保存的密钥，需要更换时请重新填写，或清空它。"
									: "密钥只写不读：保存后只显示「已配置」，不会回显明文。"}
							</FieldDescription>
							{hasSavedApiKey && (
								<div className="flex gap-2 items-center">
									<Toggle
										variant="outline"
										size="sm"
										pressed={clearKey}
										onPressedChange={setClearKey}
									>
										清空密钥
									</Toggle>
									{clearKey && (
										<span className="text-xs text-warning">
											保存后将清空密钥
										</span>
									)}
								</div>
							)}
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>对话模型（chatModel）</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								value={chatModel}
								onChange={(event) => setChatModel(event.target.value)}
								placeholder="deepseek-v4.1-flash-1214"
							/>
							<FieldDescription>
								保存后下一次提问立即使用新值，无需重启 API；清空即回落环境变量。
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>嵌入模型（embeddingModel）</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								value={embeddingModel}
								onChange={(event) => setEmbeddingModel(event.target.value)}
								placeholder="BAAI/bge-m3"
							/>
							<FieldDescription>
								推送到 Meilisearch 的 default
								embedder；修改嵌入模型后必须全量重建索引才能让现有文档用新向量。
							</FieldDescription>
						</FieldContent>
					</Field>
				</Panel>

				<Separator />

				<div className="flex flex-wrap gap-3 items-center">
					<Button onClick={handleSave} disabled={isSaving || !isDirty}>
						<SaveIcon className={cn("size-4", isSaving && "animate-pulse")} />
						保存配置
					</Button>
					{isDirty && !isSaving && (
						<span className="text-xs font-medium text-warning">
							有未保存的更改
						</span>
					)}
					{!isDirty && !isSaving && (
						<span className="flex gap-1.5 items-center text-xs text-muted-foreground">
							<CheckCircle2Icon className="size-3.5 text-success" />
							已是最新配置
						</span>
					)}
				</div>
			</CardContent>

			<ConfirmDialog
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title="确认修改嵌入模型？"
				desc={
					<div className="flex flex-col gap-2 text-sm">
						<p>
							嵌入模型将从{" "}
							<code className="text-xs">
								{baseline.embeddingModel || "（空）"}
							</code>{" "}
							改为{" "}
							<code className="text-xs">
								{pendingPayload?.embeddingModel || "（空）"}
							</code>
							。
						</p>
						<p className="font-medium">
							修改嵌入模型将改变 galzy_games
							的向量，需要全量重建索引；否则语义检索结果会混乱。
						</p>
						<p className="text-muted-foreground">
							嵌入接口已知会限流（429）：约 2072 条文档按每次 10 条计约 208
							个请求，重建耗时较长，期间语义检索质量可能下降。确认修改？
						</p>
					</div>
				}
				confirmText="继续保存"
				isLoading={isSaving}
				onConfirm={() => {
					setConfirmOpen(false);
					if (pendingPayload) saveMutation.mutate(pendingPayload);
				}}
			/>
		</Card>
	);
}
