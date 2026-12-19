import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Vitest runs against the app sources with the same path aliases the Furin
 * build uses (tsconfig paths). Component tests opt into jsdom per file with
 * the @vitest-environment docblock.
 *
 * `@teyik0/furin` 0.9.0-alpha.17 的根导出只声明了 `bun` 条件（没有 `import`），
 * Node 条件下的 Vitest 解析不到包根；测试里导入的页面会用到 `defineRoute` 等
 * 根导出，所以这里显式指到包内的 `src/furin.ts`（与 Bun 条件解析到的文件一致）。
 */
export default defineConfig({
	resolve: {
		tsconfigPaths: true,
		alias: [
			{
				find: /^@teyik0\/furin$/,
				replacement: fileURLToPath(
					new URL(
						"./node_modules/@teyik0/furin/src/furin.ts",
						import.meta.url,
					),
				),
			},
		],
	},
	test: {
		include: ["src/**/*.test.{ts,tsx}"],
		globals: false,
	},
});
