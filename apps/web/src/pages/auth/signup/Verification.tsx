import { useMutation, useQueryClient } from "@tanstack/react-query";
import { defineRoute } from "@teyik0/furin";
import { BrandMark } from "@web/components/auth/brand-mark";
import { Button, buttonVariants } from "@web/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@web/components/ui/card";
import { Field, FieldLabel } from "@web/components/ui/field";
import {
	InputOTP,
	InputOTPGroup,
	InputOTPSeparator,
	InputOTPSlot,
} from "@web/components/ui/input-otp";
import { Link, useNavigate } from "@web/lib/nav";
import { seoMeta } from "@web/lib/seo";
import { cn } from "@web/lib/utils";
import { seedVerification } from "@web/server/auth/auth.functions";
import { authClient } from "@web/server/auth/auth-client";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import * as z from "zod/mini";

export const validateSearchSchema = z.object({
	email: z.email(),
	return_to: z.optional(z.string()),
});

export const route = defineRoute("/auth/signup/Verification")
	.config({ mode: "ssr", query: validateSearchSchema })
	.loader(async ({ query }) => ({
		// 邮箱统一归一化，和 API 侧保持一致（trim + 小写）
		seedS: await seedVerification({
			data: { email: normalizeEmail(query.email) },
		}),
	}))
	.head(() =>
		seoMeta({
			title: "邮箱验证 | GalZY - Galgame 资源站",
			noindex: true,
		}),
	)
	.page(({ seedS, query }) => (
		<VerificationPage seedS={seedS} search={query} />
	));

type VerificationSearch = z.infer<typeof validateSearchSchema>;

function normalizeEmail(email: string) {
	return email.trim().toLowerCase();
}

/**
 * 取 BFF 透传的 better-auth 客户端错误里的机器码。
 *
 * loader 数据走 seroval 序列化，`code` / `message` 都是 Error 的自有属性，
 * 会被一并带过来；类型上 `BetterFetchError` 没声明 `code`，这里按 unknown 读。
 */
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

function VerificationPage({
	seedS,
	search,
}: {
	seedS: Awaited<ReturnType<typeof seedVerification>>;
	search: VerificationSearch;
}) {
	const email = normalizeEmail(search.email);
	const { return_to } = search;
	const [value, setValue] = useState("");
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	const seedError = seedS?.error;
	// loader 里的 seed 失败时不能说「验证码已发送」——用户会拿着上一个
	// 邮箱 / 上一次请求留下的错误提示去填一个根本没发出的验证码。
	const seedFailed = Boolean(seedError);
	// 已注册且已验证的邮箱后端会拒发（EMAIL_ALREADY_REGISTERED），此时正确出口是登录。
	const alreadyRegistered =
		errorCodeOf(seedError) === "EMAIL_ALREADY_REGISTERED" ||
		errorMessageOf(seedError).includes("喵喵认识你喵");

	const seedVerificationEmail = useMutation({
		mutationFn: async () => {
			await authClient.emailopt.seedverificationemail({
				email,
				type: "email-verification",
				fetchOptions: {
					onSuccess: () => {
						toast.success("验证码已发送喵～");
					},
					onError: (ctx) => {
						toast.error(ctx.error.message);
					},
				},
			});
		},
	});

	const verify = useMutation({
		mutationFn: async () => {
			await authClient.emailopt.emailverificationtop({
				email,
				otp: value,
				type: "email-verification",
				fetchOptions: {
					onSuccess: () => {
						queryClient.invalidateQueries({
							queryKey: ["auth"],
						});
						toast.success("验证成功，正在跳转喵～");
						navigate({ to: return_to || "/auth/login" });
					},
					onError: (ctx) => {
						toast.error(ctx.error.message);
					},
				},
			});
		},
	});

	useEffect(() => {
		if (seedS?.error) {
			const message = errorMessageOf(seedS.error);
			if (message) toast.error(message, { id: "seed-verification-error" });
		}
	}, [seedS?.error]);

	return (
		<div className="py-6 mx-auto w-full max-w-md">
			<Card className="w-full">
				<CardHeader className="gap-2 items-center text-center">
					<BrandMark />
					<CardTitle className="text-2xl font-semibold tracking-tight">
						{alreadyRegistered ? "邮箱已验证" : "验证邮箱"}
					</CardTitle>
					<CardDescription className="text-sm">
						{alreadyRegistered ? (
							"这个邮箱已经注册过并且验证过了喵，直接去登录吧～"
						) : seedFailed ? (
							"验证码没有发送成功喵，可以点「重新发送」再试一次，或返回登录/注册～"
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

				<CardContent className="flex flex-col gap-3">
					<Field>
						<div className="flex gap-2 justify-between items-center">
							<FieldLabel htmlFor="otp-verification">验证码</FieldLabel>
							<Button
								variant="outline"
								size="sm"
								disabled={seedVerificationEmail.isPending}
								onClick={() => seedVerificationEmail.mutate()}
							>
								<RefreshCwIcon
									className={
										seedVerificationEmail.isPending ? "animate-spin" : undefined
									}
									aria-hidden="true"
								/>
								重新发送
							</Button>
						</div>

						<InputOTP
							maxLength={6}
							id="otp-verification"
							required
							value={value}
							onChange={setValue}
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
					</Field>
				</CardContent>

				<CardFooter className="flex-col gap-3 items-stretch">
					{alreadyRegistered ? (
						<Link
							to="/auth/login"
							search={{ email }}
							className={cn(buttonVariants({ size: "lg" }), "w-full")}
						>
							去登录
						</Link>
					) : (
						<Button
							type="submit"
							size="lg"
							className="w-full"
							disabled={verify.isPending}
							onClick={() => verify.mutate()}
						>
							{verify.isPending && (
								<RefreshCwIcon className="animate-spin" aria-hidden="true" />
							)}
							验证
						</Button>
					)}
					<p className="text-xs text-center text-muted-foreground">
						填错邮箱了？{" "}
						<Link
							to="/auth/signup"
							className="font-medium text-primary transition-colors hover:text-primary/80"
						>
							重新注册
						</Link>
					</p>
				</CardFooter>
			</Card>
		</div>
	);
}
