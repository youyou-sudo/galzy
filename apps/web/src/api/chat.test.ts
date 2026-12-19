import { afterEach, describe, expect, it, vi } from "vitest";
import { chatApi, relayChatStream } from "./chat";

const realFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
});

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

function request(body = '{"conversationId":"c1","history":[]}') {
	return new Request("http://web.test/api/chat/stream", {
		method: "POST",
		headers: { "content-type": "application/json", cookie: "session=abc" },
		body,
	});
}

describe("relayChatStream", () => {
	it("透传 cookie/content-type 并原样流式回传 SSE 响应头", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return new Response(sseStream(['data: {"type":"delta","text":"hi"}\n\n']), {
				status: 200,
				headers: { "content-type": "text/event-stream; charset=utf-8" },
			});
		}) as unknown as typeof fetch;

		const res = await relayChatStream(request(), { apiBase: "http://api.test" });
		expect(calls[0].url).toBe("http://api.test/chat/stream");
		const headers = calls[0].init.headers as Headers;
		expect(headers.get("cookie")).toBe("session=abc");
		expect(headers.get("content-type")).toBe("application/json");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("x-accel-buffering")).toBe("no");
		expect(await res.text()).toContain('"text":"hi"');
	});

	it("未登录 401 与 Retry-After 原样透传", async () => {
		globalThis.fetch = vi.fn(async () =>
			Response.json(
				{ code: "unauthenticated", message: "请先登录", requestId: "r1" },
				{ status: 401 },
			),
		) as unknown as typeof fetch;
		const res = await relayChatStream(request(), { apiBase: "http://api.test" });
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "unauthenticated" });

		globalThis.fetch = vi.fn(async () =>
			Response.json(
				{ code: "user_rate_limited", message: "太快了", requestId: "r2" },
				{ status: 429, headers: { "retry-after": "7" } },
			),
		) as unknown as typeof fetch;
		const limited = await relayChatStream(request(), {
			apiBase: "http://api.test",
		});
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBe("7");
	});

	it("API 不可达时返回 502 JSON", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		globalThis.fetch = vi.fn(async () => {
			throw new TypeError("ECONNREFUSED");
		}) as unknown as typeof fetch;
		const res = await relayChatStream(request(), { apiBase: "http://api.test" });
		expect(res.status).toBe(502);
		expect(await res.json()).toMatchObject({ code: "upstream_unavailable" });
	});

	it("SSE 长推理间隙每 heartbeatMs 发送注释心跳，且不破坏后续事件", async () => {
		let upstreamController!: ReadableStreamDefaultController<Uint8Array>;
		const upstreamBody = new ReadableStream<Uint8Array>({
			start(controller) {
				upstreamController = controller;
			},
		});
		globalThis.fetch = vi.fn(async () =>
			new Response(upstreamBody, {
				status: 200,
				headers: { "content-type": "text/event-stream; charset=utf-8" },
			}),
		) as unknown as typeof fetch;

		const res = await relayChatStream(request(), {
			apiBase: "http://api.test",
			heartbeatMs: 20,
		});
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		const first = await reader.read();
		expect(decoder.decode(first.value)).toBe(": keep-alive\n\n");

		upstreamController.enqueue(
			new TextEncoder().encode('data: {"type":"delta","text":"hi"}\n\n'),
		);
		const second = await reader.read();
		expect(decoder.decode(second.value)).toContain('"text":"hi"');
		await reader.cancel();
	});

	it("挂载在 /api/chat/stream 路由上", async () => {
		globalThis.fetch = vi.fn(async () =>
			new Response('data: [DONE]\n\n', {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			}),
		) as unknown as typeof fetch;
		const res = await chatApi.handle(request());
		expect(res.status).toBe(200);
	});
});
