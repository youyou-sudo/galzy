// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCmmentsMock = vi.fn();

vi.mock("@web/lib/nav", () => ({
	useNavigate: () => vi.fn(),
	usePathname: () => "/v17/comment",
}));

vi.mock("@web/server/auth/auth-client", () => ({
	authClient: {
		getSession: async () => ({
			data: {
				user: {
					id: "me-1",
					name: "测试喵",
					image: "",
				},
			},
			error: null,
		}),
	},
}));

vi.mock("@web/server/comments", () => ({
	createCmments: (...args: unknown[]) => createCmmentsMock(...args),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

const { replyCardStore, replycardActions } = await import(
	"@web/stores/reply-edit-input"
);
const { ReplyEidtInput, formatReplySnippet } = await import(
	"./reply-edit-input"
);

function mockDesktopViewport(matches: boolean) {
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn().mockImplementation((query: string) => ({
			matches,
			media: query,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})),
	});
}

function renderInput(props?: {
	showTypeSelector?: boolean;
	withInlineTargetId?: string;
}) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<ReplyEidtInput
				targetType="game"
				targetId="v17"
				commentscomp={true}
				showTypeSelector={props?.showTypeSelector ?? true}
			/>
			{props?.withInlineTargetId && (
				<div data-comment-slot={props.withInlineTargetId}>
					<ReplyEidtInput
						reId={props.withInlineTargetId}
						targetType="game"
						targetId="v17"
						commentscomp={false}
						showTypeSelector={false}
					/>
				</div>
			)}
		</QueryClientProvider>,
	);
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
	createCmmentsMock.mockReset();
	createCmmentsMock.mockResolvedValue({ id: "new-comment-1" });
	replycardActions.close();
});

afterEach(() => {
	cleanup();
	replycardActions.close();
	document.body.innerHTML = "";
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: originalMatchMedia,
	});
});

describe("悬浮固定评论输入框（ReplyEidtInput）", () => {
	it("formatReplySnippet 会折叠空白并清理常见 Markdown 标记", () => {
		expect(
			formatReplySnippet(
				"**你好**\n\n这是一条带 `code` 和 [链接](https://a.com) 的评论",
			),
		).toBe("你好 这是一条带 code 和 链接 的评论");
	});

	it("移动端：点击回复后在底部浮层上方显示胶囊，提交为回复；点击 X 取消后提交为正常一级评论", async () => {
		mockDesktopViewport(false);
		const { findByLabelText, queryByRole, getByRole, getByLabelText } =
			renderInput({ withInlineTargetId: "c-root" });

		const textarea = await findByLabelText("发布评论");
		expect(queryByRole("status")).toBeNull();

		// 1. 触发回复：移动端底部浮层上方出现「回复 @紫缘 ：……」胶囊，不会在评论下挂载内联框
		act(() => {
			replycardActions.openReId("c-root", {
				id: "c-root",
				userId: "u1",
				userName: "紫缘",
				content: "这是一条很长的被回复评论内容",
			});
		});

		const capsule = getByRole("status");
		expect(capsule.textContent).toContain("回复");
		expect(capsule.textContent).toContain("@紫缘");
		expect(capsule.textContent).toContain("这是一条很长的被回复评论内容");
		expect(
			document.querySelector('[data-layout="desktop-inline-reply"]'),
		).toBeNull();

		// 2. 在回复态下提交 → 带上 parentId 与 replyToUserId
		fireEvent.change(textarea, { target: { value: "我来回复你啦" } });
		fireEvent.click(getByLabelText("发送评论"));

		await waitFor(() => {
			expect(createCmmentsMock).toHaveBeenCalledTimes(1);
		});
		expect(createCmmentsMock.mock.calls.at(-1)?.[0]).toEqual({
			data: {
				type: "comment",
				targetType: "game",
				targetId: "v17",
				content: "我来回复你啦",
				parentId: "c-root",
				replyToUserId: "u1",
			},
		});

		// 提交成功后胶囊自动关闭
		await waitFor(() => {
			expect(queryByRole("status")).toBeNull();
		});

		// 3. 再次触发回复，然后点胶囊末尾的 X 取消回复
		act(() => {
			replycardActions.openReId("c-reply-1", {
				id: "c-reply-1",
				userId: "u2",
				userName: "小缘",
				content: "第二条回复",
			});
		});
		expect(getByRole("status").textContent).toContain("@小缘");

		fireEvent.click(getByLabelText("取消回复"));
		await waitFor(() => {
			expect(queryByRole("status")).toBeNull();
		});

		// 4. 取消回复后正常输入并发送 → 一级评论（parentId / replyToUserId 为 undefined）
		fireEvent.change(textarea, { target: { value: "取消回复后发一级评论" } });
		fireEvent.click(getByLabelText("发送评论"));

		await waitFor(() => {
			expect(createCmmentsMock).toHaveBeenCalledTimes(2);
		});
		expect(createCmmentsMock.mock.calls.at(-1)?.[0]).toEqual({
			data: {
				type: "comment",
				targetType: "game",
				targetId: "v17",
				content: "取消回复后发一级评论",
				parentId: undefined,
				replyToUserId: undefined,
			},
		});
	});

	it("桌面端：点击回复直接在该评论下方出现内联回复框，顶部卡片保持一级评论不受影响", async () => {
		mockDesktopViewport(true);
		const { findByLabelText, queryByRole, getByLabelText } = renderInput({
			withInlineTargetId: "c-root",
		});

		const topTextarea = await findByLabelText("发布评论");
		expect(topTextarea.closest("form")?.getAttribute("data-layout")).toBe(
			"desktop-inline",
		);
		expect(
			document.querySelector('[data-layout="desktop-inline-reply"]'),
		).toBeNull();

		// 点击回复：在该评论槽位下出现内联回复框，顶部卡片不出现回复胶囊
		act(() => {
			replycardActions.openReId("c-root", {
				id: "c-root",
				userId: "u1",
				userName: "紫缘",
				content: "这是一条评论",
			});
		});

		expect(queryByRole("status")).toBeNull();
		const inlineTextarea = await findByLabelText("回复 @紫缘");
		const inlineForm = inlineTextarea.closest("form");
		expect(inlineForm?.getAttribute("data-layout")).toBe(
			"desktop-inline-reply",
		);
		expect(
			inlineTextarea.closest('[data-comment-slot="c-root"]'),
		).not.toBeNull();

		// 内联回复框提交 → 带上 parentId 与 replyToUserId，并在成功后收起
		fireEvent.change(inlineTextarea, { target: { value: "直接在这里回复" } });
		const inlineSubmit = inlineForm?.querySelector(
			'button[aria-label="发送评论"]',
		);
		expect(inlineSubmit).not.toBeNull();
		fireEvent.click(inlineSubmit as Element);

		await waitFor(() => {
			expect(createCmmentsMock).toHaveBeenCalledTimes(1);
		});
		expect(createCmmentsMock.mock.calls.at(-1)?.[0]).toEqual({
			data: {
				type: "comment",
				targetType: "game",
				targetId: "v17",
				content: "直接在这里回复",
				parentId: "c-root",
				replyToUserId: "u1",
			},
		});
		await waitFor(() => {
			expect(
				document.querySelector('[data-layout="desktop-inline-reply"]'),
			).toBeNull();
		});

		// 再次打开内联回复框，点击取消按钮后收起
		act(() => {
			replycardActions.openReId("c-root", {
				id: "c-root",
				userId: "u1",
				userName: "紫缘",
				content: "这是一条评论",
			});
		});
		await findByLabelText("回复 @紫缘");
		fireEvent.click(getByLabelText("取消回复"));
		await waitFor(() => {
			expect(
				document.querySelector('[data-layout="desktop-inline-reply"]'),
			).toBeNull();
		});
	});

	it("桌面端在最前方渲染内联卡片（含 Ctrl + Enter 提示），移动端默认单行胶囊并在聚焦时展开", async () => {
		// 桌面端：内联卡片，带 Ctrl + Enter 提示
		mockDesktopViewport(true);
		const desktopView = renderInput();
		const desktopTextarea = await desktopView.findByLabelText("发布评论");
		const desktopForm = desktopTextarea.closest("form");
		expect(desktopForm?.getAttribute("data-layout")).toBe("desktop-inline");
		expect(desktopForm?.textContent).toContain("Ctrl + Enter");
		desktopView.unmount();

		// 移动端：底部悬浮单行胶囊，聚焦时展开为双行，空内容失焦恢复单行
		mockDesktopViewport(false);
		const mobileView = renderInput();
		const mobileTextarea = await mobileView.findByLabelText("发布评论");
		const mobileForm = mobileTextarea.closest("form");
		expect(mobileForm?.getAttribute("data-layout")).toBe("mobile-floating");
		expect(mobileForm?.getAttribute("data-composing")).toBe("false");

		fireEvent.focus(mobileTextarea);
		expect(mobileForm?.getAttribute("data-composing")).toBe("true");

		fireEvent.blur(mobileTextarea);
		expect(mobileForm?.getAttribute("data-composing")).toBe("false");
	});

	it("移动端：通过 Portal 挂到 body，软键盘弹出及页面滑动时钉在输入法上方 6px 并同步 store", async () => {
		mockDesktopViewport(false);
		const originalInnerHeight = window.innerHeight;
		const originalVisualViewport = window.visualViewport;
		const listeners = new Map<string, Set<EventListener>>();
		const fakeVV = {
			height: 844,
			offsetTop: 0,
			addEventListener: (type: string, fn: EventListener) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)?.add(fn);
			},
			removeEventListener: (type: string, fn: EventListener) => {
				listeners.get(type)?.delete(fn);
			},
			emit(type: string) {
				for (const fn of listeners.get(type) ?? []) {
					fn(new Event(type));
				}
			},
		};
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			value: 844,
		});
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			value: fakeVV,
		});

		try {
			const view = renderInput();
			const textarea = await view.findByLabelText("发布评论");
			const dock = textarea.closest(
				"[data-mobile-comment-dock='true']",
			) as HTMLElement | null;
			expect(dock).not.toBeNull();
			expect(dock?.parentElement).toBe(document.body);
			expect(dock?.getAttribute("data-keyboard-open")).toBe("false");
			expect(replyCardStore.state.mobileKeyboardOpen).toBe(false);

			// 模拟点击输入框 + 软键盘弹出 + 页面向上滑动 60px
			fireEvent.focus(textarea);
			fakeVV.height = 480;
			fakeVV.offsetTop = 60;
			act(() => {
				fakeVV.emit("resize");
				fakeVV.emit("scroll");
			});

			expect(dock?.getAttribute("data-keyboard-open")).toBe("true");
			expect(dock?.style.top).toBe("534px");
			expect(dock?.style.bottom).toBe("auto");
			expect(dock?.style.transform).toContain("-100%");
			expect(replyCardStore.state.mobileKeyboardOpen).toBe(true);

			// 模拟软键盘收起
			fireEvent.blur(textarea);
			fakeVV.height = 844;
			fakeVV.offsetTop = 0;
			act(() => {
				fakeVV.emit("resize");
			});

			expect(dock?.getAttribute("data-keyboard-open")).toBe("false");
			expect(dock?.style.top).toBe("");
			expect(replyCardStore.state.mobileKeyboardOpen).toBe(false);
		} finally {
			Object.defineProperty(window, "innerHeight", {
				configurable: true,
				value: originalInnerHeight,
			});
			Object.defineProperty(window, "visualViewport", {
				configurable: true,
				value: originalVisualViewport,
			});
		}
	});
});
