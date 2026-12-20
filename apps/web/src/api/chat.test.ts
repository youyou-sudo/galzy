import { afterEach, describe, expect, it, vi } from "vitest";
import { chatApi, relayChatQuota, relayChatStream } from "./chat";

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
			return new Response(
				sseStream(['data: {"type":"delta","text":"hi"}\n\n']),
				{
					status: 200,
					headers: { "content-type": "text/event-stream; charset=utf-8" },
				},
			);
		}) as unknown as typeof fetch;

		const res = await relayChatStream(request(), {
			apiBase: "http://api.test",
		});
		expect(calls[0].url).toBe("http://api.test/chat/stream");
		const headers = calls[0].init.headers as Headers;
		// 未登录且无 galzy_guest_id：沿用原 cookie 并追加新生成的游客 ID
		const cookie = headers.get("cookie") ?? "";
		expect(cookie).toContain("session=abc");
		expect(cookie).toMatch(/galzy_guest_id=[0-9a-f-]{36}/);
		expect(headers.get("content-type")).toBe("application/json");
		expect(headers.get("x-client-ip")).toBe("");
		expect(headers.get("x-request-id")).toBeTruthy();
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("x-accel-buffering")).toBe("no");
		const setCookie = res.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("galzy_guest_id=");
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Max-Age=31536000");
		expect(await res.text()).toContain('"text":"hi"');
	});

	it("已有合法 galzy_guest_id 时沿用且不再下发 Set-Cookie；better-auth 会话不下发游客 cookie", async () => {
		const calls: Array<{ init: RequestInit }> = [];
		globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
			calls.push({ init });
			return new Response("data: [DONE]\n\n", {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		}) as unknown as typeof fetch;
		const guestId = "11111111-1111-4111-8111-111111111111";
		const existing = new Request("http://web.test/api/chat/stream", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: `galzy_guest_id=${guestId}`,
			},
			body: '{"conversationId":"conv-0001","history":[]}',
		});
		const res = await relayChatStream(existing, { apiBase: "http://api.test" });
		expect((calls[0].init.headers as Headers).get("cookie")).toBe(
			`galzy_guest_id=${guestId}`,
		);
		expect(res.headers.get("set-cookie")).toBeNull();

		const authed = new Request("http://web.test/api/chat/stream", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: "better-auth.session_token=abc",
			},
			body: '{"conversationId":"conv-0001","history":[]}',
		});
		const authedRes = await relayChatStream(authed, {
			apiBase: "http://api.test",
		});
		expect((calls[1].init.headers as Headers).get("cookie")).toBe(
			"better-auth.session_token=abc",
		);
		expect(authedRes.headers.get("set-cookie")).toBeNull();
	});

	it("放开原先 64 KiB 限制（长对话正常转发）；超过 maxBodyBytes 安全上限时返回 413", async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response("data: [DONE]\n\n", {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				}),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const longHistory = JSON.stringify({
			conversationId: "conv-0001",
			history: [{ role: "user", content: "x".repeat(200 * 1024) }],
		});
		const okRes = await relayChatStream(
			new Request("http://web.test/api/chat/stream", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: longHistory,
			}),
			{ apiBase: "http://api.test" },
		);
		expect(okRes.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const overCapRes = await relayChatStream(
			new Request("http://web.test/api/chat/stream", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: longHistory,
			}),
			{ apiBase: "http://api.test", maxBodyBytes: 1024 },
		);
		expect(overCapRes.status).toBe(413);
		expect(await overCapRes.json()).toMatchObject({
			code: "payload_too_large",
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("relayChatQuota 转发 cookie 与 x-client-ip，回传 no-store 与 Set-Cookie", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		globalThis.fetch = vi.fn(async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return Response.json({ limit: 20, used: 2, remaining: 18 });
		}) as unknown as typeof fetch;
		const res = await relayChatQuota(
			new Request("http://web.test/api/chat/quota", {
				headers: {
					"x-forwarded-for": "203.0.113.9, 10.0.0.1",
					cookie: "a=b",
				},
			}),
			{ apiBase: "http://api.test" },
		);
		expect(calls[0].url).toBe("http://api.test/chat/quota");
		const headers = calls[0].init.headers as Headers;
		expect(headers.get("x-client-ip")).toBe("203.0.113.9");
		expect(headers.get("cookie")).toMatch(/galzy_guest_id=/);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(res.headers.get("set-cookie")).toContain("galzy_guest_id=");
		expect(await res.json()).toMatchObject({ remaining: 18 });
	});

	it("未登录 401 与 Retry-After 原样透传", async () => {
		globalThis.fetch = vi.fn(async () =>
			Response.json(
				{ code: "unauthenticated", message: "请先登录", requestId: "r1" },
				{ status: 401 },
			),
		) as unknown as typeof fetch;
		const res = await relayChatStream(request(), {
			apiBase: "http://api.test",
		});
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
		const res = await relayChatStream(request(), {
			apiBase: "http://api.test",
		});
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
		globalThis.fetch = vi.fn(
			async () =>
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
		globalThis.fetch = vi.fn(
			async () =>
				new Response("data: [DONE]\n\n", {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				}),
		) as unknown as typeof fetch;
		const res = await chatApi.handle(request());
		expect(res.status).toBe(200);
	});
});
