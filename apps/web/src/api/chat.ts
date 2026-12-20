import { guardAbortStream } from "@web/lib/proxy-fetch";
import { getClientIp } from "@web/lib/request-context";
import { Elysia } from "elysia";

export type ChatRelayOptions = {
	apiBase?: string;
	/** SSE 注释心跳间隔（毫秒）；默认 15s，测试可传小值 */
	heartbeatMs?: number;
	/** 可选：覆盖最大请求体字节数（默认 32 MiB，支持长上下文直达后端 300K token 自动压缩） */
	maxBodyBytes?: number;
};

const DEFAULT_HEARTBEAT_MS = 15_000;
const GUEST_ID_COOKIE = "galzy_guest_id";
const GUEST_ID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BETTER_AUTH_COOKIE_RE = /(?:^|;\s*)(?:__Secure-)?better-auth\./;
const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;

function resolveMaxBodyBytes(options: ChatRelayOptions): number {
	if (typeof options.maxBodyBytes === "number" && options.maxBodyBytes > 0) {
		return options.maxBodyBytes;
	}
	const raw = Number(process.env.CHAT_MAX_BODY_BYTES);
	if (Number.isFinite(raw) && raw > 0) return raw;
	return DEFAULT_MAX_BODY_BYTES;
}

function heartbeatInterval(options: ChatRelayOptions): number {
	if (typeof options.heartbeatMs === "number" && options.heartbeatMs > 0) {
		return options.heartbeatMs;
	}
	const raw = Number(process.env.CHAT_SSE_HEARTBEAT_MS);
	if (Number.isFinite(raw) && raw >= 1000) return raw;
	return DEFAULT_HEARTBEAT_MS;
}

function requestId(): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isHttpsRequest(request: Request): boolean {
	if (request.url.startsWith("https://")) return true;
	return (
		request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https"
	);
}

function parseCookieHeader(cookie: string | null): Map<string, string> {
	const out = new Map<string, string>();
	if (!cookie) return out;
	for (const part of cookie.split(";")) {
		const index = part.indexOf("=");
		if (index < 0) continue;
		const name = part.slice(0, index).trim();
		if (!name) continue;
		out.set(name, part.slice(index + 1).trim());
	}
	return out;
}

function buildGuestCookie(request: Request): {
	cookieHeader: string | null;
	setCookie: string | null;
} {
	const original = request.headers.get("cookie");
	// 已登录用户不需要游客追踪标识（规格 §3.2 第 3 条）
	if (original && BETTER_AUTH_COOKIE_RE.test(original)) {
		return { cookieHeader: original, setCookie: null };
	}
	const existing = parseCookieHeader(original).get(GUEST_ID_COOKIE);
	if (existing && GUEST_ID_RE.test(existing)) {
		return { cookieHeader: original, setCookie: null };
	}
	const guestId = crypto.randomUUID();
	const parts = original
		? original
				.split(";")
				.map((part) => part.trim())
				.filter((part) => part && !part.startsWith(`${GUEST_ID_COOKIE}=`))
		: [];
	parts.push(`${GUEST_ID_COOKIE}=${guestId}`);
	const secure = isHttpsRequest(request) ? "; Secure" : "";
	const setCookie = `${GUEST_ID_COOKIE}=${guestId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`;
	return { cookieHeader: parts.join("; "), setCookie };
}

function resolveIp(request: Request): string {
	const fromContext = getClientIp();
	if (fromContext) return fromContext;
	const cf = request.headers.get("cf-connecting-ip");
	if (cf) return cf;
	return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
}

function buildForwardHeaders(
	request: Request,
	reqId: string,
	guest: { cookieHeader: string | null },
	includeContentType: boolean,
): Headers {
	const headers = new Headers();
	if (includeContentType) {
		headers.set(
			"content-type",
			request.headers.get("content-type") ?? "application/json",
		);
	}
	if (guest.cookieHeader) headers.set("cookie", guest.cookieHeader);
	// 覆盖客户端可能自带的 x-client-ip（规格 §3.3 / §7.5）
	headers.set("x-client-ip", resolveIp(request));
	headers.set("x-request-id", reqId);
	headers.set("accept", request.headers.get("accept") ?? "application/json");
	return headers;
}

function copyOutHeaders(upstream: Response): Headers {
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
	if (!outHeaders.get("cache-control")) {
		outHeaders.set("cache-control", "no-store");
	}
	if (outHeaders.get("content-type")?.includes("text/event-stream")) {
		outHeaders.set("cache-control", "no-store");
		outHeaders.set("x-accel-buffering", "no");
	}
	return outHeaders;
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
	let pendingRead: Promise<{ done: boolean; value?: Uint8Array }> | null = null;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const readPromise = (pendingRead ??= reader.read());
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
				if (result.r.value) controller.enqueue(result.r.value);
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
 * 额外负责：按 §3.2 生成/透传游客 cookie、覆盖写入 `x-client-ip`、
 * 请求体 64 KiB 上限与 `x-request-id` 透传。
 */
export async function relayChatStream(
	request: Request,
	options: ChatRelayOptions = {},
): Promise<Response> {
	const apiBase = (
		options.apiBase ??
		process.env.API_HOST ??
		"http://localhost:3001"
	).replace(/\/+$/, "");
	const reqId = requestId();
	const guest = buildGuestCookie(request);
	const body = await request.text().catch(() => "");
	if (new TextEncoder().encode(body).length > resolveMaxBodyBytes(options)) {
		const headers = new Headers({
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
		});
		if (guest.setCookie) headers.set("set-cookie", guest.setCookie);
		return new Response(
			JSON.stringify({
				code: "payload_too_large",
				message: "请求内容过长",
				requestId: reqId,
			}),
			{ status: 413, headers },
		);
	}

	const headers = buildForwardHeaders(request, reqId, guest, true);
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
		const errHeaders = new Headers({ "cache-control": "no-store" });
		if (guest.setCookie) errHeaders.set("set-cookie", guest.setCookie);
		return new Response(
			JSON.stringify({
				code: "upstream_unavailable",
				message: "AI 服务暂时不可用，可以先用普通搜索",
				requestId: reqId,
			}),
			{ status: 502, headers: errHeaders },
		);
	}

	const outHeaders = copyOutHeaders(upstream);
	if (guest.setCookie) outHeaders.set("set-cookie", guest.setCookie);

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

/** `GET /api/chat/quota` → API `GET /chat/quota` 的 JSON 中继。 */
export async function relayChatQuota(
	request: Request,
	options: ChatRelayOptions = {},
): Promise<Response> {
	const apiBase = (
		options.apiBase ??
		process.env.API_HOST ??
		"http://localhost:3001"
	).replace(/\/+$/, "");
	const reqId = requestId();
	const guest = buildGuestCookie(request);
	const headers = buildForwardHeaders(request, reqId, guest, false);

	let upstream: Response;
	try {
		upstream = await fetch(`${apiBase}/chat/quota`, {
			method: "GET",
			headers,
			signal: request.signal,
		});
	} catch (error) {
		console.error(
			"[web] chat quota relay failed:",
			error instanceof Error ? error.message : String(error),
		);
		const errHeaders = new Headers({ "cache-control": "no-store" });
		if (guest.setCookie) errHeaders.set("set-cookie", guest.setCookie);
		return new Response(
			JSON.stringify({
				code: "upstream_unavailable",
				message: "服务暂时不可用",
				requestId: reqId,
			}),
			{ status: 502, headers: errHeaders },
		);
	}

	const outHeaders = new Headers({
		"content-type":
			upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
		"cache-control": "no-store",
	});
	if (guest.setCookie) outHeaders.set("set-cookie", guest.setCookie);
	return new Response(upstream.body, {
		status: upstream.status,
		headers: outHeaders,
	});
}

export const chatApi = new Elysia({ prefix: "/api" })
	.post("/chat/stream", {}, async ({ request }) => relayChatStream(request))
	.get("/chat/quota", async ({ request }) => relayChatQuota(request));
