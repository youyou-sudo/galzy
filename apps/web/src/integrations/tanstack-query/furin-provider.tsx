import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import { type ReactNode, useEffect, useState } from "react";

const defaultOptions = {
	queries: {
		// 后台改成 SPA 式导航后，页面数据只在客户端加载：留 5 分钟缓存，
		// 在后台各页之间来回切换时直接命中上次的数据（stale 也会先渲染再后台刷新），
		// 不会每进一次页面就看一次骨架。
		gcTime: 5 * 60_000,
		staleTime: 30_000,
	},
} as const;

const PERSIST_PREFIXES = new Set([
	"gameDetail",
	"gameTags",
	"gameList",
	"homeCollections",
	"totalCount",
	"hotGames",
	"topics",
	"topic",
	"comments",
	"searchTags",
]);

const PERSIST_MAX_AGE = 30 * 60 * 1000;
const QUERY_CACHE_KEY = "galzy:query-cache";

/** Only successful, whitelisted public queries are persisted (same rule as before). */
export function shouldPersistQuery(query: {
	queryKey: readonly unknown[];
	state?: { status?: string };
}) {
	return (
		PERSIST_PREFIXES.has(String(query.queryKey[0])) &&
		query.state?.status === "success"
	);
}

function createPersister(storage: Storage) {
	return {
		persistClient: async (client: unknown) => {
			try {
				storage.setItem(QUERY_CACHE_KEY, JSON.stringify(client));
			} catch {
				/* quota exceeded */
			}
		},
		restoreClient: async () => {
			try {
				const raw = storage.getItem(QUERY_CACHE_KEY);
				return raw ? JSON.parse(raw) : undefined;
			} catch {
				return undefined;
			}
		},
		removeClient: async () => {
			try {
				storage.removeItem(QUERY_CACHE_KEY);
			} catch {
				/* ignore */
			}
		},
	};
}

export function createAppQueryClient(): QueryClient {
	return new QueryClient({ defaultOptions });
}

/**
 * 当前构建号：furin 会把 build id 写进文档（`<meta name="furin-build-id">`），
 * 开发模式没有这个标签，退化成空串。
 *
 * 它必须是 persist 的 `buster`：迁移到 furin 之后 `window.__BUILD_ID__` 再也没人
 * 赋值，buster 恒为空串，于是上一版（甚至上一次部署）落盘的查询快照也会被恢复，
 * 旧数据 / 旧结构在新构建的首帧里渲染 → hydration mismatch。换成随构建变化的
 * build id 后，部署即失效。
 */
function currentBuildId(): string {
	if (typeof document === "undefined") return "";
	return (
		document
			.querySelector('meta[name="furin-build-id"]')
			?.getAttribute("content") ?? ""
	);
}

export default function QueryProvider({ children }: { children: ReactNode }) {
	const [queryClient] = useState(createAppQueryClient);

	/**
	 * 恢复必须等首屏 hydration 提交之后。`persistQueryClientRestore` 是
	 * microtask 级别的异步：在 render 期间启动它，恢复会落在 hydration 首次渲染
	 * 之前，把上次访问的旧数据灌进缓存——首次客户端渲染于是和 SSR HTML 不一致，
	 * React 抛 #418 并把整份 document 重新渲染（head 里的 script 会重复一遍）。
	 * 放进 effect 后，首帧只可能读到 loader 播种的数据；`hydrate()` 本身也会跳过
	 * 缓存里更新的条目（dataUpdatedAt 比较），不会覆盖刚播种的 SSR 数据。
	 */
	useEffect(() => {
		const [unsubscribe, restorePromise] = persistQueryClient({
			queryClient,
			persister: createPersister(window.localStorage),
			maxAge: PERSIST_MAX_AGE,
			buster: currentBuildId(),
			dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery },
		});
		restorePromise.catch(() => unsubscribe());
		return unsubscribe;
	}, [queryClient]);

	return (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
}
