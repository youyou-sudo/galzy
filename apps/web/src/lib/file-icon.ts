import {
	FileArchive,
	FileAudio,
	FileCode,
	File as FileGeneric,
	FileImage,
	FileSpreadsheet,
	FileText,
	FileVideo,
	type LucideIcon,
} from "lucide-react";

/**
 * 文件类型图标映射：文件树（下载 tab）与下载弹窗共用同一套语义。
 *
 * 下载弹窗原本固定用压缩包图标（FileArchive）表示文件，文件树则所有文件都顶着
 * 同一个通用 File 图标；两处显示的其实是同一批文件，图标对不上会让「点开的是
 * 哪个文件」更难对应。这里把「按扩展名挑图标」抽成纯函数，文件树和弹窗都从这里取：
 * - 压缩包 → FileArchive；分卷名（最后一段是纯数字序号，如 `*.7z.001`）一律按
 *   压缩包处理，不看上一段扩展名（`*.png.001` 也是压缩包，不是图片）；
 * - 视频 / 音频 / 图片 / 文本 / 表格 / 代码各用对应图标；
 * - 认不出的扩展名回退到通用 File 图标（不用问号，避免像出错）。
 */

/**
 * 图片扩展名：文件图标映射与「能否用灯箱预览」判定共用这一份集合。
 *
 * 但两者「取扩展名」的规则故意不同：图标把分卷名一律当压缩包，灯箱判定只看
 * 严格最后一段，所以 `xxx.png.001` 既不给图片图标、也不开灯箱。普通文件名上
 * 两者仍然一致（`shot.PNG`、`x.jpg.png` 都算图片）。
 */
const IMAGE_EXTS = [
	"jpg",
	"jpeg",
	"png",
	"gif",
	"webp",
	"bmp",
	"avif",
] as const;

/**
 * 压缩包分组用的图标：压缩包扩展名与「分卷名」共用一个图标，
 * 分卷名不再按上一段猜类型（`xxx.png.001` 是压缩包，不是图片）。
 */
const ARCHIVE_ICON: LucideIcon = FileArchive;

/** 扩展名分组表；同组多个扩展名共用一个图标 */
const FILE_TYPE_ICONS: ReadonlyArray<{
	icon: LucideIcon;
	exts: readonly string[];
}> = [
	{
		icon: ARCHIVE_ICON,
		exts: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso"],
	},
	{
		icon: FileVideo,
		exts: ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "rmvb"],
	},
	{
		icon: FileAudio,
		exts: ["mp3", "flac", "wav", "aac", "ogg", "m4a", "opus"],
	},
	{ icon: FileImage, exts: IMAGE_EXTS },
	{ icon: FileText, exts: ["txt", "md", "pdf", "doc", "docx", "rtf", "srt"] },
	{ icon: FileSpreadsheet, exts: ["xls", "xlsx", "csv"] },
	{
		icon: FileCode,
		exts: [
			"json",
			"js",
			"ts",
			"tsx",
			"jsx",
			"html",
			"css",
			"xml",
			"yml",
			"yaml",
			"toml",
			"ini",
			"bat",
			"sh",
			"ps1",
		],
	},
];

const ICON_BY_EXT: Readonly<Record<string, LucideIcon>> = Object.fromEntries(
	FILE_TYPE_ICONS.flatMap(({ icon, exts }) => exts.map((ext) => [ext, icon])),
);

const IMAGE_EXT_SET: ReadonlySet<string> = new Set(IMAGE_EXTS);

/** 是否是分卷序号：纯数字段（`001`）。 */
function isOrdinal(segment: string): boolean {
	return /^\d+$/.test(segment);
}

/**
 * 是否是分卷名：最后一段是纯数字序号，且至少三段（`xxx.png.001`）。
 *
 * `a.001` 只有两段，按普通文件名处理（它的扩展名就是 `001`）；
 * 与 `extensionOf` 的分卷条件保持一致。
 */
function isVolumeName(name: string): boolean {
	const parts = name.toLowerCase().split(".");
	const last = parts[parts.length - 1] ?? "";
	return parts.length >= 3 && isOrdinal(last);
}

/**
 * 严格最后一段扩展名（不套分卷回退）：有扩展名就返回最后一段；
 * 没有扩展名（单段文件名）返回 `undefined`，交给 `format` 兜底。
 */
function lastSegmentOf(name: string): string | undefined {
	const parts = name.toLowerCase().split(".");
	if (parts.length < 2) return undefined;
	return parts[parts.length - 1] ?? "";
}

/**
 * 取扩展名；分卷文件（最后一段是纯数字序号）取上一段。
 *
 * `A.7z.001` → `7z`；单段文件名没有扩展名，返回空串走 `format` 兜底分支。
 * 注意 `getFileIcon` 对分卷名会先短路成压缩包图标，不依赖这里猜出的类型。
 */
function extensionOf(name: string): string {
	const parts = name.toLowerCase().split(".");
	if (parts.length < 2) return "";

	const last = parts[parts.length - 1] ?? "";
	if (/^\d+$/.test(last) && parts.length >= 3) {
		return parts[parts.length - 2] ?? "";
	}
	return last;
}

/** 图标判定用的扩展名：文件名优先，`format` 兜底（取法见 extensionOf）。 */
function typeExtOf(name: string | undefined, format?: string): string {
	return extensionOf(name ?? "") || (format ?? "").toLowerCase();
}

/**
 * 按文件名挑文件图标。
 *
 * 分卷名（最后一段是纯数字序号，`A.7z.001` / `xxx.png.001`）一律按压缩包处理，
 * 直接返回压缩包图标——不看上一段扩展名，避免 `xxx.png.001` 顶着图片图标。
 * 其余情况优先从文件名解析扩展名；文件名没有扩展名时，再用服务端返回的
 * `format` 兜底（`TreeNode.format` 是 `split(".").pop()`，对分卷只会给出 `001`）。
 */
export function getFileIcon(
	name: string | undefined,
	format?: string,
): LucideIcon {
	if (isVolumeName(name ?? "")) return ARCHIVE_ICON;
	return ICON_BY_EXT[typeExtOf(name, format)] ?? FileGeneric;
}

/**
 * 是否是能直接用灯箱预览的图片文件。
 *
 * 只看严格最后一段扩展名，不套分卷回退：`shot.PNG`、`x.jpg.png` 算图片；
 * 分卷名（`xxx.png.001` / `A.7z.001`）最后一段是序号，一律不算图片——图标那边
 * 同样按压缩包处理，两边对分卷名的结论一致。
 *
 * 只有文件名完全没有扩展名时才用 `format` 兜底；`format` 是分卷序号（`001`）
 * 同样不算图片。
 */
export function isImageFile(
	name: string | undefined,
	format?: string,
): boolean {
	const ext = lastSegmentOf(name ?? "");
	if (ext !== undefined) return !isOrdinal(ext) && IMAGE_EXT_SET.has(ext);

	const fallback = (format ?? "").toLowerCase();
	return !isOrdinal(fallback) && IMAGE_EXT_SET.has(fallback);
}
