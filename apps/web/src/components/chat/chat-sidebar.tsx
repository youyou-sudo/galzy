import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@web/components/ui/dropdown-menu";
import { Link } from "@web/lib/nav";
import { cn } from "@web/lib/utils";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { relativeTime } from "./chat-history-store";

export type ConversationMeta = {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
};

type Props = {
	conversations: ConversationMeta[];
	activeId: string | null;
	guest?: boolean;
	loading?: boolean;
	error?: boolean;
	onRetry?: () => void;
	onSelect: (id: string) => void;
	onNew: () => void;
	onRename: (conv: ConversationMeta) => void;
	onDelete: (conv: ConversationMeta) => void;
	onAfterSelect?: () => void;
};

/** 会话列表主体：桌面侧栏与移动抽屉共用（规格 §6.2）。 */
export function ChatConversationList({
	conversations,
	activeId,
	guest = false,
	loading = false,
	error = false,
	onRetry,
	onSelect,
	onNew,
	onRename,
	onDelete,
	onAfterSelect,
}: Props) {
	return (
		<div className="flex flex-col h-full min-h-0">
			<div className="flex items-center justify-between p-3 border-b border-border">
				<span className="text-sm font-medium">会话</span>
				<button
					type="button"
					onClick={() => {
						onNew();
						onAfterSelect?.();
					}}
					className="inline-flex gap-1 items-center px-2.5 h-8 text-xs rounded-lg border border-border transition-colors hover:bg-muted"
				>
					<PlusIcon className="size-3.5" />
					新对话
				</button>
			</div>
			<nav aria-label="会话列表" className="flex-1 min-h-0 overflow-y-auto p-2">
				{loading ? (
					<div className="flex flex-col gap-2 p-1" aria-hidden="true">
						{[0, 1, 2].map((i) => (
							<div key={i} className="h-11 rounded-lg bg-muted animate-pulse" />
						))}
					</div>
				) : error ? (
					<div className="flex flex-col gap-2 items-center py-6 text-xs text-muted-foreground">
						<span>会话列表没加载出来喵…</span>
						<button
							type="button"
							onClick={onRetry}
							className="px-2.5 h-7 rounded-md border border-border hover:bg-muted"
						>
							重试
						</button>
					</div>
				) : conversations.length === 0 ? (
					<div className="py-10 text-center text-xs text-muted-foreground">
						还没有和喵喵聊过天呢～
					</div>
				) : (
					<ul className="flex flex-col gap-0.5">
						{conversations.map((conv) => {
							const active = conv.id === activeId;
							return (
								<li key={conv.id} className="group relative">
									<button
										type="button"
										aria-current={active ? "true" : undefined}
										onClick={() => {
											onSelect(conv.id);
											onAfterSelect?.();
										}}
										className={cn(
											"flex flex-col gap-0.5 px-3 py-2 pr-9 w-full min-h-11 rounded-lg text-left transition-colors hover:bg-muted",
											active &&
												"bg-muted relative pl-3.5 before:absolute before:left-0 before:top-2 before:bottom-2 before:w-0.5 before:rounded before:bg-primary",
										)}
									>
										<span className="text-[13px] leading-snug truncate">
											{conv.title}
										</span>
										<span className="text-[11px] leading-normal tabular-nums text-muted-foreground">
											{relativeTime(conv.updatedAt)}
										</span>
									</button>
									<div className="top-1/2 right-1 absolute -translate-y-1/2">
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<button
														type="button"
														aria-label={`更多操作：${conv.title}`}
														className="inline-flex justify-center items-center rounded-md size-8 text-muted-foreground transition-all hover:bg-background hover:text-foreground opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
													/>
												}
											>
												<MoreHorizontalIcon className="size-4" />
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end">
												<DropdownMenuItem onClick={() => onRename(conv)}>
													重命名
												</DropdownMenuItem>
												<DropdownMenuItem
													variant="destructive"
													onClick={() => onDelete(conv)}
												>
													删除
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</nav>
			{guest ? (
				<div className="flex gap-1 items-center px-3 py-2.5 text-[11px] border-t border-border text-muted-foreground">
					<span>游客记录只保存在这台设备上喵～</span>
					<Link to="/auth/login?return_to=/chat" className="underline">
						登录
					</Link>
				</div>
			) : null}
		</div>
	);
}
