// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameCoverLightbox } from "./game-cover-lightbox";

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

afterEach(() => {
	cleanup();
	window.history.replaceState(null, "", "/");
});

describe("GameCoverLightbox", () => {
	it("opens the viewer when the trigger is clicked", async () => {
		render(
			<GameCoverLightbox alt="测试封面" src="https://example.com/cover.jpg">
				<div data-testid="cover-trigger">封面</div>
			</GameCoverLightbox>,
		);

		fireEvent.click(screen.getByTestId("cover-trigger"));

		const dialog = await screen.findByRole("dialog");
		expect(dialog).toBeTruthy();
		expect(
			await screen.findByRole("button", { name: "关闭大图" }),
		).toBeTruthy();
		await waitFor(() => {
			expect(dialog.getAttribute("aria-modal")).toBe("true");
		});
	});

	it("pushes a same-url history entry so mobile back can dismiss it", () => {
		render(
			<GameCoverLightbox alt="测试封面" src="https://example.com/cover.jpg">
				<div data-testid="cover-trigger">封面</div>
			</GameCoverLightbox>,
		);

		const lengthBefore = window.history.length;
		fireEvent.click(screen.getByTestId("cover-trigger"));

		expect(window.history.length).toBe(lengthBefore + 1);
		expect(window.history.state).toMatchObject({
			__galzyCoverLightbox: true,
		});
	});

	it("loadSrc 解析成功后用解析到的地址打开灯箱", async () => {
		const loadSrc = vi.fn(async () => "https://example.com/shot.png");
		render(
			<GameCoverLightbox alt="文件截图" loadSrc={loadSrc}>
				<div data-testid="file-trigger">截图</div>
			</GameCoverLightbox>,
		);

		fireEvent.click(screen.getByTestId("file-trigger"));

		expect(loadSrc).toHaveBeenCalledTimes(1);
		expect(await screen.findByRole("dialog")).toBeTruthy();
	});

	it("loadSrc 未返回前重复点击只请求一次", async () => {
		let resolveSrc: (value: string) => void = () => {};
		const loadSrc = vi.fn(
			() =>
				new Promise<string>((resolve) => {
					resolveSrc = resolve;
				}),
		);
		render(
			<GameCoverLightbox alt="文件截图" loadSrc={loadSrc}>
				<div data-testid="file-trigger">截图</div>
			</GameCoverLightbox>,
		);

		const trigger = screen.getByTestId("file-trigger");
		fireEvent.click(trigger);
		fireEvent.click(trigger);

		expect(loadSrc).toHaveBeenCalledTimes(1);

		resolveSrc("https://example.com/shot.png");
		expect(await screen.findByRole("dialog")).toBeTruthy();
	});

	it("loadSrc 失败时不打开灯箱、不压历史栈，并回调 onError", async () => {
		const onError = vi.fn();
		const loadSrc = vi.fn(async () => {
			throw new Error("boom");
		});
		render(
			<GameCoverLightbox alt="文件截图" loadSrc={loadSrc} onError={onError}>
				<div data-testid="file-trigger">截图</div>
			</GameCoverLightbox>,
		);

		const lengthBefore = window.history.length;
		fireEvent.click(screen.getByTestId("file-trigger"));

		await waitFor(() => {
			expect(onError).toHaveBeenCalledTimes(1);
		});
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(window.history.length).toBe(lengthBefore);
		expect(window.history.state).toBeNull();
	});
});
