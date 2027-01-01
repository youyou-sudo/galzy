import { Button } from "@web/components/ui/button";
import { Link } from "@web/lib/nav";
import { dwAcConst } from "@web/server/game";
import {
	CheckIcon,
	CopyIcon,
	DownloadIcon,
	ExternalLinkIcon,
	FileArchiveIcon,
	FileIcon,
	Loader2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { ChatDownloadFileItem, ChatDownloadWidget } from "./chat-types";

const ARCHIVE_EXT_RE = /\.(7z|zip|rar|tar|gz|xz|iso|001|002|003|part\d+)$/i;

function isArchiveFile(name: string): boolean {
	return ARCHIVE_EXT_RE.test(name);
}

async function copyTextToClipboard(text: string): Promise<void> {
	if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return;
		} catch {
			// 异步请求后部分浏览器会拒绝 Clipboard API，降级到 textarea 复制
		}
	}
	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.setAttribute("readonly", "");
	textarea.style.position = "fixed";
	textarea.style.opacity = "0";
	textarea.style.pointerEvents = "none";
	document.body.appendChild(textarea);
	textarea.select();
	const ok = document.execCommand("copy");
	document.body.removeChild(textarea);
	if (!ok) {
		throw new Error("clipboard copy failed");
	}
}

/**
 * AI 对话内嵌的可视化文件下载卡片：
 * 按游戏分组列出网盘可下载文件，提供一键直链下载与复制下载链接按钮（复用站点 `dwAcConst` 接口）。
 */
export function ChatDownloadCard({ widget }: { widget: ChatDownloadWidget }) {
	const [downloadingKey, setDownloadingKey] = useState<Record<string, boolean>>(
		{},
	);
	const [copyingKey, setCopyingKey] = useState<Record<string, boolean>>({});
	const [copiedKey, setCopiedKey] = useState<Record<string, boolean>>({});

	if (!widget.games || widget.games.length === 0) return null;

	const totalFiles = widget.games.reduce(
		(sum, game) => sum + game.files.length,
		0,
	);
	if (totalFiles === 0) return null;

	const handleDownload = async (gameId: string, file: ChatDownloadFileItem) => {
		const key = `${gameId}:${file.hash}`;
		setDownloadingKey((prev) => ({ ...prev, [key]: true }));
		try {
			const res = await dwAcConst({
				data: { path: file.path, game_id: gameId },
			});
			if (res?.raw_url) {
				window.open(res.raw_url, "_blank", "noopener,noreferrer");
				toast.success("已开始下载喵～");
			} else {
				toast.error("未获取到下载链接喵～");
			}
		} catch {
			toast.error("下载请求失败喵～");
		} finally {
			setDownloadingKey((prev) => ({ ...prev, [key]: false }));
		}
	};

	const handleCopy = async (gameId: string, file: ChatDownloadFileItem) => {
		const key = `${gameId}:${file.hash}`;
		setCopyingKey((prev) => ({ ...prev, [key]: true }));
		try {
			const res = await dwAcConst({
				data: { path: file.path, game_id: gameId },
			});
			if (!res?.raw_url) {
				toast.error("未获取到下载链接喵～");
				return;
			}
			await copyTextToClipboard(res.raw_url);
			setCopiedKey((prev) => ({ ...prev, [key]: true }));
			toast.success("下载链接已复制喵～");
			setTimeout(() => {
				setCopiedKey((prev) => ({ ...prev, [key]: false }));
			}, 2000);
		} catch {
			toast.error("复制链接失败喵～");
		} finally {
			setCopyingKey((prev) => ({ ...prev, [key]: false }));
		}
	};

	const scrollable = totalFiles > 6;

	return (
		<div
			data-chat-downloads
			className="overflow-hidden relative my-2 w-full rounded-xl border border-border/60 bg-card/40 not-prose"
		>
			<div className="flex gap-2 justify-between items-center px-4 py-3 border-b border-border/50">
				<div className="flex gap-2 items-center min-w-0">
					<DownloadIcon className="size-4 shrink-0 text-primary" />
					<span className="text-sm font-semibold truncate text-foreground">
						{widget.title || "资源下载"}
					</span>
				</div>
				<span className="font-mono text-xs shrink-0 tabular-nums text-muted-foreground">
					共 {totalFiles} 个文件
				</span>
			</div>

			<div className="overflow-y-auto relative max-h-[340px] divide-y divide-border/50">
				{widget.games.map((game) => (
					<div key={game.gameId} className="flex flex-col">
						<div className="flex gap-2 justify-between items-center px-4 py-2 bg-muted/25">
							<Link
								to={game.url}
								className="inline-flex gap-1.5 items-center min-w-0 text-xs font-medium no-underline transition-colors text-foreground hover:text-primary"
							>
								<span className="truncate">{game.title}</span>
								<ExternalLinkIcon className="size-3 shrink-0 opacity-60" />
							</Link>
							<span className="font-mono text-[11px] shrink-0 text-muted-foreground">
								{game.files.length} 个文件
							</span>
						</div>

						<div className="divide-y divide-border/35">
							{game.files.map((file) => {
								const key = `${game.gameId}:${file.hash}`;
								const isDownloading = Boolean(downloadingKey[key]);
								const isCopying = Boolean(copyingKey[key]);
								const isCopied = Boolean(copiedKey[key]);
								const Icon = isArchiveFile(file.name)
									? FileArchiveIcon
									: FileIcon;

								return (
									<div
										key={key}
										className="flex gap-3 justify-between items-center px-4 py-2.5 text-sm transition-colors hover:bg-muted/30"
									>
										<div className="flex gap-2.5 items-center min-w-0">
											<Icon className="size-4 shrink-0 text-muted-foreground" />
											<div className="flex flex-col min-w-0">
												<span
													className="font-medium truncate text-foreground"
													title={file.relativePath ?? file.name}
												>
													{file.name}
												</span>
												<div className="flex gap-2 items-center text-[11px] text-muted-foreground">
													<span className="font-mono tabular-nums shrink-0">
														{file.sizeText}
													</span>
													{file.relativePath &&
													file.relativePath !== file.name ? (
														<span className="truncate opacity-80">
															{file.relativePath}
														</span>
													) : null}
												</div>
											</div>
										</div>

										<div className="flex gap-1.5 items-center shrink-0">
											<Button
												type="button"
												size="sm"
												variant="outline"
												className="px-2 h-7 text-xs"
												disabled={isCopying}
												onClick={() => handleCopy(game.gameId, file)}
												title="复制下载链接"
											>
												{isCopying ? (
													<Loader2Icon className="size-3.5 animate-spin" />
												) : isCopied ? (
													<CheckIcon className="size-3.5 text-emerald-500" />
												) : (
													<CopyIcon className="size-3.5" />
												)}
												<span className="hidden sm:inline">
													{isCopied ? "已复制" : "复制"}
												</span>
											</Button>
											<Button
												type="button"
												size="sm"
												className="gap-1 px-2.5 h-7 text-xs"
												disabled={isDownloading}
												onClick={() => handleDownload(game.gameId, file)}
											>
												{isDownloading ? (
													<Loader2Icon className="size-3.5 animate-spin" />
												) : (
													<DownloadIcon className="size-3.5" />
												)}
												下载
											</Button>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				))}
			</div>

			{scrollable ? (
				<div
					aria-hidden="true"
					className="inset-x-0 bottom-0 h-6 bg-gradient-to-t to-transparent pointer-events-none absolute from-background/80"
				/>
			) : null}
		</div>
	);
}
