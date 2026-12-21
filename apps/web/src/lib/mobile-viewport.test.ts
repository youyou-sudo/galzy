// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	computeVisualViewportMetrics,
	isEditableElement,
} from "./mobile-viewport";

describe("mobile-viewport", () => {
	it("resizes-visual：visualViewport 缩小或 offsetTop 偏移时判定软键盘弹出并计算 visualBottom", () => {
		const res = computeVisualViewportMetrics({
			innerHeight: 844,
			clientHeight: 844,
			baselineHeight: 844,
			visualHeight: 500,
			visualOffsetTop: 42,
			editableFocused: true,
		});
		expect(res).toEqual({
			offsetTop: 42,
			height: 500,
			visualBottom: 542,
			keyboardOpen: true,
		});
	});

	it("resizes-content：innerHeight 与 visualHeight 同步缩小时结合 baselineHeight 判定软键盘弹出", () => {
		const res = computeVisualViewportMetrics({
			innerHeight: 500,
			clientHeight: 500,
			baselineHeight: 844,
			visualHeight: 500,
			visualOffsetTop: 0,
			editableFocused: true,
		});
		expect(res).toEqual({
			offsetTop: 0,
			height: 500,
			visualBottom: 500,
			keyboardOpen: true,
		});
	});

	it("软键盘未弹出时 keyboardOpen 为 false", () => {
		const res = computeVisualViewportMetrics({
			innerHeight: 844,
			clientHeight: 844,
			baselineHeight: 844,
			visualHeight: 844,
			visualOffsetTop: 0,
			editableFocused: false,
		});
		expect(res).toEqual({
			offsetTop: 0,
			height: 844,
			visualBottom: 844,
			keyboardOpen: false,
		});
	});

	it("isEditableElement 正确识别可编辑控件并排除按钮/复选框", () => {
		const textarea = document.createElement("textarea");
		const textInput = document.createElement("input");
		textInput.type = "text";
		const checkbox = document.createElement("input");
		checkbox.type = "checkbox";
		const button = document.createElement("button");

		expect(isEditableElement(textarea)).toBe(true);
		expect(isEditableElement(textInput)).toBe(true);
		expect(isEditableElement(checkbox)).toBe(false);
		expect(isEditableElement(button)).toBe(false);
		expect(isEditableElement(null)).toBe(false);
	});
});
