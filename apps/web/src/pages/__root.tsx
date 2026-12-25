import { defineRootRoute, HeadContent, Scripts } from "@teyik0/furin";
import { TopAdSlot } from "@web/components/adverts/top-ad-slot";
import { ChatWidget } from "@web/components/chat/chat-widget";
import { PageFreezeLoader } from "@web/components/effects/page-freeze-loader";
import Errors from "@web/components/error";
import RootError from "@web/components/root-error";
import RootNotFound from "@web/components/root-not-found";
import { RouteLoadingIndicator } from "@web/components/shared/route-loading-indicator";
import { TopProgressBar } from "@web/components/shared/top-progress-bar";
import { TooltipProvider } from "@web/components/ui/tooltip";
import { setPrefetchDevMode } from "@web/hooks/use-viewport-preload";
import QueryProvider from "@web/integrations/tanstack-query/furin-provider";
import {
	type AdSlotPayload,
	adSlotQueryKey,
	isTopAdSlotHiddenPath,
	TOP_AD_SLOT_KEY,
	TOP_NAV_SLOT_KEY,
} from "@web/lib/adverts";
import { loadNavAdSlot, loadTopAdSlot } from "@web/lib/adverts-data";
import { AUTH_QUERY_KEY } from "@web/lib/auth-session-key";
import { isPersonalizedPath } from "@web/lib/is-personalized-path";
import {
	computeVisualViewportMetrics,
	isEditableElement,
} from "@web/lib/mobile-viewport";
import { NavPathProvider, usePathname } from "@web/lib/nav";
import { useSeedQueries } from "@web/lib/query-seed";
import { isSpaDataRequest } from "@web/lib/spa-request";
import { type UmamiScript, umamiScript } from "@web/lib/umami";
import { getSession } from "@web/server/auth/auth.functions";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import Footer from "../components/Footer";
import Header from "../components/Header";
import "../styles.css";

/** 会话类型：根布局 loader 下发的会话（等价于用户菜单里 `['auth']` 的数据）。 */
type AuthSession = Awaited<ReturnType<typeof getSession>>;

/** Anti-flash theme bootstrap; must run before hydration paints. */
const THEME_INIT_SCRIPT =
	"(function(){try{var stored=window.localStorage.getItem('theme');var mode=(stored==='light'||stored==='dark'||stored==='auto')?stored:'auto';var prefersDark=window.matchMedia('(prefers-color-scheme: dark)').matches;var resolved=mode==='auto'?(prefersDark?'dark':'light'):mode;var root=document.documentElement;root.classList.remove('light','dark');root.classList.add(resolved);if(mode==='auto'){root.removeAttribute('data-theme')}else{root.setAttribute('data-theme',mode)}root.style.colorScheme=resolved;}catch(e){}})();";

type RootLayoutProps = {
	children: ReactNode;
	path: string;
	/** 本次请求的 query 串（含前导 ?），交给 NavPathProvider 供 SSR 期 useSearch 读取 */
	search: string;
	adSlot: AdSlotPayload | null;
	/** 顶栏导航广告位：顶栏最后一格推广入口（纯文字素材） */
	navAdSlot: AdSlotPayload | null;
	authSession: AuthSession;
	/** 本次渲染的会话是否可信（仅登录态相关页面为 true；用户视图走客户端查询） */
	authKnown: boolean;
	/** 是否开发模式（`bun --hot` 下空闲预取会阻塞调试，见 use-viewport-preload） */
	dev: boolean;
	/** 统计脚本配置（仅文档请求下非空） */
	umami: UmamiScript | null;
};

export const route = defineRootRoute()
	/**
	 * 根布局一律 SSR：源站不做任何服务端缓存，每次请求实时渲染；公开页允许
	 * CDN 边缘缓存（见 lib/cdn-cache.ts），个性化/评论页保持 no-store。
	 * 公开页不读会话，因此不存在「登录态被共享缓存复用」的问题。
	 *
	 * 广告位是公共数据，随页面一起渲染；登录态仍然只在
	 * `isPersonalizedPath()` 命中的页面于服务端取（见下方 loader）——
	 * 公开页面交给客户端查询，省掉每个访客一次会话往返。
	 */
	.config({ mode: "ssr" })
	// 0.9 的 TanStack 风格没有 error.tsx / not-found.tsx 特例文件：根边界显式挂在这里。
	.error(RootError)
	.notFound(RootNotFound)
	/**
	 * 顶部广告位在根布局取数（等价于重构前 `__root.tsx` 的 `beforeLoad` 预取）：
	 * SSR 首帧的 HTML 里就带广告，客户端 hydration 复用同一份数据，
	 * 不会出现「先没有广告、JS 执行后才补上」的空位与布局跳动。
	 *
	 * 登录态只在个性化页面随文档下发（用户菜单/后台守卫 hydration 命中，
	 * 不必等客户端 get-session）；用户视图交给客户端查询，首屏少一次阻塞。
	 */
	.loader(async ({ path, request }) => {
		const personalized = isPersonalizedPath(path);
		// 站内切页（?_furin=data）不重取会话、也不重复下发统计配置：
		// 客户端缓存里已经有会话，统计脚本也只在首屏文档里注入一次。
		const documentRequest = !isSpaDataRequest();
		const fetchAuth = personalized && documentRequest;
		// 两个广告位互不依赖：并发取数，别让顶栏推广位多背一个 API 往返
		const [adSlot, navAdSlot] = await Promise.all([
			loadTopAdSlot(undefined, path),
			loadNavAdSlot(undefined, path),
		]);
		return {
			adSlot,
			navAdSlot,
			authSession: fetchAuth ? await getSession() : null,
			authKnown: fetchAuth,
			dev: process.env.NODE_ENV !== "production",
			search: requestSearch(request),
			umami: documentRequest ? umamiScript() : null,
		};
	})
	.layout(
		({
			children,
			path,
			search,
			adSlot,
			navAdSlot,
			authSession,
			authKnown,
			dev,
			umami,
		}: RootLayoutProps) => (
			<html lang="zh-Hans" suppressHydrationWarning>
				<head>
					<script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
					{/*
					 * 站标显式声明：浏览器对 /favicon.ico 的隐式请求会被源站 301 到
					 * /public/favicon.ico，跳转后的地址一旦退回 http（CDN 回源协议），
					 * Chrome 会按混合内容拦掉图标，标签页就只剩默认图标。这里直接指向
					 * 真实静态路径，也顺带省掉一次跳转。
					 */}
					<link rel="icon" href="/public/favicon.ico" />
					{/* 封面来自图片子域：提前建连省一个 RTT（host 需与 API 的 GAME_IMAGE_BASE_URL 保持一致） */}
					<link rel="preconnect" href="https://vndb-t.galzy.moe" />
					{/* 访问统计：defer 下载、不阻塞首屏；未配置环境变量时整段消失 */}
					{umami ? (
						<script
							defer
							src={umami.scriptUrl}
							data-website-id={umami.websiteId}
						/>
					) : null}
					<HeadContent />
				</head>
				<body className="flex flex-col min-h-screen font-sans antialiased">
					<NavPathProvider initialPath={path} initialSearch={search}>
						<QueryProvider>
							<TooltipProvider>
								<AppChrome
									adSlot={adSlot}
									navAdSlot={navAdSlot}
									authSession={authSession}
									authKnown={authKnown}
									dev={dev}
								>
									{children}
								</AppChrome>
							</TooltipProvider>
							<Toaster position="top-center" />
						</QueryProvider>
					</NavPathProvider>
					<TopProgressBar />
					<RouteLoadingIndicator />
					<Scripts />
				</body>
			</html>
		),
	);

/** 本次请求的 query 串（含前导 ?；取不到时返回空串）。 */
function requestSearch(request: Request | undefined): string {
	if (!request) return "";
	try {
		return new URL(request.url).search;
	} catch {
		return "";
	}
}

/**
 * User / admin shell switch. /admin/** routes render their own AdminShell
 * layout (pages/admin/_route.tsx); everything else gets Header + ads + Footer.
 */
function AppChrome({
	children,
	adSlot,
	navAdSlot,
	authSession,
	authKnown,
	dev,
}: {
	children: ReactNode;
	adSlot: AdSlotPayload | null;
	navAdSlot: AdSlotPayload | null;
	authSession: AuthSession;
	authKnown: boolean;
	dev: boolean;
}) {
	// 开发模式（bun --hot 按需编译）下关掉空闲预取：一次预取要 1~8s，
	// 会把浏览器同源连接占满，本地调试时页面反而更卡；生产构建没有这个开销。
	setPrefetchDevMode(dev);
	// 把根布局 loader 拿到的广告位数据灌回与 TopAdSlot 同 key 的 query 缓存：
	// SSR 与 hydration 的首次渲染就能命中，组件内的 useQuery 不会再补一次请求。
	// 登录态只在「个性化页面」seed：用户视图的登录态由客户端查询取得，
	// 不能把 null 也 seed 进去（否则会误判未登录）。
	// 必须放在下面的 /admin 提前 return 之前，保持 hooks 调用顺序稳定。
	const seeds: Array<[readonly unknown[], unknown]> = [];
	if (adSlot !== null) seeds.push([adSlotQueryKey(TOP_AD_SLOT_KEY), adSlot]);
	if (navAdSlot !== null)
		seeds.push([adSlotQueryKey(TOP_NAV_SLOT_KEY), navAdSlot]);
	if (authKnown) seeds.push([AUTH_QUERY_KEY, authSession ?? null]);
	useSeedQueries(seeds);

	const pathname = usePathname();
	const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
	const isChatPage = pathname === "/chat" || pathname.startsWith("/chat/");
	// `/chat` 不展示顶部横幅（D6：Chat 页顶部不要 AI 广告），也不展示页脚，整屏固定高度仅内部消息列表滚动。
	const hideTopAd = isTopAdSlotHiddenPath(pathname);
	const mainRef = useRef<HTMLElement | null>(null);

	// 移动端 `/chat` 软键盘收起兜底：锁定根滚动并监听 visualViewport / focusout，
	// 防止输入法顶起视口后收起时输入框悬空下不来。
	useEffect(() => {
		if (!isChatPage || isAdmin) return;
		const main = mainRef.current;
		if (!main) return;

		const html = document.documentElement;
		const body = document.body;
		const prevHtmlOverflow = html.style.overflow;
		const prevBodyOverflow = body.style.overflow;
		const prevBodyOverscroll = body.style.overscrollBehavior;
		html.style.overflow = "hidden";
		body.style.overflow = "hidden";
		body.style.overscrollBehavior = "none";

		let baselineHeight = Math.max(window.innerHeight, html.clientHeight);
		const resetTimers = new Set<ReturnType<typeof setTimeout>>();

		const syncViewport = () => {
			if (window.scrollY !== 0 || window.scrollX !== 0) {
				window.scrollTo(0, 0);
			}
			const editableFocused = isEditableElement(document.activeElement);
			const vv = window.visualViewport;
			const visualHeight = vv ? vv.height : null;
			if (!editableFocused) {
				baselineHeight = Math.max(
					baselineHeight,
					window.innerHeight,
					html.clientHeight,
					visualHeight ?? 0,
				);
			}
			const metrics = computeVisualViewportMetrics({
				innerHeight: window.innerHeight,
				clientHeight: html.clientHeight,
				baselineHeight,
				visualHeight,
				visualOffsetTop: vv?.offsetTop ?? 0,
				editableFocused,
			});
			main.dataset.keyboardOpen = metrics.keyboardOpen ? "true" : "false";
			if (vv && metrics.keyboardOpen) {
				main.style.top = `${metrics.offsetTop}px`;
				main.style.bottom = "auto";
				main.style.height = `${metrics.height}px`;
			} else {
				main.style.top = "";
				main.style.bottom = "";
				main.style.height = "";
			}
		};

		const scheduleSync = () => {
			syncViewport();
			for (const delay of [50, 150, 300]) {
				const timer = setTimeout(() => {
					resetTimers.delete(timer);
					syncViewport();
				}, delay);
				resetTimers.add(timer);
			}
		};

		const handleOrientationChange = () => {
			baselineHeight = Math.max(window.innerHeight, html.clientHeight);
			scheduleSync();
		};

		syncViewport();
		const vv = window.visualViewport;
		vv?.addEventListener("resize", syncViewport);
		vv?.addEventListener("scroll", syncViewport);
		window.addEventListener("resize", syncViewport);
		window.addEventListener("orientationchange", handleOrientationChange);
		window.addEventListener("focusin", scheduleSync);
		window.addEventListener("focusout", scheduleSync);

		return () => {
			for (const timer of resetTimers) clearTimeout(timer);
			resetTimers.clear();
			vv?.removeEventListener("resize", syncViewport);
			vv?.removeEventListener("scroll", syncViewport);
			window.removeEventListener("resize", syncViewport);
			window.removeEventListener("orientationchange", handleOrientationChange);
			window.removeEventListener("focusin", scheduleSync);
			window.removeEventListener("focusout", scheduleSync);
			delete main.dataset.keyboardOpen;
			main.style.top = "";
			main.style.bottom = "";
			main.style.height = "";
			html.style.overflow = prevHtmlOverflow;
			body.style.overflow = prevBodyOverflow;
			body.style.overscrollBehavior = prevBodyOverscroll;
		};
	}, [isChatPage, isAdmin]);

	if (isAdmin) return <>{children}</>;

	return (
		<>
			<a
				href="#main-content"
				className="fixed top-3 left-3 z-[100] px-4 py-2 text-sm font-medium bg-background rounded-xl ring-1 ring-border shadow-lg transition-transform duration-200 -translate-y-20 focus:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
			>
				跳到主内容
			</a>
			<DeferredBackground />
			<PageFreezeLoader />
			<Header />
			<main
				ref={mainRef}
				id="main-content"
				tabIndex={-1}
				className={
					isChatPage
						? "fixed inset-0 flex overflow-hidden flex-col px-4 pt-[var(--app-header-height)] mx-auto w-full max-w-7xl outline-none sm:px-6"
						: "flex-1 px-4 pt-[var(--app-header-height)] mx-auto w-full max-w-7xl outline-none sm:px-6"
				}
			>
				{/* 顶部横幅全站常显（`/chat` 除外，见 isTopAdSlotHiddenPath）：条目页的五个非下载页签也照常出这条横幅，
				    只有页内广告（tips.tsx 的 Glgczujm）限定在下载页签。 */}
				{hideTopAd ? null : <TopAdSlot />}
				{children}
			</main>
			{isChatPage ? null : <Footer />}
			{isChatPage ? null : <ChatWidget />}
		</>
	);
}

/** Decorative background injected after load, off the critical path. */
function DeferredBackground() {
	const [src, setSrc] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		let idleHandle: number | undefined;
		const apply = () => {
			if (!cancelled) setSrc("/public/background.webp");
		};
		const schedule = () => {
			if (cancelled) return;
			if (typeof requestIdleCallback === "function") {
				idleHandle = requestIdleCallback(apply, { timeout: 1500 });
			} else {
				setTimeout(apply, 200);
			}
		};
		if (document.readyState === "complete") {
			schedule();
		} else {
			window.addEventListener("load", schedule, { once: true });
		}
		const timer = setTimeout(schedule, 2500);
		return () => {
			cancelled = true;
			clearTimeout(timer);
			window.removeEventListener("load", schedule);
			if (
				idleHandle !== undefined &&
				typeof cancelIdleCallback === "function"
			) {
				cancelIdleCallback(idleHandle);
			}
		};
	}, []);

	return (
		<div
			data-app-background=""
			className="fixed inset-0 -z-10 bg-center bg-cover bg-no-repeat opacity-30 dark:opacity-10"
			style={
				src
					? { backgroundImage: "url(" + JSON.stringify(src) + ")" }
					: undefined
			}
		/>
	);
}

export { Errors };
