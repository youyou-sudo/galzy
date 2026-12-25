import { useEffect } from "react";
import type { PageFreezeController } from "./page-freeze-runtime";

/**
 * 延迟加载的「离开 / 长时间无操作缓慢冻结」入口组件。
 * - SSR 与首屏水合阶段不渲染任何 DOM、不加载着色器代码
 * - 等待页面 `load` 完成且主线程空闲（`requestIdleCallback`）后再动态 `import()` 独立 JS chunk
 */
export function PageFreezeLoader() {
	useEffect(() => {
		let cancelled = false;
		let started = false;
		let idleHandle: number | undefined;
		let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
		let controller: PageFreezeController | null = null;

		const loadRuntime = () => {
			if (cancelled || started) return;
			started = true;
			void import("./page-freeze-runtime")
				.then(({ mountPageFreeze }) => {
					if (cancelled) return;
					controller = mountPageFreeze();
				})
				.catch(() => {
					// 装饰性特效，加载失败静默降级
				});
		};

		const scheduleIdle = () => {
			if (cancelled || started) return;
			if (typeof requestIdleCallback === "function") {
				idleHandle = requestIdleCallback(loadRuntime, { timeout: 2500 });
			} else {
				fallbackTimer = setTimeout(loadRuntime, 1500);
			}
		};

		if (document.readyState === "complete") {
			scheduleIdle();
		} else {
			window.addEventListener("load", scheduleIdle, { once: true });
		}

		// 兜底：若页面资源长耗时未触发 load，4 秒后仍按空闲挂载
		const capTimer = setTimeout(scheduleIdle, 4000);

		return () => {
			cancelled = true;
			clearTimeout(capTimer);
			if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
			window.removeEventListener("load", scheduleIdle);
			if (
				idleHandle !== undefined &&
				typeof cancelIdleCallback === "function"
			) {
				cancelIdleCallback(idleHandle);
			}
			controller?.dispose();
			controller = null;
		};
	}, []);

	return null;
}
