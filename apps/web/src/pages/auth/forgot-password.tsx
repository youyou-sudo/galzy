import { useForm } from "@tanstack/react-form";
import { defineRoute } from "@teyik0/furin";
import { BrandMark } from "@web/components/auth/brand-mark";
import { Button } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldTitle,
} from "@web/components/ui/field";
import { Input } from "@web/components/ui/input";
import { InputGroup, InputGroupInput } from "@web/components/ui/input-group";
import {
	InputOTP,
	InputOTPGroup,
	InputOTPSeparator,
	InputOTPSlot,
} from "@web/components/ui/input-otp";
import { Link, redirect, useNavigate } from "@web/lib/nav";
import { seoMeta } from "@web/lib/seo";
import { getSession } from "@web/server/auth/auth.functions";
import { authClient } from "@web/server/auth/auth-client";
import {
	Eye,
	EyeOff,
	KeyRound,
	Loader2,
	LogIn,
	Mail,
	RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

const forgotPasswordSearchSchema = z.object({
	/** 从登录页「忘记密码？」跳过来时带上的邮箱，省得再敲一遍 */
	email: z.optional(z.string()),
});

const emailSchema = z.object({
	email: z
		.string()
		.check(z.minLength(1, "请输入邮箱地址"), z.email("请输入有效的邮箱地址")),
});

const resetSchema = z
	.object({
		otp: z
			.string()
			.check(
				z.refine((value) => /^\d{6}$/.test(value), "请输入 6 位数字验证码"),
			),
		newPassword: z.string().check(z.minLength(8, "密码至少需要 8 个字符")),
		confirmPassword: z.string().check(z.minLength(1, "请再次输入新密码")),
	})
	.check(
		z.refine((data) => data.newPassword === data.confirmPassword, {
			message: "两次输入的密码不一致",
			path: ["confirmPassword"],
		}),
	);

type ForgotPasswordSearch = z.infer<typeof forgotPasswordSearchSchema>;

/** 同一个卡片里两步走：先填邮箱收验证码，再验证并重置密码。 */
type Step = "email" | "reset";

export const route = defineRoute("/auth/forgot-password")
	.config({ mode: "ssr", query: forgotPasswordSearchSchema })
	.loader(async () => {
		const auth = await getSession();
		if (auth) {
			throw redirect({ to: "/" });
		}
		return {};
	})
	.head(() =>
		seoMeta({
			title: "找回密码 | GalZY - Galgame 资源站",
			noindex: true,
		}),
	)
	.page(({ query }) => <ForgotPasswordPage search={query} />);

function ForgotPasswordPage({ search }: { search: ForgotPasswordSearch }) {
	const navigate = useNavigate();
	const [step, setStep] = useState<Step>("email");
	/** 验证码发往的邮箱（已归一化，与后端一致） */
	const [email, setEmail] = useState((search.email ?? "").trim().toLowerCase());
	const [resending, setResending] = useState(false);
	const [showNewPassword, setShowNewPassword] = useState(false);
	const [showConfirmPassword, setShowConfirmPassword] = useState(false);

	const resetForm = useForm({
		defaultValues: {
			otp: "",
			newPassword: "",
			confirmPassword: "",
		},
		validators: {
			onChange: resetSchema,
		},
		onSubmit: async ({ value }) => {
			const { error } = await authClient.emailopt.resetpassword({
				email,
				otp: value.otp,
				newPassword: value.newPassword,
			});
			if (error) {
				toast.error(error.message || "重置失败，请稍后重试喵～");
				return;
			}
			toast.success("密码重置成功喵～请使用新密码登录");
			navigate({ to: "/auth/login", search: { email } });
		},
	});

	const emailForm = useForm({
		defaultValues: {
			email: search.email ?? "",
		},
		validators: {
			onChange: emailSchema,
		},
		onSubmit: async ({ value }) => {
			const target = value.email.trim().toLowerCase();
			const { error } = await authClient.emailopt.seedverificationemail({
				email: target,
				type: "reset-password",
			});
			if (error) {
				toast.error(error.message || "发送失败，请稍后重试喵～");
				return;
			}
			toast.success("验证码已发送喵～，请查收邮箱");
			setEmail(target);
			resetForm.setFieldValue("otp", "");
			resetForm.setFieldValue("newPassword", "");
			resetForm.setFieldValue("confirmPassword", "");
			setStep("reset");
		},
	});

	const handleResend = async () => {
		if (!email) return;
		setResending(true);
		try {
			const { error } = await authClient.emailopt.seedverificationemail({
				email,
				type: "reset-password",
			});
			if (error) {
				toast.error(error.message || "发送失败，请稍后重试喵～");
				return;
			}
			toast.success("验证码已重新发送喵～，请查收邮箱");
		} catch {
			toast.error("发送失败，请稍后重试喵～");
		} finally {
			setResending(false);
		}
	};

	return (
		<div className="py-6 mx-auto w-full max-w-md">
			<Card className="w-full">
				<CardHeader className="gap-2 items-center text-center">
					<BrandMark />
					<CardTitle className="text-2xl font-semibold tracking-tight">
						找回密码
					</CardTitle>
					<CardDescription className="text-sm">
						{step === "email" ? (
							"输入注册邮箱喵，我们会把验证码寄过去"
						) : (
							<>
								验证码已发送到{" "}
								<span className="font-medium break-all text-foreground">
									{email}
								</span>
								，没收到的话翻一下垃圾邮箱喵～
							</>
						)}
					</CardDescription>
				</CardHeader>

				<CardContent>
					{step === "email" ? (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								e.stopPropagation();
								void emailForm.handleSubmit();
							}}
							className="flex flex-col gap-4"
						>
							<emailForm.Field name="email">
								{(field) => (
									<Field orientation="vertical">
										<FieldLabel>
											<FieldTitle className="flex gap-1.5 items-center">
												<Mail className="size-3.5" />
												邮箱
											</FieldTitle>
										</FieldLabel>
										<FieldContent>
											<Input
												type="email"
												placeholder="user@example.com"
												autoComplete="email"
												value={field.state.value}
												onChange={(e) => field.handleChange(e.target.value)}
												onBlur={field.handleBlur}
												aria-invalid={
													field.state.meta.isTouched &&
													field.state.meta.errors.length > 0
												}
											/>
											<FieldDescription className="text-xs">
												请输入您的注册邮箱
											</FieldDescription>
											<FieldError
												className="text-xs"
												errors={field.state.meta.errors}
											/>
										</FieldContent>
									</Field>
								)}
							</emailForm.Field>

							<emailForm.Subscribe selector={(state) => state.isSubmitting}>
								{(isSubmitting) => (
									<Button
										type="submit"
										size="lg"
										className="w-full"
										disabled={isSubmitting}
									>
										{isSubmitting ? (
											<>
												<Loader2 className="size-4 animate-spin" />
												发送中...
											</>
										) : (
											"发送验证码"
										)}
									</Button>
								)}
							</emailForm.Subscribe>
						</form>
					) : (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								e.stopPropagation();
								void resetForm.handleSubmit();
							}}
							className="flex flex-col gap-4"
						>
							<resetForm.Field name="otp">
								{(field) => (
									<Field>
										<div className="flex gap-2 justify-between items-center">
											<FieldLabel htmlFor="reset-otp">验证码</FieldLabel>
											<div className="flex gap-2 items-center">
												<Button
													type="button"
													variant="ghost"
													size="sm"
													onClick={() => setStep("email")}
												>
													修改邮箱
												</Button>
												<Button
													type="button"
													variant="outline"
													size="sm"
													disabled={resending}
													onClick={() => void handleResend()}
												>
													<RefreshCw
														className={resending ? "animate-spin" : undefined}
														aria-hidden="true"
													/>
													重新发送
												</Button>
											</div>
										</div>

										<InputOTP
											maxLength={6}
											id="reset-otp"
											required
											value={field.state.value}
											onChange={(value) => field.handleChange(value)}
											className="flex justify-center"
										>
											<InputOTPGroup className="*:data-[slot=input-otp-slot]:w-10 *:data-[slot=input-otp-slot]:h-12 *:data-[slot=input-otp-slot]:text-xl sm:*:data-[slot=input-otp-slot]:w-11">
												<InputOTPSlot index={0} />
												<InputOTPSlot index={1} />
												<InputOTPSlot index={2} />
											</InputOTPGroup>

											<InputOTPSeparator className="mx-2" />

											<InputOTPGroup className="*:data-[slot=input-otp-slot]:w-10 *:data-[slot=input-otp-slot]:h-12 *:data-[slot=input-otp-slot]:text-xl sm:*:data-[slot=input-otp-slot]:w-11">
												<InputOTPSlot index={3} />
												<InputOTPSlot index={4} />
												<InputOTPSlot index={5} />
											</InputOTPGroup>
										</InputOTP>
										<FieldError
											className="text-xs"
											errors={field.state.meta.errors}
										/>
									</Field>
								)}
							</resetForm.Field>

							<resetForm.Field name="newPassword">
								{(field) => (
									<Field orientation="vertical">
										<FieldLabel>
											<FieldTitle className="flex gap-1.5 items-center">
												<KeyRound className="size-3.5" />
												新密码
											</FieldTitle>
										</FieldLabel>
										<FieldContent>
											<InputGroup>
												<InputGroupInput
													type={showNewPassword ? "text" : "password"}
													placeholder="至少8个字符"
													autoComplete="new-password"
													value={field.state.value}
													onChange={(e) => field.handleChange(e.target.value)}
													onBlur={field.handleBlur}
													aria-invalid={
														field.state.meta.isTouched &&
														field.state.meta.errors.length > 0
													}
												/>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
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
											<FieldDescription className="text-xs">
												至少8个字符
											</FieldDescription>
											<FieldError
												className="text-xs"
												errors={field.state.meta.errors}
											/>
										</FieldContent>
									</Field>
								)}
							</resetForm.Field>

							<resetForm.Field name="confirmPassword">
								{(field) => (
									<Field orientation="vertical">
										<FieldLabel>
											<FieldTitle className="flex gap-1.5 items-center">
												<LogIn className="size-3.5" />
												再次输入新密码
											</FieldTitle>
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
													aria-invalid={
														field.state.meta.isTouched &&
														field.state.meta.errors.length > 0
													}
												/>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													onClick={() =>
														setShowConfirmPassword(!showConfirmPassword)
													}
													aria-label={
														showConfirmPassword ? "隐藏密码" : "显示密码"
													}
												>
													{showConfirmPassword ? (
														<EyeOff className="size-3.5" />
													) : (
														<Eye className="size-3.5" />
													)}
												</Button>
											</InputGroup>
											<FieldDescription className="text-xs">
												请再次输入新密码以确认
											</FieldDescription>
											<FieldError
												className="text-xs"
												errors={field.state.meta.errors}
											/>
										</FieldContent>
									</Field>
								)}
							</resetForm.Field>

							<resetForm.Subscribe selector={(state) => state.isSubmitting}>
								{(isSubmitting) => (
									<Button
										type="submit"
										size="lg"
										className="w-full"
										disabled={isSubmitting}
									>
										{isSubmitting ? (
											<>
												<Loader2 className="size-4 animate-spin" />
												重置中...
											</>
										) : (
											"重置密码"
										)}
									</Button>
								)}
							</resetForm.Subscribe>
						</form>
					)}
				</CardContent>

				<CardFooter className="flex-col gap-3 items-stretch">
					<p className="text-xs text-center text-muted-foreground">
						想起密码了？{" "}
						<Link
							to="/auth/login"
							search={email ? { email } : undefined}
							className="font-medium text-primary transition-colors hover:text-primary/80"
						>
							返回登录
						</Link>
					</p>
				</CardFooter>
			</Card>
		</div>
	);
}
