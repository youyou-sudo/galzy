// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageFreezeLoader } from "./page-freeze-loader";
import { mountPageFreeze } from "./page-freeze-runtime";
import {
	beginFreeze,
	beginThaw,
	createInitialFreezeState,
	DEFAULT_PAGE_FREEZE_CONFIG,
	handleVisibleReturn,
	isEditableElement,
	markHidden,
	stepFreezeState,
} from "./page-freeze-state";

describe("page-freeze-state", () => {
	it("progresses smoothly from reading -> entering -> immersed -> exiting -> reading", () => {
		const state = createInitialFreezeState();
		const config = {
			...DEFAULT_PAGE_FREEZE_CONFIG,
			freezeDurationSec: 2,
			thawDurationSec: 1,
		};

		expect(state.stage).toBe("reading");
		expect(stepFreezeState(state, 0.016, config)).toBe(false);

		expect(beginFreeze(state)).toBe(true);
		expect(state.stage).toBe("entering");

		// Step forward in 0.1s increments until immersed
		for (let i = 0; i < 20; i++) {
			expect(stepFreezeState(state, 0.1, config)).toBe(true);
		}
		expect(state.stage).toBe("immersed");
		expect(state.progress).toBe(1);

		// Begin thawing
		expect(beginThaw(state)).toBe(true);
		expect(state.stage).toBe("exiting");

		let active = true;
		for (let i = 0; i < 12; i++) {
			active = stepFreezeState(state, 0.1, config);
		}
		expect(active).toBe(false);
		expect(state.stage).toBe("reading");
		expect(state.progress).toBe(0);
	});

	it("freezes proportionally when returning after tab was hidden past threshold", () => {
		const state = createInitialFreezeState();
		const config = {
			...DEFAULT_PAGE_FREEZE_CONFIG,
			hiddenFreezeThresholdMs: 5_000,
			freezeDurationSec: 10,
		};

		// Short away (< threshold) does not trigger freeze
		markHidden(state, 1_000);
		expect(handleVisibleReturn(state, 4_000, config)).toBe(false);
		expect(state.stage).toBe("reading");

		// Longer away (>= threshold) pre-freezes the viewport
		markHidden(state, 10_000);
		expect(handleVisibleReturn(state, 20_000, config)).toBe(true);
		expect(state.stage).toBe("entering");
		expect(state.progress).toBeGreaterThan(0.5);
		expect(state.progress).toBeLessThan(1);
	});

	it("identifies editable elements to avoid interrupting typing", () => {
		expect(isEditableElement({ tagName: "INPUT" } as unknown as Element)).toBe(
			true,
		);
		expect(
			isEditableElement({ tagName: "TEXTAREA" } as unknown as Element),
		).toBe(true);
		expect(
			isEditableElement({
				tagName: "DIV",
				isContentEditable: true,
			} as unknown as Element),
		).toBe(true);
		expect(isEditableElement({ tagName: "DIV" } as unknown as Element)).toBe(
			false,
		);
		expect(isEditableElement(null)).toBe(false);
	});
});

describe("mountPageFreeze pass-through & auto-unfreeze", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders a single bare canvas with pointer-events: none and no scroll-blocking backdrop/overflow styles, while cleaning up stale overlays", () => {
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});

		const stale = document.createElement("div");
		stale.setAttribute("data-page-freeze-overlay", "");
		stale.style.touchAction = "none";
		document.body.appendChild(stale);

		const ctrl = mountPageFreeze();
		try {
			expect(document.body.contains(stale)).toBe(false);
			const overlays = document.querySelectorAll<HTMLElement>(
				"[data-page-freeze-overlay]",
			);
			expect(overlays).toHaveLength(1);

			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");

			const overlay = overlays[0];
			expect(overlay?.tagName).toBe("CANVAS");
			expect(overlay?.style.pointerEvents).toBe("none");
			expect(overlay?.style.touchAction).toBe("auto");
			expect(overlay?.style.overflow).toBe("");
			expect(overlay?.style.backdropFilter).toBe("");
			expect(overlay?.children.length).toBe(0);
		} finally {
			ctrl.dispose();
		}
	});

	it("unfreezes and hides rapidly on wheel, touch swipe, and inner container scroll without calling preventDefault", () => {
		vi.useFakeTimers();
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});

		const innerScroller = document.createElement("div");
		document.body.appendChild(innerScroller);
		const ctrl = mountPageFreeze();
		try {
			// 1. Desktop mouse wheel / trackpad swipe
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");
			const overlay = document.querySelector<HTMLElement>(
				"[data-page-freeze-overlay]",
			);
			expect(overlay?.style.display).toBe("block");

			const wheelEvent = new WheelEvent("wheel", {
				deltaY: 120,
				bubbles: true,
				cancelable: true,
			});
			window.dispatchEvent(wheelEvent);
			expect(wheelEvent.defaultPrevented).toBe(false);
			expect(ctrl.getState().stage).toBe("exiting");
			expect(overlay?.style.opacity).toBe("0");

			vi.advanceTimersByTime(160);
			expect(ctrl.getState().stage).toBe("reading");
			expect(overlay?.style.display).toBe("none");

			// 2. Mobile / touchscreen swipe (touchmove)
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");
			const touchMoveEvent = new Event("touchmove", {
				bubbles: true,
				cancelable: true,
			});
			window.dispatchEvent(touchMoveEvent);
			expect(touchMoveEvent.defaultPrevented).toBe(false);
			expect(ctrl.getState().stage).toBe("exiting");
			expect(overlay?.style.opacity).toBe("0");

			vi.advanceTimersByTime(160);
			expect(ctrl.getState().stage).toBe("reading");
			expect(overlay?.style.display).toBe("none");

			// 3. Non-bubbling scroll on an inner overflow:auto container (e.g. /chat message list)
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");
			innerScroller.dispatchEvent(new Event("scroll", { bubbles: false }));
			expect(ctrl.getState().stage).toBe("exiting");
			vi.advanceTimersByTime(160);
			expect(ctrl.getState().stage).toBe("reading");
		} finally {
			ctrl.dispose();
			innerScroller.remove();
			vi.useRealTimers();
		}
	});

	it("unfreezes immediately on user keydown or pointer move without calling preventDefault", () => {
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});

		const ctrl = mountPageFreeze();
		try {
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");

			const keyEvent = new KeyboardEvent("keydown", {
				key: "a",
				bubbles: true,
				cancelable: true,
			});
			window.dispatchEvent(keyEvent);

			expect(keyEvent.defaultPrevented).toBe(false);
			expect(ctrl.getState().stage).toBe("exiting");

			// Re-freeze and verify pointer movement > 4px also unfreezes
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");
			window.dispatchEvent(
				new PointerEvent("pointermove", {
					clientX: 100,
					clientY: 100,
					bubbles: true,
				}),
			);
			window.dispatchEvent(
				new PointerEvent("pointermove", {
					clientX: 120,
					clientY: 100,
					bubbles: true,
				}),
			);
			expect(ctrl.getState().stage).toBe("exiting");
		} finally {
			ctrl.dispose();
		}
	});

	it("unfreezes automatically when page DOM content updates", async () => {
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});

		const host = document.createElement("div");
		document.body.appendChild(host);
		const ctrl = mountPageFreeze();
		try {
			ctrl.freeze(8);
			expect(ctrl.getState().stage).toBe("immersed");

			// Simulate page content update (e.g., streaming message, data refresh, toast)
			const item = document.createElement("span");
			item.textContent = "updated";
			host.appendChild(item);

			await Promise.resolve();
			expect(ctrl.getState().stage).toBe("exiting");
		} finally {
			ctrl.dispose();
			host.remove();
		}
	});

	it("keeps the canvas hidden until the first fresh frame is rendered to prevent flashing stale frozen frames", () => {
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			value: 1280,
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 800,
		});

		const rafQueue: FrameRequestCallback[] = [];
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb) => {
				rafQueue.push(cb);
				return rafQueue.length;
			});
		const cancelSpy = vi
			.spyOn(window, "cancelAnimationFrame")
			.mockImplementation(() => {});

		const mock2d = {
			save: vi.fn(),
			restore: vi.fn(),
			setTransform: vi.fn(),
			clearRect: vi.fn(),
			createRadialGradient: vi.fn(() => ({
				addColorStop: vi.fn(),
			})),
			fillRect: vi.fn(),
			fillStyle: "",
		};
		const getContextSpy = vi
			.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockImplementation((type: string) =>
				type === "2d" ? (mock2d as unknown as CanvasRenderingContext2D) : null,
			);

		const ctrl = mountPageFreeze();
		try {
			ctrl.freeze(0);
			const overlay = document.querySelector<HTMLElement>(
				"[data-page-freeze-overlay]",
			);
			expect(overlay?.style.display).toBe("block");
			// Before the first animation frame actually paints, keep canvas hidden
			expect(overlay?.style.visibility).toBe("hidden");
			expect(mock2d.clearRect).toHaveBeenCalled();

			// Run first rAF frame -> paints frame and reveals canvas
			const firstCb = rafQueue.shift();
			expect(firstCb).toBeTypeOf("function");
			firstCb?.(performance.now() + 16);
			expect(overlay?.style.visibility).toBe("visible");

			// Restarting a new session hides again until the next fresh frame paints
			ctrl.freeze(0);
			expect(overlay?.style.visibility).toBe("hidden");
		} finally {
			ctrl.dispose();
			rafSpy.mockRestore();
			cancelSpy.mockRestore();
			getContextSpy.mockRestore();
		}
	});
});

describe("PageFreezeLoader", () => {
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("renders nothing synchronously and defers loading the runtime until idle", async () => {
		vi.useFakeTimers();
		const originalRic = window.requestIdleCallback;
		const originalCancelRic = window.cancelIdleCallback;

		let scheduledIdle: IdleRequestCallback | null = null;
		window.requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
			scheduledIdle = cb;
			return 42;
		}) as unknown as typeof window.requestIdleCallback;
		window.cancelIdleCallback = vi.fn();

		Object.defineProperty(document, "readyState", {
			configurable: true,
			value: "complete",
		});

		const { container, unmount } = render(<PageFreezeLoader />);
		expect(container.innerHTML).toBe("");
		// Runtime must not be mounted synchronously during initial render
		expect(window.__galzyPageFreeze).toBeUndefined();
		expect(scheduledIdle).toBeTypeOf("function");

		unmount();
		expect(window.cancelIdleCallback).toHaveBeenCalledWith(42);

		window.requestIdleCallback = originalRic;
		window.cancelIdleCallback = originalCancelRic;
	});
});
