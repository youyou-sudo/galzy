import { getKvTime, setKv } from '@api/libs'
import { emailServer } from '@api/libs/seedMail'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'

const otpTypes = ['sign-in', 'email-verification', 'reset-password'] as const

const otpTypeSchema = z.enum(otpTypes)

type OtpType = (typeof otpTypes)[number]

const MAIL_FROM = '紫缘社 <verify@outbound.galzy.moe>'

const otpMail = (type: OtpType, otp: string) => {
  switch (type) {
    case 'email-verification':
      return {
        subject: '紫缘社注册验证码喵～',
        text: `您的验证码是 ${otp} 喵～，有效期 5 分钟喵，请不要告诉别人喵～`,
      }
    case 'reset-password':
      return {
        subject: '紫缘社找回密码验证码喵～',
        text: `您正在重置密码喵～，验证码是 ${otp} 喵～，有效期 5 分钟喵，请不要告诉别人喵～`,
      }
    case 'sign-in':
      return {
        subject: '紫缘社登录验证码喵～',
        text: `您的登录验证码是 ${otp} 喵～，有效期 5 分钟喵，请不要告诉别人喵～`,
      }
  }
}

const normalizeEmail = (email: string) => email.trim().toLowerCase()

export const emailOtpPlugin = () =>
  ({
    id: 'emailOtpPlugin',
    endpoints: {
      seedVerificationEmail: createAuthEndpoint(
        '/emailopt/seedverificationemail',
        {
          method: 'POST',
          body: z.object({
            email: z.email(),
            type: otpTypeSchema,
          }),
        },
        async (ctx) => {
          const email = normalizeEmail(ctx.body.email)
          const { type } = ctx.body
          const kvKey = `galzy:auth:emailOtp:${type}:${email}`
          const ttl = await getKvTime(kvKey)
          if (ttl && ttl > 0) {
            throw new APIError('TOO_MANY_REQUESTS', {
              message: `主…主人手指快受不了啦，让喵休息 ${ttl}s`,
            })
          }

          // 先校验再产生任何副作用（验证码行 / 冷却 KV），避免失败后
          // 残留一条验证码和 60s 冷却把用户锁在门外。
          const user = await ctx.context.internalAdapter.findUserByEmail(email)

          // 注意：code 不能用 USER_ALREADY_EXISTS / USER_NOT_FOUND 这类 Better Auth
          // 内置错误码——better-auth-localization 会按 code 把 message 覆写成
          // 「此用户已存在」之类的通用文案，把这里的自定义提示吃掉。
          if (type === 'email-verification') {
            if (user?.user.emailVerified) {
              throw new APIError('BAD_REQUEST', {
                message: '喵喵认识你喵，你可以去登录本喵～',
                code: 'EMAIL_ALREADY_REGISTERED',
              })
            }
            if (!user) {
              throw new APIError('BAD_REQUEST', {
                message: '这个邮箱还没有注册喵～，请先注册',
                code: 'EMAIL_NOT_REGISTERED',
              })
            }
          } else if (type === 'reset-password') {
            if (!user) {
              throw new APIError('BAD_REQUEST', {
                message: '这个邮箱还没有注册喵～，先去注册吧',
                code: 'EMAIL_NOT_REGISTERED',
              })
            }
          } else if (!user) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }

          const otp = Math.floor(100000 + Math.random() * 900000).toString()

          await ctx.context.internalAdapter.deleteVerificationByIdentifier(
            kvKey,
          )

          await ctx.context.internalAdapter.createVerificationValue({
            identifier: kvKey,
            value: String(otp),
            expiresAt: new Date(Date.now() + 300 * 1000),
          })

          const { subject, text } = otpMail(type, otp)
          // 发送邮件
          await emailServer.send({
            from: MAIL_FROM,
            to: email,
            subject,
            text,
          })

          // 冷却只在发送成功后写入：发送失败不该把用户锁 60s
          await setKv(kvKey, '1', 60)

          return ctx.json({ success: true })
        },
      ),
      checkEmail: createAuthEndpoint(
        '/emailopt/checkemail',
        {
          method: 'POST',
          body: z.object({
            email: z.email(),
          }),
        },
        async (ctx) => {
          const email = normalizeEmail(ctx.body.email)
          const user = await ctx.context.internalAdapter.findUserByEmail(email)

          return ctx.json({
            exists: Boolean(user),
            emailVerified: Boolean(user?.user.emailVerified),
          })
        },
      ),
      resetPassword: createAuthEndpoint(
        '/emailopt/resetpassword',
        {
          method: 'POST',
          body: z.object({
            email: z.email(),
            otp: z.string(),
            newPassword: z.string(),
          }),
        },
        async (ctx) => {
          const email = normalizeEmail(ctx.body.email)
          const { otp, newPassword } = ctx.body
          const kvKey = `galzy:auth:emailOtp:reset-password:${email}`

          const isValid =
            await ctx.context.internalAdapter.findVerificationValue(kvKey)

          if (!isValid || isValid?.value !== otp) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }
          if (isValid?.expiresAt < new Date()) {
            await ctx.context.internalAdapter.deleteVerificationByIdentifier(
              kvKey,
            )
            throw new APIError('BAD_REQUEST', {
              message: '验证码过期了喵～',
            })
          }

          const { minPasswordLength, maxPasswordLength } =
            ctx.context.password.config

          if (newPassword.length < minPasswordLength) {
            throw new APIError('BAD_REQUEST', {
              message: `密码至少需要 ${minPasswordLength} 个字符喵～`,
            })
          }
          if (newPassword.length > maxPasswordLength) {
            throw new APIError('BAD_REQUEST', {
              message: '密码太长了喵～',
            })
          }

          const user = await ctx.context.internalAdapter.findUserByEmail(email)
          if (!user) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }

          const hash = await ctx.context.password.hash(newPassword)

          // 先消费验证码，失败即中止，避免并发下重复改写密码
          const consumed =
            await ctx.context.internalAdapter.consumeVerificationValue(kvKey)
          if (!consumed) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }

          const credentialAccount =
            await ctx.context.internalAdapter.findCredentialAccount(
              user.user.id,
            )
          if (credentialAccount) {
            await ctx.context.internalAdapter.updatePassword(user.user.id, hash)
          } else {
            // OAuth-only 账号：补一个 credential 账号（同 better-auth 自己的
            // resetCredentialPassword 实现）
            await ctx.context.internalAdapter.createAccount({
              userId: user.user.id,
              providerId: 'credential',
              accountId: user.user.id,
              password: hash,
            })
          }

          if (!user.user.emailVerified) {
            // 能收到验证码即证明邮箱归属
            await ctx.context.internalAdapter.updateUser(user.user.id, {
              emailVerified: true,
            })
          }

          // 改密后踢掉所有旧会话
          await ctx.context.internalAdapter.deleteUserSessions(user.user.id)

          return ctx.json({ success: true })
        },
      ),
      verificationEmail: createAuthEndpoint(
        '/emailopt/emailverificationtop',
        {
          method: 'POST',
          body: z.object({
            email: z.email(),
            type: otpTypeSchema,
            otp: z.string(),
          }),
        },
        async (ctx) => {
          const email = normalizeEmail(ctx.body.email)
          const { type, otp } = ctx.body

          const kvKey = `galzy:auth:emailOtp:${type}:${email}`

          const isValid =
            await ctx.context.internalAdapter.findVerificationValue(kvKey)

          if (!isValid || isValid?.value !== otp) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }
          if (isValid?.expiresAt < new Date()) {
            await ctx.context.internalAdapter.deleteVerificationByIdentifier(
              kvKey,
            )
            throw new APIError('BAD_REQUEST', {
              message: '验证码过期了喵～',
            })
          }

          const user = await ctx.context.internalAdapter.findUserByEmail(email)
          if (!user) {
            throw new APIError('BAD_REQUEST', {
              message: '验证码不太对喵～',
            })
          }

          await ctx.context.internalAdapter.consumeVerificationValue(kvKey)
          const updatedUser = await ctx.context.internalAdapter.updateUser(
            user.user.id,
            {
              email,
              emailVerified: true,
            },
          )
          await ctx.context.options.emailVerification?.afterEmailVerification?.(
            updatedUser,
            ctx.request,
          )
          const session = await ctx.context.internalAdapter.createSession(
            updatedUser.id,
          )
          await setSessionCookie(ctx, {
            session,
            user: updatedUser,
          })
          return ctx.json({
            status: true,
            token: session.token,
            user: updatedUser,
          })
        },
      ),
    },
  }) satisfies BetterAuthPlugin
