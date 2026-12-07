import {
	FileArchive,
	File as FileGeneric,
	FileImage,
	FileText,
	FileVideo,
} from "lucide-react";
import { describe, expect, it } from "vitest";
import { getFileIcon, isImageFile } from "./file-icon";

describe("getFileIcon", () => {
	it("压缩包复用下载弹窗的 FileArchive 图标", () => {
		expect(getFileIcon("游戏本体.zip")).toBe(FileArchive);
		expect(getFileIcon("游戏本体.7z")).toBe(FileArchive);
	});

	it("分卷名一律按压缩包处理，不看上一段扩展名", () => {
		// 7-Zip 数字后缀分卷：最后一段是序号，直接当压缩包
		expect(getFileIcon("游戏本体.7z.001")).toBe(FileArchive);
		// 关键回归：上一段是图片 / 视频扩展名，也不能给图片 / 视频图标
		expect(getFileIcon("xxx.png.001")).toBe(FileArchive);
		expect(getFileIcon("movie.mkv.001")).toBe(FileArchive);
		// WinRAR 新式分卷
		expect(getFileIcon("游戏本体.part1.rar")).toBe(FileArchive);
		// 整合后的分卷文件夹名
		expect(getFileIcon("(分卷) 游戏本体.7z")).toBe(FileArchive);
		// 只有两段（`a.001`）不算分卷名，扩展名就是 001，仍回退通用图标
		expect(getFileIcon("a.001")).toBe(FileGeneric);
	});

	it("按扩展名区分视频 / 文本 / 图片", () => {
		expect(getFileIcon("op.mp4")).toBe(FileVideo);
		expect(getFileIcon("说明.txt")).toBe(FileText);
		expect(getFileIcon("封面.PNG")).toBe(FileImage);
	});

	it("没有扩展名时用服务端 format 兜底", () => {
		expect(getFileIcon("noext", "zip")).toBe(FileArchive);
	});

	it("认不出的类型回退到通用文件图标", () => {
		expect(getFileIcon("data.bin")).toBe(FileGeneric);
		expect(getFileIcon("noext")).toBe(FileGeneric);
		expect(getFileIcon(undefined)).toBe(FileGeneric);
	});
});

describe("isImageFile", () => {
	it("普通图片名只看最后一段扩展名", () => {
		expect(isImageFile("shot.PNG")).toBe(true);
		// 双扩展名取最后一段（png）
		expect(isImageFile("x.jpg.png")).toBe(true);
		expect(isImageFile("x.mp4")).toBe(false);
	});

	it("分卷名一律不是图片（不再回退到上一段）", () => {
		expect(isImageFile("xxx.png.001")).toBe(false);
		expect(isImageFile("A.7z.001")).toBe(false);
	});

	it("文件名优先，format 只在没有扩展名时兜底", () => {
		// 文件名有扩展名就以文件名为准，format 的 001 不参与判定
		expect(isImageFile("x.png", "001")).toBe(true);
		// 完全没有文件名时才是 format 兜底
		expect(isImageFile(undefined, "png")).toBe(true);
		expect(isImageFile("", "png")).toBe(true);
		// format 是分卷序号 → 不是图片
		expect(isImageFile(undefined, "001")).toBe(false);
		expect(isImageFile("", "001")).toBe(false);
	});
});
