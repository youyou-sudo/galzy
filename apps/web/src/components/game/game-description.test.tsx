// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	GAME_DESCRIPTION_ANCHOR_ID,
	GameDescription,
	gameDescriptionText,
	handleGameDescriptionLinkClick,
	scrollToGameDescription,
} from "./game-description";

/**
 * 缓动曲线由 `@web/lib/anchor-scroll` 自己的单测覆盖，
 * 这里只断言「该不该慢滚、滚到哪个元素、hash 不命中时不滚」。
 */
const anchorSpy = vi.hoisted(() => ({
	targets: [] as Element[],
	cancel: vi.fn(),
}));

vi.mock("@web/lib/anchor-scroll", () => ({
	scrollElementToTop: (el: Element) => {
		anchorSpy.targets.push(el);
		return anchorSpy.cancel;
	},
}));

function setHash(hash: string) {
	window.history.pushState(null, "", `/${hash}`);
}

beforeEach(() => {
	anchorSpy.targets.length = 0;
	anchorSpy.cancel.mockClear();
	setHash("");
});

afterEach(() => {
	cleanup();
	setHash("");
});

describe("GameDescription", () => {
	it("完整简介渲染在带锚点的区块里，没有简介则不渲染", () => {
		const view = render(<GameDescription description="完整简介正文" />);
		const section = view.container.querySelector(
			`#${GAME_DESCRIPTION_ANCHOR_ID}`,
		);
		expect(section).not.toBeNull();
		expect(section?.textContent).toContain("游戏简介");
		expect(section?.textContent).toContain("完整简介正文");

		cleanup();
		const empty = render(<GameDescription description={null} />);
		expect(
			empty.container.querySelector(`#${GAME_DESCRIPTION_ANCHOR_ID}`),
		).toBeNull();
	});

	it("正式文本优先 otherData，其次 vn 原文，都没有给空串", () => {
		expect(
			gameDescriptionText({
				otherData: { description: "整理版" },
				vn: { description: "原文" },
			}),
		).toBe("整理版");
		expect(gameDescriptionText({ vn: { description: "原文" } })).toBe("原文");
		expect(gameDescriptionText({ otherData: { description: "" } })).toBe("");
		expect(gameDescriptionText(null)).toBe("");
	});

	it("带 #game-description 跳进来时，把简介锚点交给缓慢滚动", () => {
		setHash(`#${GAME_DESCRIPTION_ANCHOR_ID}`);
		const view = render(<GameDescription description="完整简介正文" />);
		const section = view.container.querySelector<HTMLElement>(
			`#${GAME_DESCRIPTION_ANCHOR_ID}`,
		);
		expect(section).not.toBeNull();
		expect(anchorSpy.targets).toEqual([section]);
	});

	it("没有锚点时不滚动，hashchange 后命中锚点才滚", () => {
		const view = render(<GameDescription description="完整简介正文" />);
		expect(anchorSpy.targets).toHaveLength(0);

		setHash(`#${GAME_DESCRIPTION_ANCHOR_ID}`);
		window.dispatchEvent(new HashChangeEvent("hashchange"));
		const section = view.container.querySelector(
			`#${GAME_DESCRIPTION_ANCHOR_ID}`,
		);
		expect(anchorSpy.targets).toEqual([section]);
	});

	it("卸载时取消正在播的慢滚", () => {
		setHash(`#${GAME_DESCRIPTION_ANCHOR_ID}`);
		const view = render(<GameDescription description="完整简介正文" />);
		expect(anchorSpy.targets).toHaveLength(1);
		view.unmount();
		expect(anchorSpy.cancel).toHaveBeenCalledTimes(1);
	});
});

describe("「查看更多」点击", () => {
	it("已在本页（锚点已在 DOM）时拦掉原生 hash 跳转，改走慢滚", () => {
		const view = render(<GameDescription description="完整简介正文" />);
		const section = view.container.querySelector(
			`#${GAME_DESCRIPTION_ANCHOR_ID}`,
		);
		// 地址栏还没有 hash：正是「滑回概览卡再点一次」的场景
		expect(window.location.hash).toBe("");
		const preventDefault = vi.fn();
		handleGameDescriptionLinkClick({ preventDefault });

		expect(preventDefault).toHaveBeenCalledTimes(1);
		expect(anchorSpy.targets).toEqual([section]);
		// 锚点写回地址栏，但不触发原生跳转
		expect(window.location.hash).toBe(`#${GAME_DESCRIPTION_ANCHOR_ID}`);
	});

	it("锚点不在 DOM（不在详情页签）时不拦截，交给正常导航", () => {
		expect(scrollToGameDescription()).toBe(false);
		const preventDefault = vi.fn();
		handleGameDescriptionLinkClick({ preventDefault });
		expect(preventDefault).not.toHaveBeenCalled();
		expect(anchorSpy.targets).toHaveLength(0);
	});

	it("连续点两次只保留一段动画，旧的不再抢滚动", () => {
		const view = render(<GameDescription description="完整简介正文" />);
		expect(scrollToGameDescription()).toBe(true);
		expect(scrollToGameDescription()).toBe(true);
		expect(anchorSpy.cancel).toHaveBeenCalledTimes(1);
		expect(anchorSpy.targets).toHaveLength(2);
		view.unmount();
	});
});
