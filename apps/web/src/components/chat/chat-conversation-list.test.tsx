// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ChatDeleteDialog, ChatRenameDialog } from "./chat-dialogs";
import { ChatConversationList, type ConversationMeta } from "./chat-sidebar";

vi.mock("@web/lib/nav", () => ({
	Link: ({
		to,
		children,
		...props
	}: {
		to: string;
		children?: React.ReactNode;
	}) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));

beforeAll(() => {
	globalThis.ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
});

afterEach(() => {
	cleanup();
});

const conversations: ConversationMeta[] = [
	{
		id: "c1",
		title: "时间循环",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
	},
	{
		id: "c2",
		title: "校园日常",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	},
];

describe("会话列表（桌面/移动共用）", () => {
	it("渲染列表、高亮当前会话、点击切换与新建", () => {
		const onSelect = vi.fn();
		const onNew = vi.fn();
		const onRename = vi.fn();
		const onDelete = vi.fn();
		render(
			<ChatConversationList
				conversations={conversations}
				activeId="c1"
				onSelect={onSelect}
				onNew={onNew}
				onRename={onRename}
				onDelete={onDelete}
				guest
			/>,
		);
		const nav = screen.getByRole("navigation", { name: "会话列表" });
		expect(nav).toBeTruthy();
		const first = screen.getByRole("button", { name: /^时间循环/ });
		expect(first.getAttribute("aria-current")).toBe("true");
		expect(
			screen
				.getByRole("button", { name: /^校园日常/ })
				.getAttribute("aria-current"),
		).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /^校园日常/ }));
		expect(onSelect).toHaveBeenCalledWith("c2");
		fireEvent.click(screen.getByRole("button", { name: /新对话/ }));
		expect(onNew).toHaveBeenCalledTimes(1);
		expect(screen.getByText("游客记录只保存在这台设备上喵～")).toBeTruthy();
		expect(
			screen.getByRole("link", { name: "登录" }).getAttribute("href"),
		).toBe("/auth/login?return_to=/chat");
	});

	it("空列表与加载失败态", () => {
		const onRetry = vi.fn();
		const { rerender } = render(
			<ChatConversationList
				conversations={[]}
				activeId={null}
				onSelect={() => {}}
				onNew={() => {}}
				onRename={() => {}}
				onDelete={() => {}}
			/>,
		);
		expect(screen.getByText("还没有和喵喵聊过天呢～")).toBeTruthy();
		rerender(
			<ChatConversationList
				conversations={[]}
				activeId={null}
				error
				onRetry={onRetry}
				onSelect={() => {}}
				onNew={() => {}}
				onRename={() => {}}
				onDelete={() => {}}
			/>,
		);
		expect(screen.getByText("会话列表没加载出来喵…")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("每项「更多操作」菜单可打开重命名与删除", async () => {
		const onRename = vi.fn();
		const onDelete = vi.fn();
		render(
			<ChatConversationList
				conversations={conversations}
				activeId="c1"
				onSelect={() => {}}
				onNew={() => {}}
				onRename={onRename}
				onDelete={onDelete}
			/>,
		);
		const trigger = screen.getByRole("button", { name: "更多操作：时间循环" });
		fireEvent.click(trigger);
		await waitFor(() => expect(screen.getByText("重命名")).toBeTruthy());
		fireEvent.click(screen.getByText("重命名"));
		expect(onRename).toHaveBeenCalledWith(conversations[0]);
	});

	it("重命名对话框提交标题，空值禁用保存", async () => {
		const onSubmit = vi.fn(async () => {});
		render(
			<ChatRenameDialog
				open
				conversation={conversations[0]}
				onOpenChange={() => {}}
				onSubmit={onSubmit}
			/>,
		);
		const input = await waitFor(() => screen.getByLabelText("会话标题"));
		fireEvent.change(input, { target: { value: "   " } });
		expect(
			(screen.getByRole("button", { name: "保存" }) as HTMLButtonElement)
				.disabled,
		).toBe(true);
		fireEvent.change(input, { target: { value: "新标题" } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("新标题"));
	});

	it("删除确认对话框确认后调用 onConfirm", async () => {
		const onConfirm = vi.fn(async () => {});
		render(
			<ChatDeleteDialog
				open
				conversation={conversations[0]}
				onOpenChange={() => {}}
				onConfirm={onConfirm}
			/>,
		);
		await waitFor(() =>
			expect(screen.getByText("删掉之后聊天记录就找不回来了喵…")).toBeTruthy(),
		);
		fireEvent.click(screen.getByRole("button", { name: "删除" }));
		await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
	});
});
