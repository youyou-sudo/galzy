// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharacterCard } from "./character-card";
import type { CharacterView } from "./character-types";

/**
 * thumbhash 解码是 Worker/异步的，这里直接给一个 dataURL，
 * 只测「真图就绪后占位底有没有收掉」这一条契约。
 */
vi.mock("@web/lib/image", () => ({
	useThumbHashDataUrl: () => "data:image/png;base64,thumbhash",
}));

const character = {
	id: "c1",
	name: "ムラサメ",
	imageUrl: "https://example.com/murasame.png",
	imageWidth: 400,
	imageHeight: 533,
} as unknown as CharacterView;

afterEach(() => {
	cleanup();
});

describe("CharacterCard 占位底", () => {
	it("真图加载完成后把 thumbhash 占位底透明掉（透明 PNG 不会透出占位）", () => {
		const view = render(<CharacterCard character={character} onSelect={vi.fn()} />);

		const placeholder = view.container.querySelector<HTMLImageElement>(
			'img[src="data:image/png;base64,thumbhash"]',
		);
		expect(placeholder).not.toBeNull();
		// 真图还没就绪：占位底可见
		expect(placeholder?.style.opacity).toBe("1");

		const realImage = view.container.querySelector<HTMLImageElement>(
			`img[alt="${character.name}"]`,
		);
		expect(realImage).not.toBeNull();
		// 真图在上：DOM 顺序里占位底在前，真图不需要 z-index
		const position = (placeholder as HTMLImageElement).compareDocumentPosition(
			realImage as Element,
		);
		expect(position & 4).toBeTruthy(); // DOCUMENT_POSITION_FOLLOWING

		fireEvent.load(realImage as HTMLImageElement);
		expect(placeholder?.style.opacity).toBe("0");
	});

	it("换角色（同一卡片复用）时占位底回到可见", () => {
		const view = render(<CharacterCard character={character} onSelect={vi.fn()} />);
		const realImage = view.container.querySelector<HTMLImageElement>(
			`img[alt="${character.name}"]`,
	);
		fireEvent.load(realImage as HTMLImageElement);

		const next = {
			...character,
			id: "c2",
			name: "レナ",
			imageUrl: "https://example.com/rena.png",
		} as unknown as CharacterView;
		view.rerender(<CharacterCard character={next} onSelect={vi.fn()} />);

		const placeholder = view.container.querySelector<HTMLImageElement>(
			'img[src="data:image/png;base64,thumbhash"]',
		);
		expect(placeholder?.style.opacity).toBe("1");
	});
});
