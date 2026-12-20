import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

const MAX_SYSTEM_PROMPT_LENGTH = 16_000;
const MAX_SITE_KNOWLEDGE_LENGTH = 32_000;

/** 提交给服务端的部分更新载荷（与 Embedders 完全独立）。 */
type ChatAiSettingsPayload = {
	enabled: boolean;
	apiBase: string;
	/** undefined = 保留已保存密钥；"" = 清空；非空 = 覆盖。 */
	apiKey?: string;
	chatModel: string;
	systemPrompt: string;
	siteKnowledge: string;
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
		systemPrompt:
			typeof value.systemPrompt === "string" ? value.systemPrompt : "",
		siteKnowledge:
			typeof value.siteKnowledge === "string" ? value.siteKnowledge : "",
		defaultSystemPrompt:
			typeof value.defaultSystemPrompt === "string"
				? value.defaultSystemPrompt
				: undefined,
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

	const [enabled, setEnabled] = useState(false);
	const [apiBase, setApiBase] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [clearKey, setClearKey] = useState(false);
	const [chatModel, setChatModel] = useState("");
	const [systemPrompt, setSystemPrompt] = useState("");
	const [siteKnowledge, setSiteKnowledge] = useState("");
	const [lastSync, setLastSync] = useState<ChatAiSettingsSync | null>(null);

	const serverConfig = useMemo(() => parseSettings(data), [data]);
	const hasSavedApiKey = serverConfig?.hasApiKey ?? false;
	const activeSync = lastSync ?? serverConfig?.sync ?? null;

	const baseline = useMemo(
		() => ({
			enabled: serverConfig?.enabled ?? false,
			apiBase: serverConfig?.apiBase ?? "",
			chatModel: serverConfig?.chatModel ?? "",
			systemPrompt: serverConfig?.systemPrompt ?? "",
			siteKnowledge: serverConfig?.siteKnowledge ?? "",
		}),
		[serverConfig],
	);
	const dataFingerprint = useMemo(
		() => (serverConfig ? JSON.stringify(serverConfig) : "__none__"),
		[serverConfig],
	);
	const lastFingerprintRef = useRef<string | null>(null);

	useEffect(() => {
		if (lastFingerprintRef.current === dataFingerprint) return;
		lastFingerprintRef.current = dataFingerprint;
		setEnabled(baseline.enabled);
		setApiBase(baseline.apiBase);
		setApiKey("");
		setClearKey(false);
		setChatModel(baseline.chatModel);
		setSystemPrompt(baseline.systemPrompt);
		setSiteKnowledge(baseline.siteKnowledge);
	}, [baseline, dataFingerprint]);

	const isDirty = useMemo(
		() =>
			enabled !== baseline.enabled ||
			apiBase !== baseline.apiBase ||
			apiKey !== "" ||
			clearKey ||
			chatModel !== baseline.chatModel ||
			systemPrompt !== baseline.systemPrompt ||
			siteKnowledge !== baseline.siteKnowledge,
		[
			enabled,
			apiBase,
			apiKey,
			clearKey,
			chatModel,
			systemPrompt,
			siteKnowledge,
			baseline,
		],
	);

	const handleReset = useCallback(() => {
		setEnabled(baseline.enabled);
		setApiBase(baseline.apiBase);
		setApiKey("");
		setClearKey(false);
		setChatModel(baseline.chatModel);
		setSystemPrompt(baseline.systemPrompt);
		setSiteKnowledge(baseline.siteKnowledge);
		toast.info(serverConfig ? "已还原至服务端配置" : "已清空表单");
	}, [baseline, serverConfig]);

	const saveMutation = useMutation({
		mutationFn: async (payload: ChatAiSettingsPayload) => {
			const res = await updateChatAiSettings({ data: payload });
			return res as unknown as ChatAiSettingsData;
		},
		onSuccess: async (res) => {
			const sync = parseSync(res?.sync) ?? null;
			setLastSync(sync);
			if (sync && !sync.ok) {
				toast.error(
					`配置已保存，但尚有缺失项：${sync.issues.join("；") || "请检查配置"}`,
				);
			} else {
				toast.success("Chat 对话模型配置已保存");
			}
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
		const cleanPrompt = systemPrompt.trim();
		if (cleanPrompt.length > MAX_SYSTEM_PROMPT_LENGTH) {
			toast.error(`系统提示词不能超过 ${MAX_SYSTEM_PROMPT_LENGTH} 字`);
			return null;
		}
		const cleanKnowledge = siteKnowledge.trim();
		if (cleanKnowledge.length > MAX_SITE_KNOWLEDGE_LENGTH) {
			toast.error(`站点资料不能超过 ${MAX_SITE_KNOWLEDGE_LENGTH} 字`);
			return null;
		}
		const payload: ChatAiSettingsPayload = {
			enabled,
			apiBase: base,
			chatModel: chatModel.trim(),
			systemPrompt: cleanPrompt,
			siteKnowledge: cleanKnowledge,
		};
		const cleanKey = apiKey.trim();
		if (clearKey) payload.apiKey = "";
		else if (cleanKey) payload.apiKey = cleanKey;
		return payload;
	}, [
		enabled,
		apiBase,
		apiKey,
		clearKey,
		chatModel,
		systemPrompt,
		siteKnowledge,
	]);

	const handleSave = () => {
		const payload = buildPayload();
		if (!payload) return;
		saveMutation.mutate(payload);
	};

	if (isLoading) {
		return (
			<Card>
				<CardSkeleton rows={4} />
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
					title="Chat 对话模型配置"
					description="独立管理 AI 问答的 OpenAI 兼容对话接口（与 Meilisearch Embedders 完全分开配置），保存后立即生效"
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
						数据库尚无独立 Chat
						配置，当前显示的是环境变量回落值；保存后将以此处配置为准。
					</p>
				)}

				{activeSync && !activeSync.ok && (
					<div
						role="alert"
						className="flex gap-3 items-start p-3 text-destructive bg-destructive/5 rounded-xl ring-1 ring-destructive/30"
					>
						<AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
						<div className="flex flex-col gap-1 min-w-0 text-sm">
							<p className="font-medium">对话接口配置尚未完整</p>
							{activeSync.issues.length > 0 ? (
								<ul className="flex flex-col gap-1 break-all list-disc list-inside text-destructive/90">
									{activeSync.issues.map((issue) => (
										<li key={issue}>{issue}</li>
									))}
								</ul>
							) : (
								<p className="break-all text-destructive/90">
									请补全网关地址与密钥
								</p>
							)}
						</div>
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
								placeholder="https://gateway.example.com/v1"
							/>
							<FieldDescription>
								OpenAI 兼容对话接口的基址，需以 https:// 或 http:// 开头（将请求{" "}
								<code className="text-xs">{"{API 地址}"}/chat/completions</code>
								，不会改动 Meilisearch Embedders）。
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
				</Panel>

				<Panel className="flex flex-col gap-4">
					<Field orientation="vertical">
						<div className="flex flex-wrap gap-2 justify-between items-center">
							<FieldLabel>
								<FieldTitle>自定义系统提示词（systemPrompt）</FieldTitle>
							</FieldLabel>
							<div className="flex gap-1.5 items-center">
								{serverConfig?.defaultSystemPrompt && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() =>
											setSystemPrompt(serverConfig.defaultSystemPrompt ?? "")
										}
										className="h-7 px-2 text-xs text-muted-foreground"
									>
										填入默认提示词
									</Button>
								)}
								{systemPrompt.trim() !== "" && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() => setSystemPrompt("")}
										className="h-7 px-2 text-xs text-muted-foreground"
									>
										清空（用默认）
									</Button>
								)}
							</div>
						</div>
						<FieldContent>
							<Textarea
								value={systemPrompt}
								onChange={(event) => setSystemPrompt(event.target.value)}
								rows={7}
								maxLength={MAX_SYSTEM_PROMPT_LENGTH}
								placeholder="留空则使用系统内置默认提示词（包含站内检索与并行工具调用规范）。如需调整人设、口吻或回答规则，可点右上角「填入默认提示词」再按需修改。"
								className="font-mono text-xs leading-relaxed"
							/>
							<FieldDescription className="flex flex-wrap gap-2 justify-between">
								<span>
									留空自动使用内置默认提示词；填写后将替换基础系统提示词，保存后下一次提问立即生效。
								</span>
								<span className="tabular-nums">
									{systemPrompt.length} / {MAX_SYSTEM_PROMPT_LENGTH}
								</span>
							</FieldDescription>
						</FieldContent>
					</Field>

					<Field orientation="vertical">
						<FieldLabel>
							<FieldTitle>站点资料与补充知识（siteKnowledge）</FieldTitle>
						</FieldLabel>
						<FieldContent>
							<Textarea
								value={siteKnowledge}
								onChange={(event) => setSiteKnowledge(event.target.value)}
								rows={8}
								maxLength={MAX_SITE_KNOWLEDGE_LENGTH}
								placeholder={
									"可填写站点常驻资料，例如：\n- 本站通用解压码：玖辞\n- 常用网盘下载与 7-Zip / WinRAR 解压说明\n- 补丁使用方法、站点公告或常见 FAQ"
								}
								className="text-sm leading-relaxed"
							/>
							<FieldDescription className="flex flex-wrap gap-2 justify-between">
								<span>
									无论是否自定义系统提示词，这里填写的内容都会作为【站点资料与补充知识】自动附加给
									AI，方便用户直接问解压码、下载说明等站内常驻信息。
								</span>
								<span className="tabular-nums">
									{siteKnowledge.length} / {MAX_SITE_KNOWLEDGE_LENGTH}
								</span>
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
