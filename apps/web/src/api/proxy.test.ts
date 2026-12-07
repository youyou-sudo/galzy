import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyApi } from "./proxy";

/**
 * 就绪探针的契约：容器 HEALTHCHECK 打的是 `/api/health`，它必须回源 API 的
 * `/health`，并且只有 API 可达 + 数据库可用时才返回 200。
 */

const realFetch = globalThis.fetch;

function stubApi(response: Response | Error) {
	globalThis.fetch = vi.fn(async () => {
		if (response instanceof Error) throw response;
		return response;
	}) as unknown as typeof fetch;
}

function probe() {
	return proxyApi.handle(new Request("http://web.test/api/health"));
}

afterEach(() => {
	globalThis.fetch = realFetch;
	vi.restoreAllMocks();
});

describe("GET /api/health", () => {
	it("is ready when the API reports a healthy database", async () => {
		stubApi(Response.json({ ok: true, db: true, redis: true }));
		const res = await probe();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, db: true, redis: true });
		expect(res.headers.get("cache-control")).toBe("no-store");
	});

	it("reports redis separately without failing readiness", async () => {
		stubApi(Response.json({ ok: true, db: true, redis: false }));
		const res = await probe();
		expect(res.status).toBe(200);
		expect(((await res.json()) as { redis: boolean }).redis).toBe(false);
	});

	it("is not ready when the database is unavailable", async () => {
		stubApi(Response.json({ ok: true, db: false, redis: true }));
		const res = await probe();
		expect(res.status).toBe(503);
		expect(((await res.json()) as { db: boolean }).db).toBe(false);
	});

	it("is not ready when the API answers with an error status", async () => {
		stubApi(Response.json({ ok: false }, { status: 503 }));
		const res = await probe();
		expect(res.status).toBe(503);
	});

	it("is not ready when the API is unreachable", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		stubApi(new TypeError("ECONNREFUSED"));
		const res = await probe();
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ ok: false, api: "unreachable" });
	});
});
