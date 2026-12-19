/**
 * 缓慢滚动定位：把元素滚进视口（攻略页签的锚定、封面下方的「下载」按钮都用它）。
 *
 * 为什么不用 `scrollIntoView({ behavior: "smooth" })`：
 * - 原生 smooth 的时长与曲线由浏览器决定（几百毫秒、随距离变化），拿不到
 *   「不管多远都慢慢滑过去」这个稳定手感，所以这里按帧插值自己算；
 * - 原生 smooth 在开始的一刻就把终点算死。攻略页签上方还有客户端异步内容
 *   （作品概览的标签卡），数据在动画期间到达会把锚点往下推，原生会停回旧位置；
 *   这里每帧重算终点，落点跟着元素走。
 *
 * 对齐方式与 `scrollIntoView` 一致，各取所需：
 * - `scrollElementToTop` = `block: "start"`：让位 `html { scroll-padding-top }`
 *   （固定顶栏 + 余量），元素不会滚到顶栏底下；
 * - `scrollElementToCenter` = `block: "center"`：「下载」按钮定位文件列表时用，
 *   居中不需要让位顶栏。
 * 两者的终点都夹到文档可滚范围 —— 内容不够长时就是「尽量靠上 / 居中」。
 */

/** 动画时长（ms）：比原生 smooth 慢一档，能看清是滑过去而不是跳过去。 */
const DEFAULT_DURATION_MS = 720;

/**
 * 动画结束后的跟随窗口（ms）：封面 / 截图 / 头像等图片与懒加载区块晚到时
 * 会把锚点上方内容撑开、把已滚到的锚点推离视口。窗口内逐帧监测锚点的
 * 文档坐标，发生位移就立刻把滚动位置纠正回来；窗口过后不再跟随。
 * 评论锚点取 6s（覆盖图片延迟到达 + settle），用户中途主动滚动随时停。
 */
export const ANCHOR_FOLLOW_MS = 6_000;

/** easeInOutCubic：两头收得住、中途最快，落点不急停 */
function easeInOutCubic(t: number): number {
	return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined") return false;
	if (typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** html 上 scroll-padding-top 的解析值（calc/var 在 getComputedStyle 里已是 px） */
export function scrollPaddingTop(): number {
	if (typeof window === "undefined") return 0;
	const parsed = Number.parseFloat(
		window.getComputedStyle(document.documentElement).scrollPaddingTop,
	);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** 文档能滚到的最大 top；布局还没算完（scrollHeight 为 0）时不当作上限 */
function maxScrollTop(): number {
	return Math.max(
		0,
		document.documentElement.scrollHeight - window.innerHeight,
	);
}

/** 夹到文档可滚范围；内容不够长时就是「尽量靠上 / 居中」 */
function clampScrollTop(top: number): number {
	const floor = Math.max(top, 0);
	const max = maxScrollTop();
	return max > 0 ? Math.min(floor, max) : floor;
}

/**
 * 元素顶边对齐（block:start）对应的文档滚动位置：扣掉 scroll-padding-top，
 * 并夹到可滚范围。单独导出给单测直接断言几何，不必驱动整段动画。
 */
export function anchorScrollTop(
	el: Element,
	paddingTop = scrollPaddingTop(),
): number {
	const top = el.getBoundingClientRect().top + window.scrollY - paddingTop;
	return clampScrollTop(top);
}

/** 元素中线对齐（block:center）对应的文档滚动位置，同样夹到可滚范围 */
export function centerScrollTop(el: Element): number {
	const rect = el.getBoundingClientRect();
	const top =
		rect.top + window.scrollY - (window.innerHeight - rect.height) / 2;
	return clampScrollTop(top);
}

function scrollTopTo(top: number): void {
	// 显式 instant：逐帧写入不能被 `html { scroll-behavior: smooth }` 再平滑一次
	window.scrollTo({ top, behavior: "instant" });
}

/** 取消函数：提前结束动画（重新锚定 / 卸载 / 取消导航时调用） */
export type AnchorScroll = () => void;

/**
 * 缓慢把元素滚到 `targetTop(el)` 算出的位置，返回取消函数。
 * prefers-reduced-motion 命中或时长 <= 0 时退化成瞬时定位。
 */
function animateScroll(
	el: Element,
	targetTop: (el: Element) => number,
	duration: number,
	followMs = 0,
): AnchorScroll {
	if (typeof window === "undefined") return () => {};

	let frame = 0;
	let stopped = false;
	/** 跟随阶段起点（动画结束的时刻，毫秒时间戳）；null 表示还没进跟随 */
	let followStart: number | null = null;
	/** 上次确认的锚点文档坐标（rect.top + scrollY）；纯滚动不改变它，布局位移会 */
	let lastDocTop: number | null = null;

	function detach() {
		window.removeEventListener("wheel", stop);
		window.removeEventListener("touchstart", stop);
		window.removeEventListener("keydown", stop);
	}

	function stop() {
		if (stopped) return;
		stopped = true;
		if (frame) window.cancelAnimationFrame(frame);
		frame = 0;
		detach();
	}

	/** 当前锚点的文档坐标；布局位移（上方内容撑开）会改变它，滚动本身不会 */
	const docTop = () => el.getBoundingClientRect().top + window.scrollY;

	/**
	 * 进入跟随阶段：以当前文档坐标为基准，窗口内每帧检查。
	 * 锚点被上方晚到的内容推下去时立刻纠正滚动（瞬时写入，不再演动画）；
	 * 用户主动滚动 / 触摸 / 按键仍走 stop() 立刻退出，不跟用户抢。
	 */
	function enterFollow(now: number) {
		if (followMs <= 0) {
			stop();
			return;
		}
		followStart = now;
		lastDocTop = docTop();
		frame = window.requestAnimationFrame(followTick);
	}

	function followTick(now: number) {
		if (stopped) return;
		if (!el.isConnected || followStart === null) {
			stop();
			return;
		}
		if (now - followStart > followMs) {
			stop();
			return;
		}
		const current = docTop();
		// 文档坐标变了 = 布局位移（纯滚动时 rect 与 scrollY 反向变化、和不变）。
		// 阈值内不更新基准，让亚像素位移攒到一起再纠正。
		if (lastDocTop !== null && Math.abs(current - lastDocTop) > 1) {
			lastDocTop = current;
			const desired = targetTop(el);
			if (Math.abs(desired - window.scrollY) > 1) {
				scrollTopTo(desired);
			}
			// 纠正自己的滚动不改变文档坐标，基准无需改
		}
		frame = window.requestAnimationFrame(followTick);
	}

	if (prefersReducedMotion() || duration <= 0) {
		scrollTopTo(targetTop(el));
		if (followMs > 0) {
			window.addEventListener("wheel", stop, { passive: true });
			window.addEventListener("touchstart", stop, { passive: true });
			window.addEventListener("keydown", stop);
			// 基准时间取下一帧：首帧 tick 的 now 与动画路径一致
			frame = window.requestAnimationFrame((now) => {
				if (stopped) return;
				enterFollow(now);
			});
		}
		return stop;
	}
	/**
	 * 起点位置与起点时间都取首帧，不在调用时取：
	 * 父级 layout effect（例如 furin 恢复历史位置）可能排在这里之后执行，
	 * 调用时读到的 scrollY 会在首帧前被它改掉。
	 */
	let originY: number | null = null;
	let originTime = 0;

	function tick(now: number) {
		if (stopped) return;
		if (!el.isConnected) {
			stop();
			return;
		}
		if (originY === null) {
			originY = window.scrollY;
			originTime = now;
			// 已经到位就别演一遍空动画
			if (Math.abs(targetTop(el) - originY) < 1) {
				enterFollow(now);
				return;
			}
		}
		const t = Math.min(1, (now - originTime) / duration);
		// 终点每帧重算：动画期间上方内容长高/变矮，落点跟着锚点走
		const end = targetTop(el);
		if (t < 1) {
			scrollTopTo(originY + (end - originY) * easeInOutCubic(t));
			frame = window.requestAnimationFrame(tick);
			return;
		}
		// 最后一帧按当前锚点精确落位（渲染取整不会留下 1px 缝）
		scrollTopTo(end);
		enterFollow(now);
	}

	// 用户中途自己滚：立刻让位，不跟用户抢
	window.addEventListener("wheel", stop, { passive: true });
	window.addEventListener("touchstart", stop, { passive: true });
	window.addEventListener("keydown", stop);
	frame = window.requestAnimationFrame(tick);
	return stop;
}

/** 缓慢把元素顶边滚到视口顶部（block:start，让位固定顶栏） */
export function scrollElementToTop(
	el: Element,
	{
		duration = DEFAULT_DURATION_MS,
		followMs = 0,
	}: { duration?: number; followMs?: number } = {},
): AnchorScroll {
	return animateScroll(el, anchorScrollTop, duration, followMs);
}

/** 缓慢把元素滚到视口正中（block:center） */
export function scrollElementToCenter(
	el: Element,
	{ duration = DEFAULT_DURATION_MS }: { duration?: number } = {},
): AnchorScroll {
	return animateScroll(el, centerScrollTop, duration);
}
