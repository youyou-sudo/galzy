import { describe, expect, it } from "vitest";
import {
	buildManualSyncBatches,
	parseAddedRowTargets,
	VNDB_STAGE_LABELS,
	VNDB_TYPE_LABELS,
	vndbProgressPercent,
	vndbStageLabel,
	vndbTypeLabel,
} from "./sync-helpers";

describe("VNDB 同步映射与百分比", () => {
	it("阶段文案覆盖 API 的全部 stage 取值", () => {
		expect(Object.keys(VNDB_STAGE_LABELS).sort()).toEqual([
			"cache",
			"producers",
			"releases",
			"tags",
			"vn",
		]);
	});

	it("任务类型文案覆盖全部 vndb-* 任务", () => {
		expect(Object.keys(VNDB_TYPE_LABELS).sort()).toEqual([
			"delta",
			"full",
			"producers",
		]);
	});

	it("未知取值原样回显，空值返回 null", () => {
		expect(vndbStageLabel("tags")).toBe("同步标签");
		expect(vndbStageLabel("future")).toBe("future");
		expect(vndbStageLabel(null)).toBeNull();
		expect(vndbTypeLabel("producers")).toBe("开发者同步");
		expect(vndbTypeLabel(undefined)).toBeNull();
	});

	it("vndbProgressPercent 优先使用阶段进度，已完成恒为 100", () => {
		expect(vndbProgressPercent(null)).toBe(0);
		expect(
			vndbProgressPercent({
				status: "completed",
				stageTotal: 0,
				stageProcessed: 0,
				totalItems: 0,
				processedItems: 0,
			}),
		).toBe(100);
		expect(
			vndbProgressPercent({
				status: "running",
				stageTotal: 20,
				stageProcessed: 5,
				totalItems: 100,
				processedItems: 100,
			}),
		).toBe(25);
		expect(
			vndbProgressPercent({
				status: "running",
				stageTotal: 0,
				stageProcessed: 0,
				totalItems: 40,
				processedItems: 10,
			}),
		).toBe(25);
	});
});

describe("Cloudreve 新增条目 ID 解析", () => {
	it("自动区分并去重 VNDB 与 Kungal ID", () => {
		const targets = parseAddedRowTargets([
			{ displayId: "v123", paths: ["/gal/[vndb-v123] foo"] },
			{ displayId: "v123", paths: ["/gal/[vndb-v123] dup"] },
			{ displayId: "kg280232", paths: ["/gal/[kungal-280232] bar"] },
			{ displayId: "kg999", paths: ["/gal/no-tag"] },
			{ displayId: "unknown", paths: ["/gal/other"] },
		]);
		expect(targets.vndbIds).toEqual(["v123"]);
		expect(targets.kungalIds).toEqual(["280232", "999"]);

		const batches = buildManualSyncBatches(targets);
		expect(batches).toEqual([
			{ category: "vndb", ids: "v123" },
			{ category: "kungal", ids: "280232, 999" },
		]);
	});
});
