import { proxyFetch } from "@web/lib/proxy-fetch";
import { Elysia } from "elysia";

const API_BASE = process.env.API_HOST ?? "http://localhost:3001";

/** 健康探针访问 API 的超时：必须明显短于容器 HEALTHCHECK 的 5s 超时。 */
const HEALTH_PROBE_TIMEOUT_MS = 2_000;

type ApiHealth = { ok?: boolean; db?: boolean; redis?: boolean };

/**
 * 就绪判定：**不只要证明进程活着，还要证明它依赖的 API（进而 PostgreSQL）可达**。
 *
 * 之前这里直接返回 `{ ok: true }`，于是容器 HEALTHCHECK 恒绿：API 没起、DB 连不上、
 * 迁移还没跑完时，新副本照样被判定健康并接流量，SSR 全部失败。滚动部署要求
 * 「共享的 Redis/PostgreSQL 依赖项可访问，再把新副本挂到负载均衡器」，所以这里
 * 回源 API 的 `/health`（它自己做 `SELECT 1` + Redis ping）。
 *
 * 判定口径：
 * - API 不可达 / 超时 / 非 2xx → 503；
 * - API 报了 `db: false`（连得上但数据库不可用）→ 503；
 * - Redis 只在响应体里如实上报，**不作为就绪门槛**：Redis 只承载锁/幂等/队列，
 *   缺失时业务会优雅降级；为一个可降级的依赖把所有 Web 副本摘出 LB，等于把
 *   局部降级放大成全站不可用。
 */
async function readiness(): Promise<Response> {
	const headers = { "cache-control": "no-store" };
	try {
		const res = await fetch(`${API_BASE}/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
		});
		const body = (await res.json().catch(() => null)) as ApiHealth | null;
		if (!(res.ok && body?.ok === true && body.db === true)) {
			return Response.json(
				{
					ok: false,
					api: res.status,
					db: body?.db === true,
					redis: body?.redis === true,
				},
				{ status: 503, headers },
			);
		}
		return Response.json(
			{ ok: true, db: true, redis: body.redis === true },
			{ headers },
		);
	} catch (error) {
		console.error(
			"[web] health probe failed:",
			error instanceof Error ? error.message : String(error),
		);
		return Response.json(
			{ ok: false, api: "unreachable", db: false, redis: false },
			{ status: 503, headers },
		);
	}
}

/**
 * Streamed proxies to the Elysia API, ported from the former
 * src/routes/api/* request handlers.
 */
export const proxyApi = new Elysia({ prefix: "/api" })
	.get("/health", {}, readiness)
	.all("/auth/*", {}, async ({ request }) => {
		const url = new URL(request.url);
		const targetUrl = API_BASE + url.pathname.replace("/api", "") + url.search;
		return proxyFetch(targetUrl, request, 30_000);
	})
	.post("/upload", {}, async ({ request }) => {
		return proxyFetch(API_BASE + "/media/uploadavatar", request, 60_000);
	})
	.post("/upload-image", {}, async ({ request }) => {
		return proxyFetch(API_BASE + "/media/uploadimage", request, 60_000);
	});
