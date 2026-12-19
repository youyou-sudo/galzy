import { guardAbortStream } from "@web/lib/proxy-fetch";
import { Elysia } from "elysia";

export type ChatRelayOptions = {
	apiBase?: string;
};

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

	return new Response(guardAbortStream(upstream.body), {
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
