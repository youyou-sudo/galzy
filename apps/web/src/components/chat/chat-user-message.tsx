export function ChatUserMessage({ content }: { content: string }) {
	return (
		<div className="flex justify-end animate-in fade-in duration-150">
			<div className="px-3.5 py-2 max-w-[85%] text-sm whitespace-pre-wrap break-words bg-primary text-primary-foreground rounded-2xl rounded-br-md">
				{content}
			</div>
		</div>
	);
}
