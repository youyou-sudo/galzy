import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@web/components/ui/alert-dialog";
import { Button } from "@web/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@web/components/ui/dialog";
import { Spinner } from "@web/components/ui/spinner";
import { Textarea } from "@web/components/ui/textarea";
import { deleteComment, updateComment } from "@web/server/comments";
import { useState } from "react";
import { toast } from "sonner";
import { isCommentEditable } from "./editable";

/** 与 reply-edit-input.tsx 的校验保持一致（min 1 / max 2000）。 */
const MAX_LENGTH = 2000;

/**
 * 一条评论（一级评论或二级回复）的「编辑 / 删除」操作区。
 *
 * 只在 isCommentEditable 为真时渲染（本人 + 12 小时内）。API 侧才是强校验，
 * 这里早一步隐藏按钮，避免用户点了才收到 403。
 *
 * targetType / targetId 用于成功后失效 ['comments', targetType, targetId]，
 * 与评论列表 useQuery 的 key 完全一致。
 */
export function CommentActions({
	comment,
	currentUserId,
	targetType,
	targetId,
	disabled = false,
}: {
	comment: {
		id: string;
		content: string;
		userId?: string | null;
		createdAt: string | Date;
	};
	currentUserId?: string | null;
	targetType: string;
	targetId: string;
	/** 只读场景（如未发布的帖子）下不显示操作入口 */
	disabled?: boolean;
}) {
	const queryClient = useQueryClient();
	const [editOpen, setEditOpen] = useState(false);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [draft, setDraft] = useState(comment.content);

	const invalidate = () => {
		queryClient.invalidateQueries({
			queryKey: ["comments", targetType, targetId],
		});
	};

	const updateMutation = useMutation({
		mutationFn: updateComment,
		onSuccess: () => {
			toast.success("评论已更新喵～");
			invalidate();
			setEditOpen(false);
		},
		onError: (error: Error) => {
			toast.error(error.message || "编辑失败喵～");
		},
	});

	const deleteMutation = useMutation({
		mutationFn: deleteComment,
		onSuccess: () => {
			toast.success("评论已删除喵～");
			invalidate();
			setDeleteOpen(false);
		},
		onError: (error: Error) => {
			toast.error(error.message || "删除失败喵～");
		},
	});

	// 先跑完所有 hooks 再决定渲不渲染：按钮是否出现会随登录态与时间变化，
	// 提前 return 会让后续 render 的 hook 顺序错位。
	if (disabled || !isCommentEditable(comment, currentUserId)) return null;

	const trimmed = draft.trim();
	const draftTooLong = draft.length > MAX_LENGTH;
	const draftInvalid = trimmed.length === 0 || draftTooLong;

	return (
		<>
			<button
				type="button"
				className="text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50 disabled:pointer-events-none"
				disabled={updateMutation.isPending || deleteMutation.isPending}
				onClick={() => {
					setDraft(comment.content);
					setEditOpen(true);
				}}
			>
				编辑
			</button>
			<button
				type="button"
				className="text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50 disabled:pointer-events-none"
				disabled={updateMutation.isPending || deleteMutation.isPending}
				onClick={() => setDeleteOpen(true)}
			>
				删除
			</button>

			<Dialog open={editOpen} onOpenChange={setEditOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>编辑评论</DialogTitle>
						<DialogDescription>
							发布 12 小时内可以编辑，内容最多 2000 字。
						</DialogDescription>
					</DialogHeader>
					<Textarea
						autoFocus
						className="min-h-24 max-h-80"
						value={draft}
						aria-invalid={draftInvalid}
						onChange={(e) => setDraft(e.target.value)}
						placeholder="简单喵两句～"
					/>
					{draftInvalid && (
						<p className="text-xs text-destructive">
							{draftTooLong ? "2000 字作文喵喵记不住喵" : "说点什么喵～"}
						</p>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={updateMutation.isPending}
							onClick={() => setEditOpen(false)}
						>
							取消
						</Button>
						<Button
							type="button"
							disabled={draftInvalid || updateMutation.isPending}
							onClick={() => {
								updateMutation.mutate({
									data: { id: comment.id, content: trimmed },
								});
							}}
						>
							{updateMutation.isPending && <Spinner data-icon="inline-start" />}
							保存
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
				<AlertDialogContent>
					<AlertDialogHeader className="text-start">
						<AlertDialogTitle>确定删除这条评论吗？</AlertDialogTitle>
						<AlertDialogDescription className="text-start">
							删除后不可恢复。
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleteMutation.isPending}>
							取消
						</AlertDialogCancel>
						<Button
							type="button"
							variant="destructive"
							disabled={deleteMutation.isPending}
							onClick={() => {
								deleteMutation.mutate({ data: { id: comment.id } });
							}}
						>
							{deleteMutation.isPending && <Spinner data-icon="inline-start" />}
							确认删除
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
