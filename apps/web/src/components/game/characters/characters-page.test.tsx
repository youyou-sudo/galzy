// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharactersPage } from "./characters-page";

/** 详情接口不在本用例范围内：给一个永不 reject 的假查询 */
vi.mock("./character-queries", () => ({
	characterInfoQueryOptions: (id: string) => ({
		queryKey: ["character-info", id],
		queryFn: async () => ({ id, name: "遠野 秋葉" }),
	}),
}));

const roster = {
	characters: [
		{
			id: "c1",
			name: "遠野 秋葉",
			rosterRole: "main",
			spoiler: "none",
			imageUrl: null,
		},
	],
};

function mount() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<CharactersPage data={roster} />
		</QueryClientProvider>,
	);
}

/** 弹窗是否还处于打开态（Base UI 关闭后会残留到退场结束，所以看 data 属性） */
function dialogOpen(): boolean {
	const dialog = document.querySelector('[role="dialog"]');
	if (!dialog) return false;
	return dialog.closest("[data-closed]") === null;
}

afterEach(() => {
	cleanup();
	window.history.replaceState(null, "", "/");
});

describe("CharacterPage 弹窗返回手势", () => {
	it("点开角色后往历史栈压入一条弹窗记录（返回手势才有得弹）", async () => {
		const view = mount();
		const card = view.container
			.querySelector("[data-character-name]")
			?.closest("button");
		expect(card).not.toBeNull();

		fireEvent.click(card as Element);
		await waitFor(() => expect(dialogOpen()).toBe(true));

		const state = window.history.state as Record<string, unknown> | null;
		expect(state?.__galzy_modal__).toBe("character-info");
	});

	it("返回（popstate）只关弹窗，不离开当前路由", async () => {
		window.history.replaceState(null, "", "/v19073/characters");
		const view = mount();
		const card = view.container
			.querySelector("[data-character-name]")
			?.closest("button");
		fireEvent.click(card as Element);
		await waitFor(() => expect(dialogOpen()).toBe(true));

		window.dispatchEvent(new PopStateEvent("popstate"));

		await waitFor(() => expect(dialogOpen()).toBe(false));
		expect(window.location.pathname).toBe("/v19073/characters");
	});
});
