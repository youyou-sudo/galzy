import { useForm } from "@tanstack/react-form";
import { Button } from "@web/components/ui/button";
import {
	Field,
	FieldContent,
	FieldError,
	FieldLabel,
	FieldTitle,
} from "@web/components/ui/field";
import { InputGroup, InputGroupInput } from "@web/components/ui/input-group";
import { authClient } from "@web/server/auth/auth-client";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

const passwordSchema = z
	.object({
		currentPassword: z.string().check(z.minLength(1, "请输入当前密码")),
		newPassword: z.string().check(z.minLength(8, "新密码长度至少为8个字符")),
		confirmPassword: z.string().check(z.minLength(1, "请确认新密码")),
	})
	.check(
		z.refine((data) => data.newPassword === data.confirmPassword, {
			message: "两次输入的新密码不一致",
			path: ["confirmPassword"],
		}),
	);

/**
 * `authClient.changePassword` 解析出 `{ data, error }` 而不是抛异常，错误里
 * 只有 `code` / `message` 两种可用信息。这里把常见的几种翻成人话喵～
 */
function changePasswordErrorMessage(error: unknown): string {
	const code = errorCodeOf(error);
	if (code === "INVALID_PASSWORD") return "当前密码不对喵～";
	if (code === "CREDENTIAL_ACCOUNT_NOT_FOUND") {
		return "您是通过第三方账号登录的，还没有设置密码喵～";
	}

	const message = errorMessageOf(error);
	const lowered = message.toLowerCase();
	if (
		lowered.includes("invalid password") ||
		message.includes("密码错误") ||
		message.includes("当前的密码")
	) {
		return "当前密码不对喵～";
	}
	return message || "密码修改失败喵～";
}

function errorCodeOf(error: unknown): string | undefined {
	if (error && typeof error === "object" && "code" in error) {
		const code = (error as { code?: unknown }).code;
		return typeof code === "string" ? code : undefined;
	}
	return undefined;
}

function errorMessageOf(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error && typeof error === "object" && "message" in error) {
		const message = (error as { message?: unknown }).message;
		if (typeof message === "string") return message;
	}
	return "";
}

export default function SecurityTab() {
	const [showCurrentPassword, setShowCurrentPassword] = useState(false);
	const [showNewPassword, setShowNewPassword] = useState(false);
	const [showConfirmPassword, setShowConfirmPassword] = useState(false);

	const form = useForm({
		defaultValues: {
			currentPassword: "",
			newPassword: "",
			confirmPassword: "",
		},
		validators: {
			onChange: passwordSchema,
		},
		onSubmit: async ({ value }) => {
			// better-auth 客户端不会 reject：失败走 `error`，只能这样判断成功与否
			const { error } = await authClient.changePassword({
				currentPassword: value.currentPassword,
				newPassword: value.newPassword,
			});
			if (error) {
				toast.error(changePasswordErrorMessage(error));
				return;
			}
			toast.success("密码修改成功喵～");
			form.reset();
		},
	});

	return (
		<div className="space-y-4">
			<div className="p-4 space-y-3 bg-card/60 rounded-xl ring-1 ring-border/60">
				<div>
					<h4 className="text-sm font-medium">修改密码</h4>
					<p className="mt-1 text-xs text-muted-foreground">
						更新密码以保障您的账户安全喵。
					</p>
				</div>

				<form
					onSubmit={(e) => {
						e.preventDefault();
						e.stopPropagation();
						void form.handleSubmit();
					}}
					className="flex flex-col gap-3"
				>
					<form.Field name="currentPassword">
						{(field) => (
							<Field orientation="vertical">
								<FieldLabel>
									<FieldTitle>当前密码</FieldTitle>
								</FieldLabel>
								<FieldContent>
									<InputGroup>
										<InputGroupInput
											type={showCurrentPassword ? "text" : "password"}
											placeholder="请输入当前密码"
											autoComplete="current-password"
											value={field.state.value}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											onClick={() =>
												setShowCurrentPassword(!showCurrentPassword)
											}
											aria-label={showCurrentPassword ? "隐藏密码" : "显示密码"}
										>
											{showCurrentPassword ? (
												<EyeOff className="size-3.5" />
											) : (
												<Eye className="size-3.5" />
											)}
										</Button>
									</InputGroup>
									<FieldError errors={field.state.meta.errors} />
								</FieldContent>
							</Field>
						)}
					</form.Field>

					<form.Field name="newPassword">
						{(field) => (
							<Field orientation="vertical">
								<FieldLabel>
									<FieldTitle>新密码</FieldTitle>
								</FieldLabel>
								<FieldContent>
									<InputGroup>
										<InputGroupInput
											type={showNewPassword ? "text" : "password"}
											placeholder="请输入新密码"
											autoComplete="new-password"
											value={field.state.value}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											onClick={() => setShowNewPassword(!showNewPassword)}
											aria-label={showNewPassword ? "隐藏密码" : "显示密码"}
										>
											{showNewPassword ? (
												<EyeOff className="size-3.5" />
											) : (
												<Eye className="size-3.5" />
											)}
										</Button>
									</InputGroup>
									<FieldError errors={field.state.meta.errors} />
								</FieldContent>
							</Field>
						)}
					</form.Field>

					<form.Field name="confirmPassword">
						{(field) => (
							<Field orientation="vertical">
								<FieldLabel>
									<FieldTitle>再次输入新密码</FieldTitle>
								</FieldLabel>
								<FieldContent>
									<InputGroup>
										<InputGroupInput
											type={showConfirmPassword ? "text" : "password"}
											placeholder="请再次输入新密码"
											autoComplete="new-password"
											value={field.state.value}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
										/>
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											onClick={() =>
												setShowConfirmPassword(!showConfirmPassword)
											}
											aria-label={showConfirmPassword ? "隐藏密码" : "显示密码"}
										>
											{showConfirmPassword ? (
												<EyeOff className="size-3.5" />
											) : (
												<Eye className="size-3.5" />
											)}
										</Button>
									</InputGroup>
									<FieldError errors={field.state.meta.errors} />
								</FieldContent>
							</Field>
						)}
					</form.Field>

					<form.Subscribe
						selector={(state) => ({
							canSubmit: state.canSubmit,
							isSubmitting: state.isSubmitting,
						})}
					>
						{({ canSubmit, isSubmitting }) => (
							<Button
								type="submit"
								className="w-full"
								disabled={!canSubmit || isSubmitting}
							>
								{isSubmitting ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" />
										修改中...
									</>
								) : (
									"修改密码"
								)}
							</Button>
						)}
					</form.Subscribe>
				</form>
			</div>
		</div>
	);
}
