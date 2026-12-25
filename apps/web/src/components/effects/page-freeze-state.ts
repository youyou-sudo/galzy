export type FreezeStage = "reading" | "entering" | "immersed" | "exiting";

export interface PageFreezeConfig {
	/** 静止无操作多久后开始缓慢冻结（毫秒），与 innei.in 一致默认 60s */
	idleTimeoutMs: number;
	/** 窗口失焦（仍可见，例如切到旁边的应用）多久后开始缓慢冻结（毫秒） */
	blurDelayMs: number;
	/** 切走标签页超过多久再回来时，直接带有已凝结的霜层（毫秒） */
	hiddenFreezeThresholdMs: number;
	/** 从 0 缓慢结冰到完全冻结的时长（秒） */
	freezeDurationSec: number;
	/** 从完全冻结融化回清晰界面的时长（秒） */
	thawDurationSec: number;
	/** 触发融化所需的最小指针移动累计距离（像素），避免轻微抖动误触 */
	thawPointerTravelPx: number;
}

export const DEFAULT_PAGE_FREEZE_CONFIG: PageFreezeConfig = {
	idleTimeoutMs: 60_000,
	blurDelayMs: 10_000,
	hiddenFreezeThresholdMs: 8_000,
	freezeDurationSec: 14,
	thawDurationSec: 1.6,
	thawPointerTravelPx: 24,
};

export interface PageFreezeState {
	stage: FreezeStage;
	/** 当前冻结进度 [0, 1]，0 为完全清晰，1 为完全结霜 */
	progress: number;
	/** 融化阶段已持续的秒数（驱动水珠滑落与自中心向外消融） */
	exitElapsed: number;
	/** 进入融化时的起始冻结进度 */
	exitStartProgress: number;
	/** 总运行时间（秒，用于冰晶闪烁与微动） */
	elapsed: number;
	/** 标签页隐藏的时间戳（ms），未隐藏时为 null */
	hiddenAtMs: number | null;
}

export function createInitialFreezeState(): PageFreezeState {
	return {
		stage: "reading",
		progress: 0,
		exitElapsed: 0,
		exitStartProgress: 0,
		elapsed: 0,
		hiddenAtMs: null,
	};
}

export function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

export function smoothstep01(t: number): number {
	const x = clamp01(t);
	return x * x * (3 - 2 * x);
}

/** 正在输入框/富文本内编辑时不触发静止冻结 */
export function isEditableElement(target: EventTarget | null): boolean {
	if (!target || typeof target !== "object") return false;
	const el = target as {
		tagName?: string;
		isContentEditable?: boolean;
	};
	if (el.isContentEditable) return true;
	const tag = el.tagName?.toUpperCase();
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		tag === "IFRAME"
	);
}

/** 开始缓慢冻结 */
export function beginFreeze(
	state: PageFreezeState,
	initialProgress = 0,
): boolean {
	if (state.stage === "immersed") return false;
	if (state.stage === "entering") {
		if (initialProgress > state.progress) {
			state.progress = clamp01(initialProgress);
			if (state.progress >= 1) {
				state.stage = "immersed";
			}
			return true;
		}
		return false;
	}
	const nextProgress = clamp01(Math.max(state.progress, initialProgress));
	state.progress = nextProgress;
	state.exitElapsed = 0;
	state.exitStartProgress = 0;
	state.stage = nextProgress >= 1 ? "immersed" : "entering";
	return true;
}

/** 开始平滑融化 */
export function beginThaw(state: PageFreezeState): boolean {
	if (state.stage === "reading" || state.stage === "exiting") return false;
	if (state.progress <= 0.001) {
		state.stage = "reading";
		state.progress = 0;
		state.exitElapsed = 0;
		state.exitStartProgress = 0;
		return true;
	}
	state.stage = "exiting";
	state.exitElapsed = 0;
	state.exitStartProgress = state.progress;
	return true;
}

/** 记录标签页隐藏时刻 */
export function markHidden(state: PageFreezeState, nowMs: number): void {
	if (state.hiddenAtMs === null) {
		state.hiddenAtMs = nowMs;
	}
}

/**
 * 标签页重新可见时，根据离开时长推进冻结进度：
 * - 离开时间较短：不打扰用户
 * - 离开超过阈值：按离开时长比例直接凝结霜层，回来后移动鼠标即可看到冰霜融化
 */
export function handleVisibleReturn(
	state: PageFreezeState,
	nowMs: number,
	config: PageFreezeConfig = DEFAULT_PAGE_FREEZE_CONFIG,
): boolean {
	const hiddenAt = state.hiddenAtMs;
	state.hiddenAtMs = null;
	if (hiddenAt === null) return false;
	const awayMs = Math.max(0, nowMs - hiddenAt);
	if (awayMs < config.hiddenFreezeThresholdMs) return false;

	const extraSec = (awayMs - config.hiddenFreezeThresholdMs) / 1000;
	// 回来时至少有 0.38 的可见边霜，离开满一个冻结周期则接近完全结霜
	const gained = clamp01(0.38 + (extraSec / config.freezeDurationSec) * 0.62);
	return beginFreeze(state, Math.max(state.progress, gained));
}

/** 推进一帧动画状态；返回 true 表示仍在活跃渲染中，false 表示已完全恢复清晰可停帧 */
export function stepFreezeState(
	state: PageFreezeState,
	dtSec: number,
	config: PageFreezeConfig = DEFAULT_PAGE_FREEZE_CONFIG,
): boolean {
	const dt = Math.min(Math.max(dtSec, 0), 0.1);
	if (state.stage === "reading") return false;

	state.elapsed += dt;

	if (state.stage === "entering") {
		state.progress = clamp01(state.progress + dt / config.freezeDurationSec);
		if (state.progress >= 1) {
			state.progress = 1;
			state.stage = "immersed";
		}
		return true;
	}

	if (state.stage === "immersed") {
		state.progress = 1;
		return true;
	}

	// exiting: 平滑消融
	state.exitElapsed += dt;
	const denom = Math.max(0.1, config.thawDurationSec);
	const t = clamp01(state.exitElapsed / denom);
	state.progress = state.exitStartProgress * (1 - smoothstep01(t));
	if (t >= 1 || state.progress <= 0.001) {
		state.stage = "reading";
		state.progress = 0;
		state.exitElapsed = 0;
		state.exitStartProgress = 0;
		return false;
	}
	return true;
}
