import { FileIcon, FolderIcon, FolderOpenIcon } from "lucide-react";

import {
	FileHighlight as FileHighlightPrimitive,
	FileIcon as FileIconPrimitive,
	FileLabel as FileLabelPrimitive,
	type FileLabelProps as FileLabelPrimitiveProps,
	File as FilePrimitive,
	type FileProps as FilePrimitiveProps,
	FilesHighlight as FilesHighlightPrimitive,
	Files as FilesPrimitive,
	type FilesProps as FilesPrimitiveProps,
	FolderContent as FolderContentPrimitive,
	type FolderContentProps as FolderContentPrimitiveProps,
	FolderHeader as FolderHeaderPrimitive,
	FolderHighlight as FolderHighlightPrimitive,
	FolderIcon as FolderIconPrimitive,
	FolderItem as FolderItemPrimitive,
	type FolderItemProps as FolderItemPrimitiveProps,
	Folder as FolderPrimitive,
	FolderTrigger as FolderTriggerPrimitive,
} from "@web/components/animate-ui/primitives/radix/files";
import { cn } from "@web/lib/utils";

type GitStatus = "untracked" | "modified" | "deleted";

type FilesProps = FilesPrimitiveProps;

function Files({ className, children, ...props }: FilesProps) {
	return (
		<FilesPrimitive className={cn("p-2 w-full", className)} {...props}>
			<FilesHighlightPrimitive className="bg-accent rounded-lg pointer-events-none">
				{children}
			</FilesHighlightPrimitive>
		</FilesPrimitive>
	);
}

type SubFilesProps = FilesProps;

function SubFiles(props: SubFilesProps) {
	return <FilesPrimitive {...props} />;
}

type FolderItemProps = FolderItemPrimitiveProps;

function FolderItem(props: FolderItemProps) {
	return <FolderItemPrimitive {...props} />;
}

type FolderTriggerProps = FileLabelPrimitiveProps & {
	gitStatus?: GitStatus;
};

function FolderTrigger({
	children,
	className,
	gitStatus,
	...props
}: FolderTriggerProps) {
	return (
		<FolderHeaderPrimitive>
			<FolderTriggerPrimitive className="w-full text-start">
				<FolderHighlightPrimitive>
					<FolderPrimitive className="flex gap-2 justify-between items-center p-2 pointer-events-none">
						<div
							className={cn(
								// min-w-0 + flex-1：长文件名可以靠 truncate 吃宽度、尾部顶到右缘
								"flex gap-2 items-center min-w-0 flex-1",
								gitStatus === "untracked" && "text-green-400",
								gitStatus === "modified" && "text-amber-400",
								gitStatus === "deleted" && "text-red-400",
							)}
						>
							<FolderIconPrimitive
								closeIcon={<FolderIcon className="size-4.5" />}
								openIcon={<FolderOpenIcon className="size-4.5" />}
							/>
							<FileLabelPrimitive
								className={cn("text-sm", className)}
								{...props}
							>
								{children}
							</FileLabelPrimitive>
						</div>

						{gitStatus && (
							<span
								className={cn(
									"size-2 rounded-full",
									gitStatus === "untracked" && "bg-green-400",
									gitStatus === "modified" && "bg-amber-400",
									gitStatus === "deleted" && "bg-red-400",
								)}
							/>
						)}
					</FolderPrimitive>
				</FolderHighlightPrimitive>
			</FolderTriggerPrimitive>
		</FolderHeaderPrimitive>
	);
}

type FolderContentProps = FolderContentPrimitiveProps;

function FolderContent(props: FolderContentProps) {
	return (
		<div className="relative ml-6 before:absolute before:inset-y-0 before:-left-2 before:w-px before:h-full before:bg-border">
			<FolderContentPrimitive {...props} />
		</div>
	);
}

type FileItemProps = FilePrimitiveProps & {
	icon?: React.ElementType;
	gitStatus?: GitStatus;
	onClick?: () => void;
};

function FileItem({
	icon: Icon = FileIcon,
	className,
	children,
	gitStatus,
	onClick,
	...props
}: FileItemProps) {
	return (
		<FileHighlightPrimitive>
			<FilePrimitive
				className={cn(
					"flex gap-2 justify-between items-center p-2",
					onClick ? "cursor-pointer" : "pointer-events-none",
					gitStatus === "untracked" && "text-green-400",
					gitStatus === "modified" && "text-amber-400",
					gitStatus === "deleted" && "text-red-400",
				)}
				onClick={onClick}
			>
				<div className="flex gap-2 items-center min-w-0 flex-1 pointer-events-none">
					<FileIconPrimitive>
						<Icon className="size-4.5" />
					</FileIconPrimitive>
					<FileLabelPrimitive className={cn("text-sm", className)} {...props}>
						{children}
					</FileLabelPrimitive>
				</div>

				{gitStatus && (
					<span className="text-sm font-medium">
						{gitStatus === "untracked" && "U"}
						{gitStatus === "modified" && "M"}
						{gitStatus === "deleted" && "D"}
					</span>
				)}
			</FilePrimitive>
		</FileHighlightPrimitive>
	);
}

export {
	Files,
	FolderItem,
	FolderTrigger,
	FolderContent,
	FileItem,
	SubFiles,
	type FilesProps,
	type FolderItemProps,
	type FolderTriggerProps,
	type FolderContentProps,
	type FileItemProps,
	type SubFilesProps,
};
