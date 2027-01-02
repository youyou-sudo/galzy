import { type AdSlotPayload, isTopAdSlotHiddenPath } from "@web/lib/adverts";
import { requestStorage } from "@web/lib/request-context";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdSlotMock = vi.hoisted(() =>
	vi.fn(
		async (_args: { data: { key: string } }): Promise<AdSlotPayload | null> =>
			null,
	),
);

vi.mock("@web/server/adverts", () => ({
	getAdSlot: getAdSlotMock,
}));

const { loadNavAdSlot, loadTopAdSlot } = await import("@web/lib/adverts-data");

function requestFor(pathname: string): Request {
	return new Request(`http://localhost${pathname}`);
}

const payload: AdSlotPayload = {
	slot: {
		key: "home_top",
		name: "首页顶部横幅",
		maxItems: 1,
		mobileMode: "carousel",
		carouselInterval: 0,
	},
	desktop: [
		{
			id: 1,
			name: "dzmm",
			image: "/dzmm.webp",
			href: "https://x.test",
			device: "all",
		},
	],
	mobile: [],
};

beforeEach(() => {
	getAdSlotMock.mockReset();
});

describe("loadTopAdSlot", () => {
	it("首页返回在投素材，供 SSR 首帧直接渲染广告", async () => {
		getAdSlotMock.mockResolvedValueOnce(payload);

		await expect(loadTopAdSlot(requestFor("/"))).resolves.toEqual(payload);
		expect(getAdSlotMock).toHaveBeenCalledWith({ data: { key: "home_top" } });
	});

	it("后台路由跳过请求，省掉一次无用的 API 调用", async () => {
		await expect(
			loadTopAdSlot(requestFor("/admin/adverts")),
		).resolves.toBeNull();
		expect(getAdSlotMock).not.toHaveBeenCalled();
	});

	it("接口异常时降级为不展示，不把整页拖挂", async () => {
		getAdSlotMock.mockRejectedValueOnce(new Error("502 Bad Gateway"));

		await expect(loadTopAdSlot(requestFor("/"))).resolves.toBeNull();
	});

	it("站内切页（?_furin=data）不再取数，切页不背一次广告接口往返", async () => {
		const raw = new Request("http://localhost/?_furin=data");
		const result = await requestStorage.run({ request: raw }, () =>
			loadTopAdSlot(requestFor("/")),
		);

		expect(result).toBeNull();
		expect(getAdSlotMock).not.toHaveBeenCalled();
	});

	it("没有 request 时按普通页面处理，不抛错", async () => {
		getAdSlotMock.mockResolvedValueOnce(payload);

		await expect(loadTopAdSlot(undefined)).resolves.toEqual(payload);
	});

	it("/chat 不展示顶部横幅：直接跳过取数（D6：Chat 页顶部不要 AI 广告）", async () => {
		await expect(loadTopAdSlot(requestFor("/chat"))).resolves.toBeNull();
		await expect(loadTopAdSlot(requestFor("/chat/"))).resolves.toBeNull();
		// 根布局 loader 只传 pathname（不带 request）时同样跳过
		await expect(loadTopAdSlot(undefined, "/chat")).resolves.toBeNull();
		expect(getAdSlotMock).not.toHaveBeenCalled();
	});

	it("/user 与 /user/:id 不展示顶部横幅：直接跳过取数", async () => {
		await expect(loadTopAdSlot(requestFor("/user"))).resolves.toBeNull();
		await expect(loadTopAdSlot(requestFor("/user/"))).resolves.toBeNull();
		await expect(loadTopAdSlot(requestFor("/user/u123"))).resolves.toBeNull();
		await expect(loadTopAdSlot(undefined, "/user")).resolves.toBeNull();
		await expect(loadTopAdSlot(undefined, "/user/u123")).resolves.toBeNull();
		expect(getAdSlotMock).not.toHaveBeenCalled();
	});

	it("其他页面的横幅照常取数（/chat 与 /user 外不受影响）", async () => {
		getAdSlotMock.mockResolvedValueOnce(payload);

		await expect(loadTopAdSlot(requestFor("/games"))).resolves.toEqual(payload);
		getAdSlotMock.mockResolvedValueOnce(payload);
		await expect(loadTopAdSlot(requestFor("/"))).resolves.toEqual(payload);
		expect(getAdSlotMock).toHaveBeenCalledTimes(2);
	});
});

describe("isTopAdSlotHiddenPath", () => {
	it("只命中 /chat 与 /user（含尾斜杠与子路径）", () => {
		for (const p of ["/chat", "/chat/", "/user", "/user/", "/user/u123"]) {
			expect(isTopAdSlotHiddenPath(p)).toBe(true);
		}
		for (const p of ["/", "/chatx", "/users", "/userx", "/games", "/tools"]) {
			expect(isTopAdSlotHiddenPath(p)).toBe(false);
		}
	});
});

describe("loadNavAdSlot", () => {
	it("顶栏推广位按 header_nav 取数，与横幅位互不干扰", async () => {
		getAdSlotMock.mockResolvedValueOnce(payload);

		await expect(loadNavAdSlot(requestFor("/"))).resolves.toEqual(payload);
		expect(getAdSlotMock).toHaveBeenCalledWith({ data: { key: "header_nav" } });
	});

	it("后台与切页照样跳过，推广位不额外打接口", async () => {
		await expect(loadNavAdSlot(requestFor("/admin"))).resolves.toBeNull();
		expect(getAdSlotMock).not.toHaveBeenCalled();
	});

	it("接口异常时安静地不展示推广入口", async () => {
		getAdSlotMock.mockRejectedValueOnce(new Error("502 Bad Gateway"));

		await expect(loadNavAdSlot(requestFor("/"))).resolves.toBeNull();
	});

	it("/chat 只跳过横幅位，顶栏导航推广位照常取数", async () => {
		getAdSlotMock.mockResolvedValueOnce(payload);

		await expect(loadNavAdSlot(requestFor("/chat"))).resolves.toEqual(payload);
		expect(getAdSlotMock).toHaveBeenCalledWith({ data: { key: "header_nav" } });
	});
});
