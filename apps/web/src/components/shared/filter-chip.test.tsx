// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterChip } from "./filter-chip";

afterEach(cleanup);

describe("FilterChip", () => {
	it("单选：点选一项后回调并关闭菜单", async () => {
		const onChange = vi.fn();
		render(
			<FilterChip
				filter={{
					id: "order",
					label: "方向",
					value: "desc",
					hideAll: true,
					options: [
						{ value: "desc", label: "降序" },
						{ value: "asc", label: "升序" },
					],
					onChange,
				}}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /降序/ }));
		const menu = await screen.findByRole("menu");
		fireEvent.click(within(menu).getByRole("menuitemradio", { name: "升序" }));

		expect(onChange).toHaveBeenCalledWith("asc");
		// Base UI 的 RadioItem 默认 closeOnClick=false，必须由我们的包装改成 true
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	});

	it("「全部」也是单选：选中后关闭菜单", async () => {
		const onChange = vi.fn();
		render(
			<FilterChip
				filter={{
					id: "status",
					label: "状态",
					value: "pending",
					allLabel: "全部状态",
					options: [{ value: "pending", label: "待处理" }],
					onChange,
				}}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /待处理/ }));
		const menu = await screen.findByRole("menu");
		fireEvent.click(
			within(menu).getByRole("menuitemradio", { name: "全部状态" }),
		);

		expect(onChange).toHaveBeenCalledWith("");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	});

	it("多选：勾选后保持展开，方便连续选", async () => {
		const onChange = vi.fn();
		render(
			<FilterChip
				filter={{
					id: "queue",
					label: "队列",
					multi: true,
					value: [],
					options: [{ value: "a", label: "队列 A" }],
					onChange,
				}}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /全部队列/ }));
		const menu = await screen.findByRole("menu");
		fireEvent.click(
			within(menu).getByRole("menuitemcheckbox", { name: /队列 A/ }),
		);

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeNull();
	});
});
