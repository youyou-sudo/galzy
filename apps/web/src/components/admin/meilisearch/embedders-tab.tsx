import { useQuery } from "@tanstack/react-query";
import { StatusPill } from "@web/components/admin/admin-table";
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
import { Textarea } from "@web/components/ui/textarea";
import { useAdminMutation } from "@web/hooks/use-admin-mutation";
import { adminKeys } from "@web/lib/admin/query-keys";
import { cn } from "@web/lib/utils";
import { getEmbedders, updateEmbedders } from "@web/server/admin/meilisearch";
import { CheckCircle2Icon, RotateCcwIcon, SaveIcon } from "lucide-react";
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
import type { EmbedderConfig, EmbeddersResponse } from "./types";

/** 提交给服务端的最小配置（与 updateEmbedders 的 validator 对齐） */
type EmbedderPayload = {
	url: string;
	/** 未传表示保留服务端已保存的旧密钥 */
	embeddingApiKey?: string;
	model: string;
	documentTemplateMaxBytes: number;
	documentTemplate: string;
};

/** 与后端 normalizeEmbeddingApiKey 对等：去掉用户粘贴的 Bearer 前缀 */
function normalizeApiKey(value: string): string {
	return value.replace(/^\s*Bearer\s+/i, "").trim();
}

/** Meilisearch 读取时返回的掩码密钥以 ... 结尾，绝不能当真实密钥提交 */
function isMaskedApiKey(value: string): boolean {
	return value.endsWith("...");
}

/** 从 API 响应中提取第一个 embedder 配置（后端已归一化为扁平形状） */
function parseEmbedder(raw: unknown): EmbedderConfig | null {
	if (!raw || typeof raw !== "object") return null;
	const response = raw as EmbeddersResponse;
	const config =
		response.default ??
		Object.values(response).find(
			(value) => value && typeof value === "object" && "url" in value,
		);
	if (!config || typeof config !== "object") return null;
	return config as EmbedderConfig;
}

/** 乐观更新：把表单内容合并进缓存的 default embedder。 */
function optimisticEmbedders(
	previous: unknown,
	payload: EmbedderPayload,
): unknown {
	const base =
		previous && typeof previous === "object" && !Array.isArray(previous)
			? { ...(previous as Record<string, unknown>) }
			: {};
	const existing =
		base.default && typeof base.default === "object"
			? (base.default as Record<string, unknown>)
			: {};
	base.default = {
		...existing,
		source: "rest",
		url: payload.url,
		// 密钥永不回显；保留既有 hasApiKey，填了新 key 则标记为已配置
		apiKey: "",
		hasApiKey: Boolean(payload.embeddingApiKey) || Boolean(existing.hasApiKey),
		model: payload.model,
		documentTemplateMaxBytes: payload.documentTemplateMaxBytes,
		documentTemplate: payload.documentTemplate,
	};
	return base;
}

export function EmbeddersTab() {
	const { data, isLoading, isFetching, error, refetch } = useQuery({
		queryKey: adminKeys.meiliEmbedders(),
		queryFn: ignoreAbort(getEmbedders),
	});

	// 表单状态
	const [url, setUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [model, setModel] = useState("");
	const [maxBytes, setMaxBytes] = useState<number | undefined>(undefined);
	const [template, setTemplate] = useState("");

	const serverConfig = useMemo(() => parseEmbedder(data), [data]);
	// 服务端是否已保存过密钥：新后端用 hasApiKey；兜底兼容旧响应里非空的 apiKey（含掩码）
	const hasSavedApiKey = Boolean(
		serverConfig?.hasApiKey || serverConfig?.apiKey,
	);
	// 无配置时以空表单为基线：任一字段有值即脏，否则按钮永久置灰。
	// 密钥永不回填（服务端只返回掩码，不能当真实密钥再提交）。
	const baseline = useMemo(
		() => ({
			url: serverConfig?.url ?? "",
			apiKey: "",
			model: serverConfig?.model ?? "",
			maxBytes: serverConfig?.documentTemplateMaxBytes,
			template: serverConfig?.documentTemplate ?? "",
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
		setUrl(baseline.url);
		setApiKey(baseline.apiKey);
		setModel(baseline.model);
		setMaxBytes(baseline.maxBytes);
		setTemplate(baseline.template);
	}, [baseline, dataFingerprint]);

	const isDirty = useMemo(
		() =>
			url !== baseline.url ||
			apiKey !== baseline.apiKey ||
			model !== baseline.model ||
			maxBytes !== baseline.maxBytes ||
			template !== baseline.template,
		[url, apiKey, model, maxBytes, template, baseline],
	);

	const handleReset = useCallback(() => {
		setUrl(baseline.url);
		setApiKey(baseline.apiKey);
		setModel(baseline.model);
		setMaxBytes(baseline.maxBytes);
		setTemplate(baseline.template);
		toast.info(serverConfig ? "已还原至服务端配置" : "已清空表单");
	}, [baseline, serverConfig]);

	const saveMutation = useAdminMutation<unknown, EmbedderPayload>({
		mutationFn: (payload) => updateEmbedders({ data: payload }),
		optimistic: (queryClient, payload) => {
			queryClient.setQueryData(adminKeys.meiliEmbedders(), (previous) =>
				optimisticEmbedders(previous, payload),
			);
		},
		affects: [adminKeys.meiliEmbedders()],
		successMessage: "Embedders 配置已更新",
		errorMessage: (error) => `保存失败：${extractError(error)}`,
	});

	const handleSave = () => {
		if (!url || !model) {
			toast.error("请填写 API 端点与模型名称");
			return;
		}
		if (
			maxBytes !== undefined &&
			(!Number.isFinite(maxBytes) ||
				!Number.isInteger(maxBytes) ||
				maxBytes < 1)
		) {
			toast.error("文档模板最大字节数必须是不小于 1 的整数");
			return;
		}
		const cleanApiKey = normalizeApiKey(apiKey);
		// 留空（或误填 mask）时不提交 apiKey，保留 Meilisearch 里已保存的旧密钥
		const embeddingApiKey =
			cleanApiKey && !isMaskedApiKey(cleanApiKey) ? cleanApiKey : undefined;
		saveMutation.mutate({
			url,
			...(embeddingApiKey ? { embeddingApiKey } : {}),
			model,
			// 留空回退 Meilisearch 默认 400；0 会被 BFF validator 与 Meilisearch 拒绝
			documentTemplateMaxBytes: maxBytes ?? 400,
			// 空模板放行：后端省略该字段，回落 Meilisearch 默认模板
			documentTemplate: template,
		});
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
					title="Embedders 配置"
					description="配置 Meilisearch 的嵌入模型，用于语义搜索与向量检索"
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
				<Panel className="flex flex-col gap-4">
					<p className="text-xs text-muted-foreground">
						<code className="text-xs">default</code>{" "}
						嵌入器的地址、密钥与模型由「模型配置」tab
						管理；这里的手工修改会在下一次保存「模型配置」时被覆盖。
					</p>
					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>API 端点 URL</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								value={url}
								onChange={(event) => setUrl(event.target.value)}
								placeholder="https://api.openai.com/v1/embeddings"
							/>
							<FieldDescription>
								OpenAI 兼容的 Embeddings API 地址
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
								placeholder={
									hasSavedApiKey ? "已保存（留空保持不变）" : "sk-..."
								}
							/>
							<FieldDescription>
								{hasSavedApiKey
									? "已保存的 API Key 不会回显；留空保存将沿用旧密钥，需要更换时请重新填写。"
									: "Meilisearch 会以 Authorization: Bearer 发送此密钥。"}
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>模型名称</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								value={model}
								onChange={(event) => setModel(event.target.value)}
								placeholder="text-embedding-3-small"
							/>
							<FieldDescription>
								如 text-embedding-3-small, bge-large-zh-v1.5 等
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>文档模板最大字节数</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Input
								type="number"
								value={maxBytes ?? ""}
								onChange={(event) => {
									const value = event.target.value;
									setMaxBytes(value === "" ? undefined : Number(value));
								}}
								placeholder="400"
							/>
							<FieldDescription>
								单个文档嵌入时的最大字节数，留空按 400 发送，必须是不小于 1
								的整数
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>文档模板</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Textarea
								value={template}
								onChange={(event) => setTemplate(event.target.value)}
								placeholder={
									"{% for v in vn_datas.titles %}{{ v.title }}{% endfor %}"
								}
								rows={6}
								className="font-mono text-xs"
							/>
							<FieldDescription>
								Liquid 模板语法，用于将文档字段渲染为嵌入文本；留空则使用
								Meilisearch 默认模板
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
		</Card>
	);
}
