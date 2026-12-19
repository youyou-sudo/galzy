import { guardAbortStream } from "@web/lib/proxy-fetch";
import { Elysia } from "elysia";

export type ChatRelayOptions = {
	apiBase?: string;
	/** SSE 注释心跳间隔（毫秒）；默认 15s，测试可传小值 */
	heartbeatMs?: number;
};

const DEFAULT_HEARTBEAT_MS = 15_000;

function heartbeatInterval(options: ChatRelayOptions): number {
	if (typeof options.heartbeatMs === "number" && options.heartbeatMs > 0) {
		return options.heartbeatMs;
	}
	const raw = Number(process.env.CHAT_SSE_HEARTBEAT_MS);
	if (Number.isFinite(raw) && raw >= 1000) return raw;
	return DEFAULT_HEARTBEAT_MS;
}

/**
 * 给 SSE 响应体加周期心跳注释行（`: keep-alive\n\n`）。
 * 浏览器/客户端按 SSE 规范忽略注释行；它保证长推理间隙里 web→浏览器
 * 这条连接持续有字节，不会被 Bun idleTimeout / 反代空闲超时切断。
 */
function withSseHeartbeat(
	body: ReadableStream<Uint8Array>,
	intervalMs: number,
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	const encoder = new TextEncoder();
	let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!pendingRead) pendingRead = reader.read();
			const readPromise = pendingRead;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<"heartbeat">((resolve) => {
				timer = setTimeout(() => resolve("heartbeat"), intervalMs);
			});
			try {
				const result = await Promise.race([
					readPromise.then((r) => ({ kind: "read" as const, r })),
					timeout.then(() => ({ kind: "heartbeat" as const })),
				]);
				if (timer) clearTimeout(timer);
				if (result.kind === "heartbeat") {
					controller.enqueue(encoder.encode(": keep-alive\n\n"));
					return;
				}
				pendingRead = null;
				if (result.r.done) {
					controller.close();
					return;
				}
				controller.enqueue(result.r.value);
			} catch {
				if (timer) clearTimeout(timer);
				pendingRead = null;
				try {
					controller.close();
				} catch {
					/* already closed */
				}
				reader.cancel().catch(() => {});
			}
		},
		cancel() {
			pendingRead = null;
			reader.cancel().catch(() => {});
		},
	});
}

/**
 * `POST /api/chat/stream` → API `POST /chat/stream` 的 SSE 中继。
 * web 层不做业务判断：只透传 cookie / content-type，原样回传状态码、
 * content-type、retry-after 与响应体流；客户端断开时 abort 上游。
 */
export async function relayChatStream(
	request: Request,
	options: ChatRelayOptions = {},
): Promise<Response> {
	const apiBase = (options.apiBase ?? process.env.API_HOST ?? "http://localhost:3001")
		.replace(/\/+$/, "");
	const headers = new Headers();
	headers.set(
		"content-type",
		request.headers.get("content-type") ?? "application/json",
	);
	const cookie = request.headers.get("cookie");
	if (cookie) headers.set("cookie", cookie);

	const body = await request.text().catch(() => "");
	let upstream: Response;
	try {
		upstream = await fetch(`${apiBase}/chat/stream`, {
			method: "POST",
			headers,
			body,
			signal: request.signal,
		});
	} catch (error) {
		const aborted =
			request.signal.aborted ||
			(error instanceof DOMException && error.name === "AbortError");
		if (aborted) return new Response(null, { status: 499 });
		console.error(
			"[web] chat relay failed:",
			error instanceof Error ? error.message : String(error),
		);
		return Response.json(
			{
				code: "upstream_unavailable",
				message: "AI 服务暂时不可用，可以先用普通搜索",
			},
			{ status: 502 },
		);
	}

	const outHeaders = new Headers();
	for (const name of [
		"content-type",
		"retry-after",
		"cache-control",
		"x-accel-buffering",
	]) {
		const value = upstream.headers.get(name);
		if (value) outHeaders.set(name, value);
	}
	if (outHeaders.get("content-type")?.includes("text/event-stream")) {
		outHeaders.set("cache-control", "no-store");
		outHeaders.set("x-accel-buffering", "no");
	}

	const guarded = guardAbortStream(upstream.body);
	const responseBody = outHeaders
		.get("content-type")
		?.includes("text/event-stream")
		? guarded
			? withSseHeartbeat(guarded, heartbeatInterval(options))
			: null
		: guarded;

	return new Response(responseBody, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: outHeaders,
	});
}

export const chatApi = new Elysia({ prefix: "/api" }).post(
	"/chat/stream",
	{},
	async ({ request }) => relayChatStream(request),
);
