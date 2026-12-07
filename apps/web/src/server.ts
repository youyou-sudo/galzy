import { furin } from "@teyik0/furin";
import { getAllCompileContexts } from "@teyik0/furin/internal";
import { api } from "@web/api";
import { applyCdnCacheHeaders } from "@web/lib/cdn-cache";
import { enterRequestContext } from "@web/lib/request-context";
import { Elysia } from "elysia";

export const port = Number(process.env.PORT ?? 3000);

/**
 * Container healthcheck entry used by the Dockerfile (the runtime image has no
 * shell or curl). Mirrors the previous Nitro binary healthcheck contract,
 * including Dokploy existing "healthcheck" spelling.
 */
const HEALTHCHECK =
	process.argv.includes("--healthcheck") ||
	process.argv.includes("healthcheck");

if (HEALTHCHECK) {
	const response = await fetch(
		"http://127.0.0.1:" + String(port) + "/api/health",
	).catch(() => null);
	process.exit(response?.ok ? 0 : 1);
}

/**
 * Furin server entry: Elysia owns HTTP, Furin owns pages.
 *
 * 页面一律 SSR：源站不接页面缓存后端、不订阅缓存失效频道，每次请求都实时渲染
 * （见 `pages/root.tsx` 的注释）。公开页面由 CDN 边缘缓存，响应头在下面的
 * `.wrap()` 里按路径改写（见 `lib/cdn-cache.ts`）；评论/后台/用户中心保持 no-store。
 *
 * 请求上下文必须在这里抓，而不是 Elysia 的 `onRequest`：
 * furin 在路由之前会先剥掉 SPA 导航标记（`?_furin=data`，见
 * `src/server/router/dispatch.ts#createRequestScope`），而它的 `.wrap()`
 * 比应用级 `onRequest` 更靠外——`onRequest` 拿到的已经是剥干净的页面 URL。
 * 用 `.wrap()` 把捕获放在最外层，`@web/lib/spa-request` 才能分辨
 * 「文档请求」和「站内切页数据请求」（后台切页不重跑鉴权/首屏取数全靠它）。
 */
const app = new Elysia()
	.wrap((fetch) => async (request: Request, ...rest: any[]) => {
		// 捕获原始 Request（含 `_furin=data`）后原样转交给下游 fetch
		enterRequestContext(request);
		const response = await fetch(request, ...rest);
		// WebSocket 升级没有 Response：`/_furin/events`（devtools / 浏览器事件通道）
		// 走 Elysia 的 .ws() 路由，server.upgrade() 成功后处理器返回 undefined，
		// Bun 已经发出 101。这里必须原样放行，否则下面读 response.status 会抛
		// 「undefined is not an object」并把每次 WS 连接记成 500。
		if (!(response instanceof Response)) return response;
		// 源站实时 SSR，但公开页面允许 CDN 边缘缓存：把 furin 的 no-store
		// 改写成 s-maxage（评论/后台/用户中心等保持 no-store）。
		return applyCdnCacheHeaders(request, response);
	})
	.use(api)
	.use(
		await furin({
			pagesDir: "./src/pages",
			style: "tanstack",
		}),
	);

/**
 * 修掉 furin 路由预加载清单里混进来的样式表。
 *
 * `<HeadContent />` 会把当前路由的 chunk 清单逐条交给 `preloadModule(href, { as:
 * "script" })`，而清单是按 Bun 的 metafile 闭包算出来的——从 JS chunk 的 import
 * 里连带把 CSS 产物也算了进去。浏览器于是按 JS 模块去解析 `/_client/*.css`，
 * 每次访问都报「Expected a JavaScript-or-Wasm module script … MIME type
 * text/css」（样式本身没坏，`<link rel="stylesheet">` 还在）。
 *
 * 运行时清单对象就是编译上下文里的那一份，启动前原地剔掉非 JS 条目即可，
 * 不碰 furin 的渲染逻辑，也不影响真正的脚本预加载。
 */
function dropStylesheetPreloads(): void {
	const keepScript = (href: string) => !href.endsWith(".css");
	for (const context of getAllCompileContexts().values()) {
		const manifest = context.preloadManifest;
		if (!manifest) continue;
		for (const [pattern, hrefs] of Object.entries(manifest.routes)) {
			manifest.routes[pattern] = hrefs.filter(keepScript);
		}
		for (const [key, hrefs] of Object.entries(manifest.modules)) {
			manifest.modules[key] = hrefs.filter(keepScript);
		}
	}
}

/**
 * 让「本机自取」绕过 HTTP(S)_PROXY。
 *
 * Bun 的 fetch 会读 HTTP(S)_PROXY / NO_PROXY。开发模式下 furin 用
 * `server.url.origin` 自取 `/_bun_hmr_entry` 来拼文档模板；服务默认绑定
 * `0.0.0.0`，这条自取就变成了 `http://0.0.0.0:3000/_bun_hmr_entry`。
 * 本机代理（Clash / v2ray 等）无法路由 0.0.0.0，会返回 502，页面于是变成
 * 「/_bun_hmr_entry returned 502」的开发错误页 —— 改业务代码、刷新浏览器都
 * 不会好，只有关代理或重启服务才恢复。
 *
 * 所以在 listen 之前，把绑定地址与本机回环补进 NO_PROXY（大小写两套变量都写，
 * 不同运行环境读的键名不一致）。生产容器通常没有代理变量，加这几项也无副作用。
 */
function bypassProxyForLocalOrigins(hostname: string): void {
	const locals = ["localhost", "127.0.0.1", "0.0.0.0", hostname];
	for (const key of ["NO_PROXY", "no_proxy"] as const) {
		const entries = new Set(
			(process.env[key] ?? "")
				.split(",")
				.map((item) => item.trim())
				.filter(Boolean),
		);
		for (const local of locals) entries.add(local);
		process.env[key] = [...entries].join(",");
	}
}

/**
 * 开发模式（`bun --hot src/server.ts`）自己监听端口。
 *
 * **生产构建绝不能导出 `startServer`**：furin 的 Bun 运行时只有在应用模块
 * 没有 `startServer` 时才走 `startProductionServer()`（见
 * `@teyik0/furin/src/adapter/bun/server.ts`），而滚动部署需要的
 * 「SIGTERM → 停止接新请求（其余路径一律 503）→ 等在途请求跑完 → `onShutdown`」
 * 以及 `/_furin/health/live`、`/_furin/health/ready`（draining 时返回 503）
 * 都长在那条路径里。自己 `app.listen()` 会把这整套静默跳过：SIGTERM 到达时
 * Bun 默认直接退进程，正在 SSR 的请求被切断，旧副本也无法被负载均衡摘除。
 */
async function startDevServer(): Promise<void> {
	if (app.server) return;
	// 开发模式下 compile context 由上面的 `await furin()` 注册——那发生在模块体
	// 之后，所以这里必须再修一次清单（生产环境由模块级调用处理）。
	dropStylesheetPreloads();
	const hostname = process.env.HOST ?? "0.0.0.0";
	bypassProxyForLocalOrigins(hostname);
	const instance = app.listen({ port, hostname });
	console.log(
		"[web] furin server listening on http://localhost:" +
			String(instance.server?.port),
	);
}

/**
 * 生产收尾钩子：furin 的停机流程在做完「拒绝新请求 → 关闭空闲连接 →
 * `server.stop()` 等在途请求 → `app.stop()`」之后调用它，用于释放应用自己
 * 持有的资源（当前没有），因此这里只记录一行日志，供编排层核对 drain 完成。
 */
export async function onShutdown(): Promise<void> {
	console.log("[web] drained, shutting down");
}

// 修掉 furin 路由预加载清单里混进来的样式表（必须在 listen 之前执行）。
// 生产环境由 furin 入口先注册 compile context、再 import 本模块，所以这里调用时
// 清单已经就绪；开发模式的 `furin()` 插件晚于模块体注册，`startDevServer()`
// 里会再修一次。
dropStylesheetPreloads();

if (import.meta.main) {
	await startDevServer();
}

export type App = typeof app;
export default app;
