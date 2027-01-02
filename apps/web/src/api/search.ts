import { api } from "@libs";
import { Elysia } from "elysia";

export const searchApi = new Elysia({ prefix: "/api" })
	.get("/search", {}, async ({ request }) => {
		const q = new URL(request.url).searchParams.get("q");
		if (!q) {
			return new Response("喵喵什么都不知道喵，请提供搜索关键词喵～", {
				status: 400,
			});
		}
		const { data, error } = await api.search.get({ query: { q, limit: 100 } });
		if (error) {
			// Eden 不 throw：API 故障/网络错误都落在 error 上，必须显式处理，
			// 不能把 200+null 当成正常结果返回。
			return new Response(JSON.stringify({ message: "搜索服务出错喵~" }), {
				status: 502,
				headers: { "content-type": "application/json" },
			});
		}
		// 不做任何响应缓存：搜索每次实时回源 Meilisearch。
		return Response.json(data);
	})
	.get("/search/suggest", {}, async ({ request }) => {
		const sp = new URL(request.url).searchParams;
		const q = sp.get("q") ?? "";
		const r18Param = sp.get("r18");
		const r18 =
			r18Param === "false" ? false : r18Param === "true" ? true : undefined;
		const limitRaw = Number(sp.get("limit"));
		const limit =
			Number.isFinite(limitRaw) && limitRaw >= 1 && limitRaw <= 15
				? Math.floor(limitRaw)
				: 8;

		const { data, error } = await api.search.suggest.get({
			query: { q, r18, limit },
		});
		if (error || !data) {
			return Response.json({
				q,
				hotKeywords: [],
				games: [],
				tags: [],
				producers: [],
			});
		}
		return Response.json(data);
	});
