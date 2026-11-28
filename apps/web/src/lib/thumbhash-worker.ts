/**
 * thumbhash 解码 Worker 的创建入口。
 *
 * Bun 的打包器不会把 `new Worker(new URL("./thumbhash.worker.ts",
 * import.meta.url))` 变成产物文件——原样输出后浏览器只能去取未哈希的 `.ts`，
 * 生产环境是 404。客户端构建由 `furin.config.ts` 的插件接管本模块：Worker 源码
 * 已被单独打成自包含 bundle，运行时以 Blob URL 创建（同源、无额外请求）。
 *
 * 下面这份实现是兜底：开发模式的 dev server 会即时编译 `.ts`，SSR 包不会走到
 * 这里（`lib/image.ts#getWorker()` 先判 `window`）。
 */
export function createThumbhashWorker(): Worker {
	return new Worker(new URL("./thumbhash.worker.ts", import.meta.url), {
		type: "module",
	});
}
