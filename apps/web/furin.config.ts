import { type FurinPlugin, defineConfig } from "@teyik0/furin/config";
import tailwind from "bun-plugin-tailwind";
import { fileURLToPath } from "node:url";

/**
 * thumbhash Worker 的入口（真正的 worker 源码，见 `src/lib/thumbhash.worker.ts`）。
 *
 * Bun 的打包器不会改写 `new Worker(new URL("./x.ts", import.meta.url))`：这段原样
 * 留在客户端产物里，浏览器于是去请求未哈希的 `/_client/thumbhash.worker.ts`——
 * 源站没有这个文件，返回 404，Worker 永远建不起来（占位图只剩主线程兜底解码）。
 *
 * 所以客户端构建时由下面的插件接管「创建 Worker 的工厂模块」：把 worker 单独打成
 * 一份自包含 bundle（thumbhash 一并内联），以字符串注入，运行时用 Blob URL 创建。
 * 必须在进入 Bun.build 之前先构建好：在插件的 onLoad 里再调 Bun.build 会和外层
 * 构建互相等待（实测直接卡死）。
 */
const THUMB_HASH_WORKER_ENTRY = fileURLToPath(
	new URL("./src/lib/thumbhash.worker.ts", import.meta.url),
);

async function bundleThumbHashWorker(): Promise<string> {
	const result = await Bun.build({
		entrypoints: [THUMB_HASH_WORKER_ENTRY],
		target: "browser",
		format: "esm",
		minify: true,
		sourcemap: "none",
	});
	if (!result.success) {
		throw new AggregateError(
			result.logs,
			"[galzy] failed to bundle src/lib/thumbhash.worker.ts",
		);
	}
	const [output] = result.outputs;
	if (!output) {
		throw new Error("[galzy] thumbhash worker bundle produced no output");
	}
	return await output.text();
}

const THUMB_HASH_WORKER_SOURCE = await bundleThumbHashWorker();

/**
 * 只在浏览器产物里替换 `src/lib/thumbhash-worker.ts`；SSR 包里那份工厂永远不会
 * 被执行（`getWorker()` 先判 `typeof window === "undefined"`），保持原样即可。
 */
function thumbHashWorkerPlugin(): FurinPlugin {
	return {
		name: "galzy-thumbhash-worker",
		setup(build) {
			// furin 的「服务端路由发现」也会用代理对象调用 setup()，那里没有 config。
			if (build.config?.target !== "browser") return;
			build.onLoad({ filter: /[\\/]thumbhash-worker\.ts$/ }, () => ({
				loader: "js",
				contents: [
					`const source = ${JSON.stringify(THUMB_HASH_WORKER_SOURCE)}`,
					"export function createThumbhashWorker() {",
					'  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }))',
					'  return new Worker(url, { type: "module" })',
					"}",
				].join("\n"),
			}));
		},
	};
}

export default defineConfig({
	rootDir: ".",
	pagesDir: "src/pages",
	style: "tanstack",
	serverEntry: "src/server.ts",
	reactCompiler: true,
	plugins: [{ ...tailwind, buildOnly: true }, thumbHashWorkerPlugin()],
});
