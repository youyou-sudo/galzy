import { preferredTitleFrom } from "@web/lib/game-title";
import type { ChatSourceItem, ChatTagRankingWidget } from "./chat-types";

type EntityEntry = {
	label: string;
	url: string;
	asciiOnly: boolean;
};

const ASCII_WORD_RE = /^[A-Za-z0-9_]+$/;
const ASCII_CHAR_RE = /[A-Za-z0-9_]/;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isSafeInternalUrl(url: string): boolean {
	const trimmed = url.trim();
	return trimmed.startsWith("/") && !trimmed.startsWith("//");
}

function collectEntities(
	sources: ChatSourceItem[],
	tagRanking?: ChatTagRankingWidget | null,
): EntityEntry[] {
	const map = new Map<string, EntityEntry>();
	const add = (rawLabel: string | null | undefined, url: string) => {
		const label = (rawLabel ?? "").trim();
		if (label.length < 2 || !isSafeInternalUrl(url)) return;
		const key = label.toLowerCase();
		if (map.has(key)) return;
		map.set(key, {
			label,
			url: url.trim(),
			asciiOnly: ASCII_WORD_RE.test(label),
		});
	};

	for (const src of sources) {
		const url = src.url || `/${src.id}`;
		const preferred = preferredTitleFrom(src.titles_obj, src.olang);
		add(preferred, url);
		if (Array.isArray(src.titles_obj)) {
			for (const t of src.titles_obj) {
				add(t?.title, url);
			}
		}
	}

	if (tagRanking?.items) {
		for (const item of tagRanking.items) {
			if (!item.id) continue;
			add(item.name, `/tags/${item.id}`);
		}
	}

	// 按长度降序匹配，避免短标题截断长标题（如 "CLANNAD" 与 "CLANNAD Full Voice"）
	return [...map.values()].sort((a, b) => b.label.length - a.label.length);
}

/**
 * 保护不需要被自动加链的 Markdown 片段：
 * 围栏代码块、行内代码、已有 Markdown 链接 `[...](...)`、原始 URL。
 */
const PROTECTED_SEGMENT_RE =
	/(```[\s\S]*?```|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|https?:\/\/\S+)/g;

function linkifyPlainSegment(
	segment: string,
	pattern: RegExp,
	byLower: Map<string, EntityEntry>,
): string {
	if (!segment) return segment;
	return segment.replace(pattern, (match, offset: number, full: string) => {
		const entry = byLower.get(match.toLowerCase());
		if (!entry) return match;
		// 纯 ASCII 词条（如 "AIR"、"Kanon"）要求前后不是英文单词字符，避免误伤 "PAIR" 等词
		if (entry.asciiOnly) {
			const prev = offset > 0 ? full[offset - 1] : "";
			const next =
				offset + match.length < full.length ? full[offset + match.length] : "";
			if (
				(prev && ASCII_CHAR_RE.test(prev)) ||
				(next && ASCII_CHAR_RE.test(next))
			) {
				return match;
			}
		}
		const safeLabel = match.replace(/([[\]])/g, "\\$1");
		return `[${safeLabel}](${entry.url})`;
	});
}

/**
 * 为 AI 回复中未自带 Markdown 链接的已知站内实体（作品标题 / 排行标签）自动补全站内链接：
 * - 兼容历史已保存消息以及模型偶发漏加链接的场景；
 * - 严格跳过代码块、行内代码、已有链接与 URL，不破坏原有 Markdown 结构。
 */
export function linkifyChatEntities(
	markdown: string,
	options: {
		sources?: ChatSourceItem[];
		tagRanking?: ChatTagRankingWidget | null;
	},
): string {
	if (!markdown) return markdown;
	const entities = collectEntities(options.sources ?? [], options.tagRanking);
	if (entities.length === 0) return markdown;

	const byLower = new Map(entities.map((e) => [e.label.toLowerCase(), e]));
	const pattern = new RegExp(
		entities.map((e) => escapeRegExp(e.label)).join("|"),
		"gi",
	);

	const parts = markdown.split(PROTECTED_SEGMENT_RE);
	for (let i = 0; i < parts.length; i += 2) {
		parts[i] = linkifyPlainSegment(parts[i], pattern, byLower);
	}
	return parts.join("");
}
