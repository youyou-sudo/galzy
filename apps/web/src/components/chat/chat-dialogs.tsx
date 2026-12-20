import { ConfirmDialog } from "@web/components/admin/confirm-dialog";
import { Button } from "@web/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@web/components/ui/dialog";
import { useEffect, useState } from "react";
import type { ConversationMeta } from "./chat-sidebar";

const MAX_TITLE_CHARS = 60;

export function ChatRenameDialog({
	open,
	conversation,
	onOpenChange,
	onSubmit,
}: {
	open: boolean;
	conversation: ConversationMeta | null;
	onOpenChange: (open: boolean) => void;
	onSubmit: (title: string) => void | Promise<void>;
}) {
	const [value, setValue] = useState(conversation?.title ?? "");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (open) setValue(conversation?.title ?? "");
	}, [open, conversation?.title]);

	const trimmed = value.trim();
	const tooLong = Array.from(trimmed).length > MAX_TITLE_CHARS;
	const canSave = trimmed.length > 0 && !tooLong && !saving;

	const submit = async () => {
		if (!canSave) return;
		setSaving(true);
		try {
			await onSubmit(trimmed);
			onOpenChange(false);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>重命名会话</DialogTitle>
					<DialogDescription>最多 60 个字喵～</DialogDescription>
				</DialogHeader>
				<input
					type="text"
					aria-label="会话标题"
					value={value}
					onChange={(event) => setValue(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && !event.nativeEvent.isComposing) {
							event.preventDefault();
							void submit();
						}
					}}
					className="px-3 py-2 w-full text-sm rounded-lg border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
				/>
				{tooLong ? (
					<p className="text-xs text-destructive">太长啦，最多 60 个字喵～</p>
				) : null}
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
						disabled={saving}
					>
						取消
					</Button>
					<Button
						type="button"
						onClick={() => void submit()}
						disabled={!canSave}
					>
						保存
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function ChatDeleteDialog({
	open,
	conversation,
	streaming,
	onOpenChange,
	onConfirm,
}: {
	open: boolean;
	conversation: ConversationMeta | null;
	streaming?: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void | Promise<void>;
}) {
	const [deleting, setDeleting] = useState(false);
	return (
		<ConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			title="删除会话"
			desc={
				streaming
					? "喵喵还在努力写回答呢，删掉就会中断，而且删完就找不回来了喵…"
					: "删掉之后聊天记录就找不回来了喵…"
			}
			confirmText="删除"
			destructive
			isLoading={deleting}
			onConfirm={async () => {
				setDeleting(true);
				try {
					await onConfirm();
					onOpenChange(false);
				} finally {
					setDeleting(false);
				}
			}}
		>
			{conversation ? (
				<p className="text-sm break-all">「{conversation.title}」</p>
			) : null}
		</ConfirmDialog>
	);
}
