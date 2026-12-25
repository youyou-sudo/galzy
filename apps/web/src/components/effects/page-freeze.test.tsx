// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageFreezeLoader } from "./page-freeze-loader";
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
