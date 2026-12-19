import { useAuthSession } from "@web/lib/use-auth-session";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@web/components/ui/button";
import { redirectToLogin } from "./chat-auth";
import { ChatComposer } from "./chat-composer";
import { ChatEmpty } from "./chat-empty";
import { ChatHeader } from "./chat-header";
import { ChatMessages } from "./chat-messages";
import type {
	AssistantDisplayItem,
	ChatErrorInfo,
	ChatEvent,
	ChatMessage,
	ChatSourceItem,
	DisplayItem,
} from "./chat-types";

function newId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function mergeSources(
	previous: ChatSourceItem[],
	next: ChatSourceItem[],
): ChatSourceItem[] {
	const seen = new Set(previous.map((item) => item.id));
	const merged = [...previous];
	for (const item of next) {
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		merged.push(item);
	}
	return merged;
}

export function ChatPage() {
	const { data: session, isPending } = useAuthSession();
	const authenticated = !!session?.user;

	const [items, setItems] = useState<DisplayItem[]>([]);
	const [history, setHistory] = useState<ChatMessage[]>([]);
	const [input, setInput] = useState("");
	const [isGenerating, setIsGenerating] = useState(false);
	const [cooldown, setCooldown] = useState(0);
	const [banner, setBanner] = useState<string | null>(null);
	const [showJump, setShowJump] = useState(false);

	const conversationIdRef = useRef(newId());
	const abortRef = useRef<AbortController | null>(null);
	const pendingHistoryRef = useRef<ChatMessage[]>([]);
	const lastQuestionRef = useRef("");
	const questionByAssistantRef = useRef(new Map<string, string>());
	const scrollRef = useRef<HTMLDivElement>(null);
	const autoFollowRef = useRef(true);
	const deltaBufferRef = useRef("");
	const deltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeAssistantRef = useRef<string | null>(null);

	const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
		const el = scrollRef.current;
		if (!el) return;
		if (typeof el.scrollTo === "function") {
			el.scrollTo({ top: el.scrollHeight, behavior });
		} else {
			el.scrollTop = el.scrollHeight;
		}
		autoFollowRef.current = true;
		setShowJump(false);
	}, []);

	useEffect(() => {
		if (autoFollowRef.current) scrollToBottom();
	}, [items, scrollToBottom]);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = setInterval(() => {
			setCooldown((prev) => Math.max(0, prev - 1));
		}, 1000);
		return () => clearInterval(timer);
	}, [cooldown]);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			if (deltaTimerRef.current) clearTimeout(deltaTimerRef.current);
		};
	}, []);

	const updateAssistant = useCallback(
		(id: string, updater: (item: AssistantDisplayItem) => AssistantDisplayItem) => {
			setItems((prev) =>
				prev.map((item) =>
					item.id === id && item.role === "assistant" ? updater(item) : item,
				),
			);
		},
		[],
	);

	const flushDelta = useCallback(
		(assistantId: string) => {
			if (deltaTimerRef.current) {
				clearTimeout(deltaTimerRef.current);
				deltaTimerRef.current = null;
			}
			const text = deltaBufferRef.current;
			deltaBufferRef.current = "";
			if (!text) return;
			updateAssistant(assistantId, (item) => ({
				...item,
				text: item.text + text,
			}));
		},
		[updateAssistant],
	);

	const removeAssistant = useCallback((assistantId: string) => {
		setItems((prev) => prev.filter((item) => item.id !== assistantId));
	}, []);

	const handleNonOk = useCallback(
		async (
			res: Response,
			assistantId: string,
			question: string,
		) => {
			let payload: { code?: string; message?: string; requestId?: string } = {};
			try {
				payload = (await res.json()) as typeof payload;
			} catch {
				/* ignore */
			}
			const code = payload.code ?? "internal_error";
			const message = payload.message ?? "出了点问题，请稍后再试";
			const retryAfterHeader = Number(res.headers.get("retry-after"));

			if (res.status === 401 || code === "unauthenticated") {
				setInput(question);
				redirectToLogin();
				return;
			}
			if (code === "user_rate_limited" || res.status === 429) {
				const seconds =
					Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
						? retryAfterHeader
						: Number(message.match(/\d+/)?.[0] ?? 10);
				setCooldown(seconds);
				setBanner(message);
				removeAssistant(assistantId);
				setInput((prev) => (prev ? prev : question));
				questionByAssistantRef.current.delete(assistantId);
				return;
			}
			if (res.status === 409 || code === "busy") {
				setBanner("上一个回答还在生成");
				removeAssistant(assistantId);
				setInput((prev) => (prev ? prev : question));
				return;
			}
			if (code === "context_too_long") {
				setHistory([]);
				const error: ChatErrorInfo = {
					code,
					message: "这轮对话太长了，已开启新对话",
					retryable: false,
					requestId: payload.requestId,
				};
				updateAssistant(assistantId, (item) => ({
					...item,
					status: "error",
					error,
				}));
				setInput(question);
				return;
			}
			const retryable = code !== "chat_disabled";
			const error: ChatErrorInfo = {
				code,
				message,
				retryable,
				requestId: payload.requestId,
			};
			updateAssistant(assistantId, (item) => ({
				...item,
				status: "error",
				error,
			}));
		},
		[removeAssistant, updateAssistant],
	);

	const runStream = useCallback(
		async (
			historyForRequest: ChatMessage[],
			question: string,
			assistantId: string,
		) => {
			pendingHistoryRef.current = historyForRequest;
			lastQuestionRef.current = question;
			activeAssistantRef.current = assistantId;
			deltaBufferRef.current = "";
			setBanner(null);
			setIsGenerating(true);

			const controller = new AbortController();
			abortRef.current = controller;

			const applyEvent = (event: ChatEvent): boolean => {
				switch (event.type) {
					case "status":
						updateAssistant(assistantId, (item) => ({
							...item,
							status: "searching",
							statusLines: [
								...item.statusLines,
								{ query: event.query, index: event.index },
							],
						}));
						return false;
					case "sources":
						updateAssistant(assistantId, (item) => ({
							...item,
							sources: mergeSources(item.sources, event.items),
						}));
						return false;
					case "delta":
						deltaBufferRef.current += event.text;
						if (!deltaTimerRef.current) {
							deltaTimerRef.current = setTimeout(() => {
								deltaTimerRef.current = null;
								flushDelta(assistantId);
							}, 50);
						}
						updateAssistant(assistantId, (item) =>
							item.status === "streaming" ? item : { ...item, status: "streaming" },
						);
						return false;
					case "done": {
						flushDelta(assistantId);
						setHistory(event.nextHistory);
						updateAssistant(assistantId, (item) => {
							const empty = item.text.trim() === "" && item.sources.length === 0;
							return {
								...item,
								status: empty ? "no_results" : "done",
							};
						});
						return true;
					}
					case "error": {
						flushDelta(assistantId);
						updateAssistant(assistantId, (item) => ({
							...item,
							status: "error",
							error: {
								code: event.code,
								message: event.message,
								retryable: event.retryable,
								requestId: event.requestId,
							},
						}));
						return true;
					}
				}
			};

			try {
				const res = await fetch("/api/chat/stream", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						conversationId: conversationIdRef.current,
						history: historyForRequest,
					}),
					signal: controller.signal,
				});

				if (!res.ok) {
					await handleNonOk(res, assistantId, question);
					return;
				}
				if (!res.body) {
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error: {
							code: "upstream_unavailable",
							message: "回答中断了，请重试",
							retryable: true,
						},
					}));
					return;
				}

				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let finished = false;
				while (!finished) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					let nl = buffer.indexOf("\n");
					while (nl >= 0) {
						const rawLine = buffer.slice(0, nl).replace(/\r$/, "");
						buffer = buffer.slice(nl + 1);
						if (rawLine.startsWith("data:")) {
							const data = rawLine.slice(5).trim();
							if (data && data !== "[DONE]") {
								try {
									const event = JSON.parse(data) as ChatEvent;
									if (applyEvent(event)) {
										finished = true;
										break;
									}
								} catch {
									/* 忽略无法解析的行 */
								}
							}
						}
						nl = buffer.indexOf("\n");
					}
				}
				if (finished) {
					await reader.cancel().catch(() => {});
				} else {
					// 流断开但没有 done/error
					flushDelta(assistantId);
					updateAssistant(assistantId, (item) => ({
						...item,
						status: "error",
						error: {
							code: "upstream_unavailable",
							message: "回答中断了，请重试",
							retryable: true,
						},
					}));
				}
			} catch (error) {
				if (error instanceof DOMException && error.name === "AbortError") {
					return;
				}
				flushDelta(assistantId);
				updateAssistant(assistantId, (item) => ({
					...item,
					status: "error",
					error: {
						code: "network_error",
						message: "网络不太好，请检查连接后重试",
						retryable: true,
					},
				}));
			} finally {
				if (abortRef.current === controller) abortRef.current = null;
				setIsGenerating(false);
			}
		},
		[flushDelta, handleNonOk, updateAssistant],
	);

	const send = useCallback(
		(rawQuestion: string) => {
			const question = rawQuestion.trim();
			if (!question || isGenerating || cooldown > 0) return;
			if (question.length > 2000) return;
			const nextHistory: ChatMessage[] = [
				...history,
				{ role: "user", content: question },
			];
			const assistantId = newId();
			questionByAssistantRef.current.set(assistantId, question);
			setInput("");
			setItems((prev) => [
				...prev,
				{ id: newId(), role: "user", content: question },
				{
					id: assistantId,
					role: "assistant",
					status: "submitting",
					text: "",
					statusLines: [],
					sources: [],
				},
			]);
			void runStream(nextHistory, question, assistantId);
		},
		[cooldown, history, isGenerating, runStream],
	);

	const stop = useCallback(() => {
		const assistantId = activeAssistantRef.current;
		const controller = abortRef.current;
		if (!controller || !assistantId) return;
		controller.abort();
		if (deltaTimerRef.current) {
			clearTimeout(deltaTimerRef.current);
			deltaTimerRef.current = null;
		}
		const pending = deltaBufferRef.current;
		deltaBufferRef.current = "";
		updateAssistant(assistantId, (item) => {
			const text = item.text + pending;
			if (text.trim() !== "") {
				setHistory([
					...pendingHistoryRef.current,
					{ role: "assistant", content: text },
				]);
			}
			return { ...item, text, status: "stopped" };
		});
		abortRef.current = null;
		activeAssistantRef.current = null;
		setIsGenerating(false);
	}, [updateAssistant]);

	const retry = useCallback(
		(assistantId: string) => {
			if (isGenerating) return;
			const question =
				questionByAssistantRef.current.get(assistantId) ??
				lastQuestionRef.current;
			const historyForRequest = pendingHistoryRef.current;
			removeAssistant(assistantId);
			const newAssistantId = newId();
			questionByAssistantRef.current.set(newAssistantId, question);
			setItems((prev) => [
				...prev,
				{
					id: newAssistantId,
					role: "assistant",
					status: "submitting",
					text: "",
					statusLines: [],
					sources: [],
				},
			]);
			void runStream(historyForRequest, question, newAssistantId);
		},
		[isGenerating, removeAssistant, runStream],
	);

	const onPick = useCallback(
		(question: string) => {
			if (!authenticated) {
				redirectToLogin();
				return;
			}
			send(question);
		},
		[authenticated, send],
	);

	const onScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
		const follow = distance <= 80;
		autoFollowRef.current = follow;
		setShowJump(!follow && el.scrollHeight > el.clientHeight);
	}, []);

	const questionFor = useCallback(
		(assistantId: string) => questionByAssistantRef.current.get(assistantId),
		[],
	);

	const lastAssistant = [...items]
		.reverse()
		.find((item): item is AssistantDisplayItem => item.role === "assistant");

	return (
		<div className="flex flex-col mx-auto w-full max-w-3xl min-h-[calc(100dvh-8rem)]">
			<ChatHeader />
			<div
				ref={scrollRef}
				onScroll={onScroll}
				className="relative flex-1 pb-4 overflow-y-auto"
			>
				{items.length === 0 ? (
					<ChatEmpty onPick={onPick} disabled={isPending || isGenerating} />
				) : (
					<>
						<ChatMessages items={items} onRetry={retry} questionFor={questionFor} />
						{lastAssistant?.status === "no_results" ? (
							<ChatEmpty onPick={onPick} disabled={isPending || isGenerating} />
						) : null}
					</>
				)}
				{showJump ? (
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="fixed right-4 bottom-28 z-20 shadow-md"
						onClick={() => scrollToBottom("smooth")}
					>
						<ArrowDown />
						回到底部
					</Button>
				) : null}
			</div>
			<ChatComposer
				value={input}
				onChange={setInput}
				onSend={() => send(input)}
				onStop={stop}
				isGenerating={isGenerating}
				authenticated={authenticated}
				cooldown={cooldown}
				banner={banner}
			/>
		</div>
	);
}
