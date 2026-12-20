/**
 * @CLIENT_ONLY — 纯客户端 UI 状态，SSR 只读默认值。
 */
import { createStore } from "@tanstack/react-store";

export type ReplyTargetData = {
	id: string;
	userId?: string;
	userName?: string;
	content?: string;
};

type ModalState<T = ReplyTargetData> = {
	openReId: string | null;
	data: T | null;
	/** 每次触发回复时递增，用于通知底部悬浮输入框聚焦 */
	focusSeq: number;
	/** 移动端底部评论悬浮栏当前高度（px），0 表示当前不在评论页或非移动端 */
	mobileDockHeight: number;
};

export const replyCardStore = createStore<ModalState>({
	openReId: null,
	data: null,
	focusSeq: 0,
	mobileDockHeight: 0,
});

export const replycardActions = {
	openReId(reId: string, data: ReplyTargetData) {
		replyCardStore.setState((s) => ({
			...s,
			openReId: reId,
			data,
			focusSeq: s.focusSeq + 1,
		}));
	},

	setOpen(reId: string | null) {
		replyCardStore.setState((s) => ({
			...s,
			openReId: reId,
			data: reId ? s.data : null,
		}));
	},

	close() {
		replyCardStore.setState((s) => ({
			...s,
			openReId: null,
			data: null,
		}));
	},

	updateData(partial: Partial<ReplyTargetData>) {
		replyCardStore.setState((s) => ({
			...s,
			data: s.data ? { ...s.data, ...partial } : null,
		}));
	},

	setMobileDockHeight(height: number) {
		const next = Math.max(0, Math.round(height));
		replyCardStore.setState((s) =>
			s.mobileDockHeight === next ? s : { ...s, mobileDockHeight: next },
		);
	},
};
