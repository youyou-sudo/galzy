import type { GameModel } from "@api/modules/games/model";
import { groupSplitArchives } from "./split-archives";

/**
 * 网盘目录名开头的锚点标记：`[vndb-v55370]` / `[kungal-X]` / `[other-xxx]`。
 * 同一个目录可能连续挂多个锚点（如 `[vndb-v21552][vndb-v22594] 突然恋人`），一并去掉。
 */
const ANCHOR_PREFIX_RE = /^(?:\s*\[(?:vndb|kungal|other)-[^\]]*\]\s*)+/i;

/**
 * 目录名去掉锚点前缀，只留文本名：`[vndb-v55370] 神様ちゅ～ず！` → `神様ちゅ～ず！`。
 * 纯展示用：节点 id（完整网盘路径）保持不变，下载/复制链接不受影响。
 */
export function displayFolderName(name: string): string {
	const stripped = name.replace(ANCHOR_PREFIX_RE, "").trim();
	// 名字本身就只有锚点（没有文本名）时保留原样，避免出现空标题
	return stripped || name;
}

/** 省略号统一用一个码点（U+2026），截断结果里只出现一次，位于中间 */
const ELLIPSIS = "…";

/** 省略号自身占 2 个半角宽度单位，做预算时要一起算进去 */
const ELLIPSIS_WIDTH = 2;

/**
 * 尾段（最后一个 `.` 之后）不超过这么多「半角宽度单位」才算扩展名，
 * 再长基本是标题的一部分。
 */
const MAX_EXTENSION_WIDTH = 8;

/** 数字分卷后缀里的序号：`xxx.7z.001` 的 `001` */
const VOLUME_SUFFIX_RE = /^\d{1,4}$/;

/**
 * 全角 / 宽字符的码点区间（East Asian Wide / Fullwidth）：CJK 汉字、假名、
 * 谚文、全角标点与全角 ASCII 形式、emoji，以及 CJK 扩展区 B 之后的生僻字。
 * 这些字符在比例字体里都占两个半角位，列宽按像素排，必须按 2 算。
 */
function isFullWidth(codePoint: number): boolean {
	return (
		(codePoint >= 0x1100 && codePoint <= 0x115f) || // 谚文字母
		(codePoint >= 0x2e80 && codePoint <= 0x303e) || // CJK 部首 / 标点
		(codePoint >= 0x3041 && codePoint <= 0x33ff) || // 假名、注音、CJK 兼容
		(codePoint >= 0x3400 && codePoint <= 0x4dbf) || // CJK 扩展 A
		(codePoint >= 0x4e00 && codePoint <= 0x9fff) || // CJK 基本区
		(codePoint >= 0xa000 && codePoint <= 0xa4cf) || // 彝文
		(codePoint >= 0xac00 && codePoint <= 0xd7a3) || // 谚文音节
		(codePoint >= 0xf900 && codePoint <= 0xfaff) || // CJK 兼容汉字
		(codePoint >= 0xfe10 && codePoint <= 0xfe6f) || // 竖排 / 全角标点
		(codePoint >= 0xff00 && codePoint <= 0xff60) || // 全角 ASCII
		(codePoint >= 0xffe0 && codePoint <= 0xffe6) || // 全角符号（￥ ￦ 等）
		(codePoint >= 0x1f300 && codePoint <= 0x1f64f) || // emoji（表情）
		(codePoint >= 0x1f900 && codePoint <= 0x1faff) || // emoji（补充）
		(codePoint >= 0x20000 && codePoint <= 0x3fffd) // CJK 扩展 B 及以后
	);
}

/**
 * 按「半角宽度」计数：ASCII / 半角符号算 1，CJK 与其它全角字符算 2。
 * 只按码点数计数会让 48 个汉字（≈ 96 个半角位、约 670px）在窄列里仍然溢出。
 */
const countWidth = (text: string) => {
	let width = 0;
	for (const char of text) {
		width += isFullWidth(char.codePointAt(0) ?? 0) ? 2 : 1;
	}
	return width;
};

/** 从头部按宽度取字符；一个都放不下时也至少取 1 个，保证头段非空 */
function headByWidth(chars: string[], budget: number): string {
	let width = 0;
	let end = 0;
	while (end < chars.length) {
		const next = width + countWidth(chars[end]);
		if (next > budget && end > 0) break;
		width = next;
		end += 1;
	}
	return chars.slice(0, end).join("");
}

/** 从尾部按宽度取字符；一个都放不下时也至少取 1 个，保证尾段非空 */
function tailByWidth(chars: string[], budget: number): string {
	let width = 0;
	let start = chars.length;
	while (start > 0) {
		const next = width + countWidth(chars[start - 1]);
		if (next > budget && start < chars.length) break;
		width = next;
		start -= 1;
	}
	return chars.slice(start).join("");
}

/**
 * 超长名字要保留的尾部：扩展名优先；数字分卷后缀（`.7z.001` / `.png.001`）
 * 连同前面那段扩展名一起保留，否则截断后只剩 `…001`，看不出是什么文件。
 * 认不出扩展名时返回空串，由调用方按比例兜底。
 */
function nameTail(name: string): string {
	const lastDot = name.lastIndexOf(".");
	if (lastDot <= 0) return "";

	const last = name.slice(lastDot + 1);
	const prevDot = name.lastIndexOf(".", lastDot - 1);

	// 分卷：尾段是纯数字序号，把前一段（压缩包 / 图片扩展名）一起算进尾部
	if (VOLUME_SUFFIX_RE.test(last) && prevDot > 0) {
		const volumeTail = name.slice(prevDot);
		return countWidth(volumeTail) <= MAX_EXTENSION_WIDTH * 2
			? volumeTail
			: `.${last}`;
	}

	const extension = `.${last}`;
	return countWidth(extension) <= MAX_EXTENSION_WIDTH ? extension : "";
}

/**
 * 文件名中间截断（纯展示变换，不改 item.id / 下载链接）。
 *
 * - `maxChars` 是「半角宽度预算」：ASCII / 半角符号算 1，CJK 与全角字符算 2，
 *   默认 48 ≈ 48 个 ASCII 字符或 24 个全角字符；
 * - 宽度不超过预算时原样返回，短名零改动；
 * - 超长时保留头尾、中间放一个 `…`（自身占 2 个宽度单位）：尾部优先保住
 *   扩展名与数字分卷后缀，头部预算约为剩余可分配宽度的 60%；
 * - 头部与尾部都保证非空；预算连「头 1 字 + 省略号 + 尾 1 字」都放不下时
 *   按该最小值处理，单个全角字可能让结果超出预算 1 个单位（已无更小的可用结果）。
 */
export function middleTruncateName(name: string, maxChars = 48): string {
	const limit = Math.max(
		ELLIPSIS_WIDTH + 2,
		Math.floor(Number.isFinite(maxChars) ? maxChars : 48),
	);
	if (countWidth(name) <= limit) return name;

	const chars = Array.from(name);

	// 尾段预算：扩展名优先；认不出扩展名时按比例取一小段尾巴。
	// 同时给头部留 1 个宽度单位，避免头部被挤成空串。
	const extensionWidth = countWidth(nameTail(name));
	const tailBudget = Math.max(
		1,
		Math.min(
			extensionWidth || Math.ceil(limit * 0.25),
			limit - ELLIPSIS_WIDTH - 1,
		),
	);
	const headBudget = Math.max(
		1,
		Math.floor((limit - ELLIPSIS_WIDTH - tailBudget) * 0.6),
	);

	return [
		headByWidth(chars, headBudget),
		ELLIPSIS,
		tailByWidth(chars, tailBudget),
	].join("");
}

/**
 * 下载页文件树的视图变换。
 *
 * 服务端按 `galrc_alistb.path` 的每条网盘目录各包一层「根文件夹」节点
 * （同一作品可能落在多个目录，见 apps/api/src/modules/cron/lib.ts 的
 * resolveAnchors 与 games/service.ts 的 OpenListFiles）。这些根节点只用来
 * 承载各自目录的子列表，并不是网盘里的真实层级：
 *
 * - 只有一条目录：去掉包装，直接展示目录内容（原行为，页面更简洁）；
 * - 有多条目录：保留每个根节点并默认展开 —— 只取第一条根节点时会漏掉
 *   其余目录里的全部文件。
 */
export function buildFileTreeView(items: GameModel.TreeNode[] | undefined): {
	items: GameModel.TreeNode[];
	defaultOpen: string[];
} {
	const roots = items ?? [];

	if (roots.length === 1 && roots[0].type === "folder") {
		return {
			items: groupSplitArchives(roots[0].children) ?? [],
			defaultOpen: [],
		};
	}

	return {
		items: groupSplitArchives(roots) ?? [],
		// 只有带子节点的根文件夹需要展开（空目录展开也没有内容）
		defaultOpen: roots
			.filter((item) => item.type === "folder" && item.children?.length)
			.map((item) => item.id),
	};
}
