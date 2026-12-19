export function ChatHeader() {
	return (
		<div className="mb-4">
			<h1 className="text-lg font-semibold">AI 问答</h1>
			<p className="mt-1 text-sm text-muted-foreground">
				回答基于全库条目检索生成（含 R18 条目，不按个人偏好过滤），请自行甄别。
			</p>
			<p className="mt-1 text-xs text-muted-foreground">
				回答由 AI 生成，可能不准确；请以引用的游戏条目为准。
			</p>
		</div>
	);
}
