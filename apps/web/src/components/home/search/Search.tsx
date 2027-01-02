import { useStore } from "@tanstack/react-store";
import { Badge } from "@web/components/ui/badge";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@web/components/ui/input-group";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@web/components/ui/popover";
import { useNavigate, useSearch } from "@web/lib/nav";
import type { GameOrderKey, GameSortKey } from "@web/server/game";
import { r18Store } from "@web/stores/r18Store";
import {
	Building2Icon,
	CalendarIcon,
	ClockIcon,
	FlameIcon,
	Gamepad2Icon,
	Loader2Icon,
	SearchIcon,
	SparklesIcon,
	TagIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface SearchInputProps {
	placeholder?: string;
	liveSearch?: boolean;
}

// 以地址栏 query 作为初值来源：SSR 首屏用根布局下发的 search（NavPathProvider），
// 客户端随前进/后退同步；取值逻辑见 lib/nav 的 useSearch。
type SearchInputParams = {
	q?: string;
	startDate?: string;
	endDate?: string;
	sortBy?: GameSortKey;
	order?: GameOrderKey;
};

interface SuggestGameItem {
	id: string;
	title: string;
	subtitle?: string;
}

interface SuggestTagItem {
	id: string;
	name: string;
}

interface SuggestProducerItem {
	id: string;
	name: string;
}

interface SuggestResponse {
	q: string;
	hotKeywords: string[];
	games: SuggestGameItem[];
	tags: SuggestTagItem[];
	producers: SuggestProducerItem[];
}

type SelectableItem =
	| { key: string; kind: "direct-search"; keyword: string }
	| { key: string; kind: "recent"; keyword: string }
	| { key: string; kind: "hot"; keyword: string }
	| { key: string; kind: "game"; id: string; title: string; subtitle?: string }
	| { key: string; kind: "tag"; id: string; name: string }
	| { key: string; kind: "producer"; id: string; name: string }
	| { key: string; kind: "ai-search"; keyword: string };

const RECENT_STORAGE_KEY = "galzy_recent_searches";
const MAX_RECENT_SEARCHES = 6;
const EMPTY_SUGGEST: SuggestResponse = {
	q: "",
	hotKeywords: [],
	games: [],
	tags: [],
	producers: [],
};

function readRecentSearches(): string[] {
	if (typeof window === "undefined") return [];
	try {
		const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter(
				(item): item is string => typeof item === "string" && !!item.trim(),
			)
			.slice(0, MAX_RECENT_SEARCHES);
	} catch {
		return [];
	}
}

function writeRecentSearches(items: string[]) {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(
			RECENT_STORAGE_KEY,
			JSON.stringify(items.slice(0, MAX_RECENT_SEARCHES)),
		);
	} catch {
		// ignore storage errors
	}
}

function HighlightText({ text, query }: { text: string; query: string }) {
	const trimmed = query.trim();
	if (!trimmed) return <>{text}</>;
	const lowerText = text.toLowerCase();
	const lowerQuery = trimmed.toLowerCase();
	const idx = lowerText.indexOf(lowerQuery);
	if (idx < 0) return <>{text}</>;
	return (
		<>
			{text.slice(0, idx)}
			<mark className="bg-transparent font-semibold text-primary">
				{text.slice(idx, idx + trimmed.length)}
			</mark>
			{text.slice(idx + trimmed.length)}
		</>
	);
}

export default function SearchInput({
	placeholder = "标题、标签、回车，喵喵喵～🐾",
	liveSearch = false,
}: SearchInputProps) {
	const navigate = useNavigate();
	// 读地址栏 query（首屏由根布局下发 SSR 值）。不要去调 furin 的 useSearch(pattern)：
	// 它会在切页后第一帧拿上一帧的 SearchStore 快照做断言并抛错，把整页打成 500。
	const routeSearch = useSearch() as unknown as SearchInputParams;
	const currentQ = routeSearch.q ?? "";
	const currentStartDate = routeSearch.startDate ?? "";
	const currentEndDate = routeSearch.endDate ?? "";
	const showR18 = useStore(r18Store, (s) => s.showR18);

	const containerRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);
	const suggestTimerRef = useRef<ReturnType<typeof setTimeout>>(null);
	const suggestAbortRef = useRef<AbortController | null>(null);
	const isComposingRef = useRef(false);
	const itemRefs = useRef(new Map<number, HTMLElement>());
	// 打开搜索预测时压入一条轻量历史记录，让移动端返回手势/返回键先关闭面板而非直接退出页面
	const historyGuardPushedRef = useRef(false);

	const [inputValue, setInputValue] = useState(currentQ);
	const [startDate, setStartDate] = useState(currentStartDate);
	const [endDate, setEndDate] = useState(currentEndDate);
	const [dateOpen, setDateOpen] = useState(false);
	const [panelOpen, setPanelOpen] = useState(false);
	const [suggest, setSuggest] = useState<SuggestResponse>(EMPTY_SUGGEST);
	const [suggestLoading, setSuggestLoading] = useState(false);
	const [activeIndex, setActiveIndex] = useState(-1);
	const [recentSearches, setRecentSearches] = useState<string[]>([]);

	const trimmedInput = inputValue.trim();

	// URL（导航 / 前进后退）变化时同步输入框与日期，保持本地状态与 search 一致
	useEffect(() => {
		setInputValue((prev) =>
			prev.trim() === currentQ.trim() ? prev : currentQ,
		);
	}, [currentQ]);
	useEffect(() => setStartDate(currentStartDate), [currentStartDate]);
	useEffect(() => setEndDate(currentEndDate), [currentEndDate]);

	// 客户端挂载后读取最近搜索
	useEffect(() => {
		setRecentSearches(readRecentSearches());
	}, []);

	const pushRecentSearch = useCallback((keyword: string) => {
		const trimmed = keyword.trim();
		if (!trimmed) return;
		setRecentSearches((prev) => {
			const next = [
				trimmed,
				...prev.filter((item) => item.toLowerCase() !== trimmed.toLowerCase()),
			].slice(0, MAX_RECENT_SEARCHES);
			writeRecentSearches(next);
			return next;
		});
	}, []);

	const clearRecentSearches = useCallback(() => {
		setRecentSearches([]);
		writeRecentSearches([]);
	}, []);

	const openPanel = useCallback(() => {
		setPanelOpen(true);
		if (typeof window !== "undefined" && !historyGuardPushedRef.current) {
			const currentState =
				window.history.state && typeof window.history.state === "object"
					? (window.history.state as Record<string, unknown>)
					: {};
			window.history.pushState(
				{ ...currentState, __galzySearchSuggestOpen: true },
				"",
				window.location.href,
			);
			historyGuardPushedRef.current = true;
		}
	}, []);

	const closePanel = useCallback(
		(opts?: { popHistory?: boolean; consumeHistoryGuard?: boolean }) => {
			setPanelOpen(false);
			setActiveIndex(-1);
			const hadGuard = historyGuardPushedRef.current;
			if (!hadGuard) return false;
			historyGuardPushedRef.current = false;
			if (opts?.consumeHistoryGuard) {
				// 由后续 navigate({ replace: true }) 覆盖这条临时历史记录，避免回退时多按一次返回
				return true;
			}
			if (opts?.popHistory !== false && typeof window !== "undefined") {
				window.history.back();
			}
			return true;
		},
		[],
	);

	// 移动端手势返回 / 浏览器返回键：先收起搜索预测面板，不直接离开当前页面
	useEffect(() => {
		if (!panelOpen || typeof window === "undefined") return;
		const handlePopState = () => {
			historyGuardPushedRef.current = false;
			setPanelOpen(false);
			setActiveIndex(-1);
			inputRef.current?.blur();
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, [panelOpen]);

	const handleSearch = useCallback(
		(searchValue: string, opts?: { forceNavigate?: boolean }) => {
			const trimmed = searchValue.trim();
			if (trimmed) {
				pushRecentSearch(trimmed);
			}
			inputRef.current?.blur();

			const isSame =
				!opts?.forceNavigate &&
				trimmed === currentQ.trim() &&
				startDate === currentStartDate &&
				endDate === currentEndDate;

			if (isSame) {
				closePanel();
				return;
			}

			closePanel({ consumeHistoryGuard: true });

			navigate({
				to: "/games",
				search: {
					q: trimmed || undefined,
					startDate: startDate || undefined,
					endDate: endDate || undefined,
					sortBy: routeSearch.sortBy || "released",
					order: routeSearch.order || "desc",
				},
				replace: true,
			});
		},
		[
			navigate,
			startDate,
			endDate,
			currentQ,
			currentStartDate,
			currentEndDate,
			routeSearch.sortBy,
			routeSearch.order,
			pushRecentSearch,
			closePanel,
		],
	);

	const handleAiSearch = useCallback(
		(keyword: string) => {
			const trimmed = keyword.trim();
			if (trimmed) {
				pushRecentSearch(trimmed);
			}
			const hadGuard = closePanel({ consumeHistoryGuard: true });
			inputRef.current?.blur();
			navigate({
				to: "/chat",
				search: trimmed ? { q: trimmed, new: "1" } : { new: "1" },
				replace: hadGuard,
			});
		},
		[navigate, pushRecentSearch, closePanel],
	);

	// 拉取搜索预测（空输入 → 全站热搜 + 热门游戏；有输入 → Meilisearch multiSearch + 匹配热搜）
	const fetchSuggestions = useCallback(
		async (queryText: string) => {
			suggestAbortRef.current?.abort();
			const controller = new AbortController();
			suggestAbortRef.current = controller;
			setSuggestLoading(true);
			try {
				const params = new URLSearchParams();
				if (queryText) params.set("q", queryText);
				params.set("r18", String(showR18));
				params.set("limit", "8");
				const res = await fetch(`/api/search/suggest?${params.toString()}`, {
					signal: controller.signal,
				});
				if (!res.ok) return;
				const data = (await res.json()) as SuggestResponse;
				if (!controller.signal.aborted) {
					setSuggest({
						q: data.q ?? queryText,
						hotKeywords: Array.isArray(data.hotKeywords)
							? data.hotKeywords
							: [],
						games: Array.isArray(data.games) ? data.games : [],
						tags: Array.isArray(data.tags) ? data.tags : [],
						producers: Array.isArray(data.producers) ? data.producers : [],
					});
				}
			} catch (err) {
				if (err instanceof DOMException && err.name === "AbortError") return;
			} finally {
				if (suggestAbortRef.current === controller) {
					setSuggestLoading(false);
				}
			}
		},
		[showR18],
	);

	// 面板打开或输入变化时防抖请求预测
	useEffect(() => {
		if (!panelOpen || isComposingRef.current) return;
		if (suggestTimerRef.current) {
			clearTimeout(suggestTimerRef.current);
		}
		const delay = trimmedInput ? 150 : 0;
		suggestTimerRef.current = setTimeout(() => {
			void fetchSuggestions(trimmedInput);
		}, delay);

		return () => {
			if (suggestTimerRef.current) {
				clearTimeout(suggestTimerRef.current);
			}
		};
	}, [panelOpen, trimmedInput, fetchSuggestions]);

	// 组装完整的键盘可选列表（顶部冻结搜索项 -> 中间可滚动项 -> 底部冻结 AI 搜索项）
	const selectableItems = useMemo<SelectableItem[]>(() => {
		const list: SelectableItem[] = [];
		if (trimmedInput) {
			list.push({
				key: `direct:${trimmedInput}`,
				kind: "direct-search",
				keyword: trimmedInput,
			});
		} else {
			for (const kw of recentSearches) {
				list.push({ key: `recent:${kw}`, kind: "recent", keyword: kw });
			}
		}
		for (const kw of suggest.hotKeywords) {
			list.push({ key: `hot:${kw}`, kind: "hot", keyword: kw });
		}
		for (const game of suggest.games) {
			list.push({
				key: `game:${game.id}`,
				kind: "game",
				id: game.id,
				title: game.title,
				subtitle: game.subtitle,
			});
		}
		if (trimmedInput) {
			for (const tag of suggest.tags) {
				list.push({
					key: `tag:${tag.id}`,
					kind: "tag",
					id: tag.id,
					name: tag.name,
				});
			}
			for (const producer of suggest.producers) {
				list.push({
					key: `producer:${producer.id}`,
					kind: "producer",
					id: producer.id,
					name: producer.name,
				});
			}
		}
		list.push({
			key: `ai:${trimmedInput}`,
			kind: "ai-search",
			keyword: trimmedInput,
		});
		return list;
	}, [trimmedInput, recentSearches, suggest]);

	// 输入变化时重置高亮索引
	useEffect(() => {
		setActiveIndex(-1);
	}, [trimmedInput, suggest]);

	// 键盘上下移动时将中间滚动区域的当前项滚入视野
	useEffect(() => {
		if (activeIndex < 0) return;
		const el = itemRefs.current.get(activeIndex);
		el?.scrollIntoView?.({ block: "nearest" });
	}, [activeIndex]);

	const activateItem = useCallback(
		(item: SelectableItem) => {
			switch (item.kind) {
				case "direct-search":
				case "recent":
				case "hot":
					setInputValue(item.keyword);
					handleSearch(item.keyword, { forceNavigate: true });
					return;
				case "game": {
					pushRecentSearch(item.title);
					const hadGuard = closePanel({ consumeHistoryGuard: true });
					inputRef.current?.blur();
					navigate({
						to: "/:id",
						params: { id: item.id },
						replace: hadGuard,
					});
					return;
				}
				case "tag": {
					const hadGuard = closePanel({ consumeHistoryGuard: true });
					inputRef.current?.blur();
					navigate({
						to: "/tags/:tagId",
						params: { tagId: item.id },
						replace: hadGuard,
					});
					return;
				}
				case "producer": {
					const hadGuard = closePanel({ consumeHistoryGuard: true });
					inputRef.current?.blur();
					navigate({
						to: "/producer/:pid",
						params: { pid: item.id },
						replace: hadGuard,
					});
					return;
				}
				case "ai-search":
					handleAiSearch(item.keyword);
					return;
			}
		},
		[handleSearch, handleAiSearch, navigate, pushRecentSearch, closePanel],
	);

	const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		const value = e.target.value;
		setInputValue(value);
		if (!panelOpen) {
			openPanel();
		}

		if (!liveSearch) return;

		if (debounceRef.current) {
			clearTimeout(debounceRef.current);
		}

		debounceRef.current = setTimeout(() => {
			handleSearch(value);
		}, 300);
	};

	const handleKeyDown = (e: React.KeyboardEvent) => {
		if (isComposingRef.current) return;

		if (e.key === "ArrowDown") {
			e.preventDefault();
			if (!panelOpen) {
				openPanel();
				return;
			}
			if (selectableItems.length > 0) {
				setActiveIndex((prev) =>
					prev < selectableItems.length - 1 ? prev + 1 : 0,
				);
			}
			return;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			if (!panelOpen) {
				openPanel();
				return;
			}
			if (selectableItems.length > 0) {
				setActiveIndex((prev) =>
					prev > 0 ? prev - 1 : selectableItems.length - 1,
				);
			}
			return;
		}
		if (e.key === "Enter") {
			e.preventDefault();
			if (debounceRef.current) {
				clearTimeout(debounceRef.current);
			}
			if (panelOpen && activeIndex >= 0 && selectableItems[activeIndex]) {
				activateItem(selectableItems[activeIndex]);
				return;
			}
			handleSearch(inputValue);
			return;
		}
		if (e.key === "Escape") {
			e.preventDefault();
			if (panelOpen) {
				closePanel();
				inputRef.current?.blur();
				return;
			}
			if (inputValue) {
				setInputValue("");
				if (debounceRef.current) {
					clearTimeout(debounceRef.current);
				}
				inputRef.current?.blur();
			}
		}
	};

	const handleClear = () => {
		setInputValue("");
		// 清除按钮同时移除日期筛选：URL 与本地状态一起清，避免 badge 与实际过滤不一致
		setStartDate("");
		setEndDate("");
		if (debounceRef.current) {
			clearTimeout(debounceRef.current);
		}
		inputRef.current?.focus();
		navigate({
			to: "/games",
			search: { sortBy: "released", order: "desc" },
			replace: true,
		});
	};

	const handleDateClear = () => {
		setStartDate("");
		setEndDate("");
		// 立即把日期从 URL search 中移除：只改本地 state 会让列表继续被旧日期过滤
		navigate({
			to: "/games",
			search: {
				q: currentQ || undefined,
				sortBy: routeSearch.sortBy || "released",
				order: routeSearch.order || "desc",
			},
			replace: true,
		});
	};

	// 点击搜索组件外部时关闭预测面板
	useEffect(() => {
		if (!panelOpen) return;
		const onPointerDown = (e: MouseEvent) => {
			if (
				containerRef.current &&
				!containerRef.current.contains(e.target as Node)
			) {
				closePanel();
			}
		};
		document.addEventListener("mousedown", onPointerDown);
		return () => document.removeEventListener("mousedown", onPointerDown);
	}, [panelOpen, closePanel]);

	// 全局 / 快捷键聚焦搜索框
	useEffect(() => {
		const handleGlobalKeyDown = (e: KeyboardEvent) => {
			if (
				e.key === "/" &&
				!e.ctrlKey &&
				!e.metaKey &&
				document.activeElement !== inputRef.current &&
				!(document.activeElement instanceof HTMLInputElement) &&
				!(document.activeElement instanceof HTMLTextAreaElement)
			) {
				e.preventDefault();
				inputRef.current?.focus();
				openPanel();
			}
		};

		document.addEventListener("keydown", handleGlobalKeyDown);
		return () => document.removeEventListener("keydown", handleGlobalKeyDown);
	}, [openPanel]);

	// 清理定时器与进行中的请求
	useEffect(() => {
		return () => {
			if (debounceRef.current) clearTimeout(debounceRef.current);
			if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
			suggestAbortRef.current?.abort();
		};
	}, []);

	const hasDateFilter = !!startDate || !!endDate;
	const indexOfKey = (key: string) =>
		selectableItems.findIndex((item) => item.key === key);

	const directSearchIndex = trimmedInput
		? indexOfKey(`direct:${trimmedInput}`)
		: -1;
	const aiSearchIndex = indexOfKey(`ai:${trimmedInput}`);
	const hasMiddleResults =
		(!trimmedInput && recentSearches.length > 0) ||
		suggest.hotKeywords.length > 0 ||
		suggest.games.length > 0 ||
		(trimmedInput && (suggest.tags.length > 0 || suggest.producers.length > 0));

	return (
		<>
			{/* 聚焦聚光灯背景：周围轻微变暗，搜索框与预测列表保持高亮 */}
			{panelOpen && (
				<div
					data-testid="search-backdrop"
					aria-hidden="true"
					className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] transition-opacity duration-150"
					onMouseDown={(e) => {
						e.preventDefault();
						closePanel();
						inputRef.current?.blur();
					}}
				/>
			)}

			<div
				ref={containerRef}
				className={panelOpen ? "relative z-50 w-full" : "relative w-full"}
			>
				<Popover
					open={dateOpen}
					onOpenChange={(open) => {
						setDateOpen(open);
						if (open) closePanel();
					}}
				>
					<div className="relative">
						<InputGroup
							className={
								panelOpen
									? "site-search-bar h-10 bg-background shadow-lg ring-2 ring-primary/25 transition-shadow"
									: "site-search-bar h-10 bg-background/60 shadow-[0_1px_2px_oklch(0_0_0/0.03)]"
							}
							style={{
								viewTransitionName: "site-search-bar",
								viewTransitionClass: "site-search-bar",
							}}
						>
							{/* 搜索图标 */}
							<InputGroupAddon align="inline-start">
								<SearchIcon className="size-4 text-muted-foreground" />
							</InputGroupAddon>

							{/* 主输入框 */}
							<InputGroupInput
								ref={inputRef}
								type="text"
								role="combobox"
								aria-expanded={panelOpen}
								aria-autocomplete="list"
								aria-keyshortcuts="/"
								title="按 / 快速聚焦搜索"
								value={inputValue}
								onFocus={() => {
									setDateOpen(false);
									openPanel();
								}}
								onCompositionStart={() => {
									isComposingRef.current = true;
								}}
								onCompositionEnd={(e) => {
									isComposingRef.current = false;
									const val = e.currentTarget.value.trim();
									if (panelOpen) {
										void fetchSuggestions(val);
									}
								}}
								onChange={handleInputChange}
								onKeyDown={handleKeyDown}
								placeholder={placeholder}
							/>

							{/* 清除按钮（仅在输入内容时显示） */}
							{inputValue && (
								<InputGroupAddon align="inline-end">
									<InputGroupButton
										variant="ghost"
										size="icon-xs"
										onClick={handleClear}
										aria-label="清除搜索"
										className="text-muted-foreground hover:text-foreground"
									>
										<XIcon className="size-4" />
									</InputGroupButton>
								</InputGroupAddon>
							)}

							{/* 日期筛选按钮 */}
							<InputGroupAddon align="inline-end">
								<PopoverTrigger
									render={
										<InputGroupButton
											variant="ghost"
											size="icon-sm"
											data-active={hasDateFilter || undefined}
											className={
												hasDateFilter
													? "text-primary bg-primary/10 hover:text-primary hover:bg-primary/15"
													: "text-muted-foreground hover:text-foreground"
											}
										/>
									}
								>
									<CalendarIcon className="size-4" />
								</PopoverTrigger>
							</InputGroupAddon>

							{/* 搜索按钮 */}
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									variant="default"
									className="mr-0.5"
									onClick={() => handleSearch(inputValue)}
								>
									<SearchIcon className="size-4" />
									搜索
								</InputGroupButton>
							</InputGroupAddon>
						</InputGroup>

						{/* 搜索预测下拉面板：顶部冻结 + 中间限高滚动 + 底部冻结 AI 搜索 */}
						{panelOpen && (
							<div
								role="listbox"
								data-testid="search-suggest-panel"
								className="flex overflow-hidden absolute inset-x-0 top-full z-50 flex-col mt-1.5 rounded-xl border shadow-xl border-border bg-popover text-popover-foreground"
							>
								{/* 1. 顶部冻结区 */}
								{trimmedInput ? (
									<div
										data-testid="search-suggest-top"
										className="border-b shrink-0 border-border/60"
									>
										<button
											type="button"
											role="option"
											aria-selected={activeIndex === directSearchIndex}
											onMouseDown={(e) => e.preventDefault()}
											onMouseEnter={() => setActiveIndex(directSearchIndex)}
											onClick={() =>
												activateItem({
													key: `direct:${trimmedInput}`,
													kind: "direct-search",
													keyword: trimmedInput,
												})
											}
											className={`flex gap-2 items-center px-3.5 py-2.5 w-full text-sm text-left transition-colors cursor-pointer ${
												activeIndex === directSearchIndex
													? "bg-accent text-accent-foreground"
													: "hover:bg-accent/60"
											}`}
										>
											<SearchIcon className="size-4 shrink-0 text-primary" />
											<span className="truncate">
												搜索{" "}
												<span className="font-medium text-primary">
													[{trimmedInput}]
												</span>
											</span>
										</button>
									</div>
								) : (
									<div
										data-testid="search-suggest-top"
										className="flex justify-between items-center px-3.5 py-2 border-b shrink-0 border-border/60 bg-muted/20"
									>
										<span className="flex gap-1.5 items-center text-xs font-medium text-muted-foreground">
											<FlameIcon className="size-3.5 text-orange-500" />
											热门探索
										</span>
										{suggestLoading && (
											<Loader2Icon className="animate-spin size-3.5 text-muted-foreground" />
										)}
									</div>
								)}

								{/* 2. 中间可滚动预测区（固定最大高度） */}
								<div
									data-testid="search-suggest-scroll"
									className="overflow-y-auto py-1.5 max-h-72 overscroll-contain"
								>
									{/* 未输入时：最近搜索 */}
									{!trimmedInput && recentSearches.length > 0 && (
										<div className="mb-1">
											<div className="flex justify-between items-center px-3.5 py-1">
												<span className="text-[11px] font-medium text-muted-foreground">
													最近搜索
												</span>
												<button
													type="button"
													onMouseDown={(e) => e.preventDefault()}
													onClick={clearRecentSearches}
													className="flex gap-1 items-center text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
												>
													<Trash2Icon className="size-3" />
													清空
												</button>
											</div>
											{recentSearches.map((kw) => {
												const idx = indexOfKey(`recent:${kw}`);
												const active = activeIndex === idx;
												return (
													<button
														key={`recent:${kw}`}
														ref={(el) => {
															if (el) itemRefs.current.set(idx, el);
															else itemRefs.current.delete(idx);
														}}
														type="button"
														role="option"
														aria-selected={active}
														onMouseDown={(e) => e.preventDefault()}
														onMouseEnter={() => setActiveIndex(idx)}
														onClick={() =>
															activateItem({
																key: `recent:${kw}`,
																kind: "recent",
																keyword: kw,
															})
														}
														className={`flex gap-2.5 items-center px-3.5 py-1.5 w-full text-sm text-left transition-colors cursor-pointer ${
															active
																? "bg-accent text-accent-foreground"
																: "hover:bg-accent/60"
														}`}
													>
														<ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
														<span className="truncate">{kw}</span>
													</button>
												);
											})}
										</div>
									)}

									{/* 热门关键词（空输入时展示全站热搜排行；输入时展示匹配的热搜词） */}
									{suggest.hotKeywords.length > 0 && (
										<div className="mb-1">
											<div className="px-3.5 py-1 text-[11px] font-medium text-muted-foreground">
												{trimmedInput ? "热门关键词" : "大家都在搜"}
											</div>
											{suggest.hotKeywords.map((kw, rankIdx) => {
												const idx = indexOfKey(`hot:${kw}`);
												const active = activeIndex === idx;
												return (
													<button
														key={`hot:${kw}`}
														ref={(el) => {
															if (el) itemRefs.current.set(idx, el);
															else itemRefs.current.delete(idx);
														}}
														type="button"
														role="option"
														aria-selected={active}
														onMouseDown={(e) => e.preventDefault()}
														onMouseEnter={() => setActiveIndex(idx)}
														onClick={() =>
															activateItem({
																key: `hot:${kw}`,
																kind: "hot",
																keyword: kw,
															})
														}
														className={`flex gap-2.5 items-center px-3.5 py-1.5 w-full text-sm text-left transition-colors cursor-pointer ${
															active
																? "bg-accent text-accent-foreground"
																: "hover:bg-accent/60"
														}`}
													>
														{!trimmedInput ? (
															<span
																className={`inline-flex justify-center items-center w-4 h-4 text-[11px] font-semibold rounded shrink-0 ${
																	rankIdx < 3
																		? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
																		: "text-muted-foreground"
																}`}
															>
																{rankIdx + 1}
															</span>
														) : (
															<FlameIcon className="size-3.5 shrink-0 text-orange-500" />
														)}
														<span className="truncate">
															<HighlightText text={kw} query={trimmedInput} />
														</span>
													</button>
												);
											})}
										</div>
									)}

									{/* 游戏区块（小标题：游戏） */}
									{suggest.games.length > 0 && (
										<div className="mb-1">
											<div className="px-3.5 py-1 text-[11px] font-medium text-muted-foreground">
												游戏
											</div>
											{suggest.games.map((game, rankIdx) => {
												const idx = indexOfKey(`game:${game.id}`);
												const active = activeIndex === idx;
												return (
													<button
														key={`game:${game.id}`}
														ref={(el) => {
															if (el) itemRefs.current.set(idx, el);
															else itemRefs.current.delete(idx);
														}}
														type="button"
														role="option"
														aria-selected={active}
														onMouseDown={(e) => e.preventDefault()}
														onMouseEnter={() => setActiveIndex(idx)}
														onClick={() =>
															activateItem({
																key: `game:${game.id}`,
																kind: "game",
																id: game.id,
																title: game.title,
																subtitle: game.subtitle,
															})
														}
														className={`flex gap-2.5 items-center px-3.5 py-1.5 w-full text-sm text-left transition-colors cursor-pointer ${
															active
																? "bg-accent text-accent-foreground"
																: "hover:bg-accent/60"
														}`}
													>
														{!trimmedInput ? (
															<span
																className={`inline-flex justify-center items-center w-4 h-4 text-[11px] font-semibold rounded shrink-0 ${
																	rankIdx < 3
																		? "bg-primary/15 text-primary"
																		: "text-muted-foreground"
																}`}
															>
																{rankIdx + 1}
															</span>
														) : (
															<Gamepad2Icon className="size-3.5 shrink-0 text-muted-foreground" />
														)}
														<div className="flex flex-col flex-1 min-w-0">
															<span className="truncate">
																<HighlightText
																	text={game.title}
																	query={trimmedInput}
																/>
															</span>
															{game.subtitle && (
																<span className="text-xs truncate text-muted-foreground">
																	<HighlightText
																		text={game.subtitle}
																		query={trimmedInput}
																	/>
																</span>
															)}
														</div>
													</button>
												);
											})}
										</div>
									)}

									{/* 标签预测 */}
									{trimmedInput && suggest.tags.length > 0 && (
										<div className="mb-1">
											<div className="px-3.5 py-1 text-[11px] font-medium text-muted-foreground">
												标签
											</div>
											{suggest.tags.map((tag) => {
												const idx = indexOfKey(`tag:${tag.id}`);
												const active = activeIndex === idx;
												return (
													<button
														key={`tag:${tag.id}`}
														ref={(el) => {
															if (el) itemRefs.current.set(idx, el);
															else itemRefs.current.delete(idx);
														}}
														type="button"
														role="option"
														aria-selected={active}
														onMouseDown={(e) => e.preventDefault()}
														onMouseEnter={() => setActiveIndex(idx)}
														onClick={() =>
															activateItem({
																key: `tag:${tag.id}`,
																kind: "tag",
																id: tag.id,
																name: tag.name,
															})
														}
														className={`flex gap-2.5 items-center px-3.5 py-1.5 w-full text-sm text-left transition-colors cursor-pointer ${
															active
																? "bg-accent text-accent-foreground"
																: "hover:bg-accent/60"
														}`}
													>
														<TagIcon className="size-3.5 shrink-0 text-muted-foreground" />
														<span className="truncate">
															<HighlightText
																text={tag.name}
																query={trimmedInput}
															/>
														</span>
													</button>
												);
											})}
										</div>
									)}

									{/* 社团预测 */}
									{trimmedInput && suggest.producers.length > 0 && (
										<div className="mb-1">
											<div className="px-3.5 py-1 text-[11px] font-medium text-muted-foreground">
												社团
											</div>
											{suggest.producers.map((producer) => {
												const idx = indexOfKey(`producer:${producer.id}`);
												const active = activeIndex === idx;
												return (
													<button
														key={`producer:${producer.id}`}
														ref={(el) => {
															if (el) itemRefs.current.set(idx, el);
															else itemRefs.current.delete(idx);
														}}
														type="button"
														role="option"
														aria-selected={active}
														onMouseDown={(e) => e.preventDefault()}
														onMouseEnter={() => setActiveIndex(idx)}
														onClick={() =>
															activateItem({
																key: `producer:${producer.id}`,
																kind: "producer",
																id: producer.id,
																name: producer.name,
															})
														}
														className={`flex gap-2.5 items-center px-3.5 py-1.5 w-full text-sm text-left transition-colors cursor-pointer ${
															active
																? "bg-accent text-accent-foreground"
																: "hover:bg-accent/60"
														}`}
													>
														<Building2Icon className="size-3.5 shrink-0 text-muted-foreground" />
														<span className="truncate">
															<HighlightText
																text={producer.name}
																query={trimmedInput}
															/>
														</span>
													</button>
												);
											})}
										</div>
									)}

									{/* 加载中 / 空状态 */}
									{!hasMiddleResults && (
										<div className="flex gap-2 justify-center items-center px-3.5 py-5 text-xs text-muted-foreground">
											{suggestLoading ? (
												<>
													<Loader2Icon className="animate-spin size-3.5" />
													<span>正在加载预测…</span>
												</>
											) : (
												<span>
													{trimmedInput
														? "暂无匹配预测，可直接回车搜索或点击下方 AI 搜索"
														: "输入游戏标题、标签或社团名称开始搜索"}
												</span>
											)}
										</div>
									)}
								</div>

								{/* 3. 底部冻结 AI 搜索区 */}
								<div
									data-testid="search-suggest-ai"
									className="border-t shrink-0 border-border/60 bg-muted/30"
								>
									<button
										type="button"
										role="option"
										aria-selected={activeIndex === aiSearchIndex}
										onMouseDown={(e) => e.preventDefault()}
										onMouseEnter={() => setActiveIndex(aiSearchIndex)}
										onClick={() => handleAiSearch(trimmedInput)}
										className={`flex gap-2 justify-between items-center px-3.5 py-2.5 w-full text-sm text-left transition-colors cursor-pointer ${
											activeIndex === aiSearchIndex
												? "bg-accent text-accent-foreground"
												: "hover:bg-accent/70"
										}`}
									>
										<span className="flex gap-2 items-center min-w-0">
											<SparklesIcon className="size-4 shrink-0 text-primary" />
											<span className="truncate">
												<span className="font-medium text-primary">
													AI 搜索
												</span>
												{trimmedInput ? (
													<>
														{" "}
														· 问小优{" "}
														<span className="font-medium">
															[{trimmedInput}]
														</span>
													</>
												) : (
													<span className="text-muted-foreground">
														{" "}
														· 向小优 AI 提问
													</span>
												)}
											</span>
										</span>
										<span className="px-1.5 py-0.5 text-[11px] rounded shrink-0 bg-primary/10 text-primary">
											新开对话
										</span>
									</button>
								</div>
							</div>
						)}
					</div>

					{/* 日期筛选结果标签 */}
					{hasDateFilter && (
						<div className="flex gap-2 items-center mt-2">
							<Badge className="gap-1 m-0" variant="outline">
								<CalendarIcon className="size-3" />
								{`${startDate || "不限"} — ${endDate || "不限"}`}
								<button
									type="button"
									onClick={handleDateClear}
									className="ml-0.5 cursor-pointer hover:text-foreground"
									aria-label="清除日期筛选"
								>
									<XIcon className="size-3" />
								</button>
							</Badge>
						</div>
					)}

					{/* 日期筛选 Popover */}
					<PopoverContent align="end" className="p-3 w-auto rounded-xl">
						<div className="grid grid-cols-2 gap-3">
							<div className="flex flex-col gap-1.5">
								<span className="text-xs font-medium text-muted-foreground">
									开始日期
								</span>
								<Input
									type="date"
									value={startDate}
									onChange={(e) => setStartDate(e.target.value)}
								/>
							</div>
							<div className="flex flex-col gap-1.5">
								<span className="text-xs font-medium text-muted-foreground">
									结束日期
								</span>
								<Input
									type="date"
									value={endDate}
									onChange={(e) => setEndDate(e.target.value)}
								/>
							</div>
						</div>
						{hasDateFilter && (
							<div className="flex justify-end pt-2 mt-2 border-t border-border">
								<Button
									variant="ghost"
									size="sm"
									onClick={() => {
										handleDateClear();
										setDateOpen(false);
									}}
									className="text-xs text-muted-foreground"
								>
									清除日期
								</Button>
							</div>
						)}
					</PopoverContent>
				</Popover>
			</div>
		</>
	);
}
