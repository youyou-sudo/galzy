import {
  accounts,
  articles,
  db,
  gameFavorites,
  topicFavorites,
  topicLikes,
  userPreferences,
  users,
} from '@api/libs'
import { and, count, desc, eq, ilike, sql } from 'drizzle-orm'
import { status } from 'elysia'
import type { UsersModel } from './model'

/** Better Auth 用 credential 表示「邮箱 + 密码」账号，其余 providerId 都是第三方 OAuth。 */
const EMAIL_PROVIDER_ID = 'credential'

export const UserService = {
  // 管理员专用：邮箱仅在此返回，供后台用户管理/搜索；路由已有 isAdmin 守卫。
  /**
   * 后台用户列表。
   *
   * 搜索 / 封禁状态 / 注册方式都在库里过滤。注册方式不在 galrc_user 上，而是
   * 看 galrc_account：Better Auth 在注册（或首次 OAuth 登录）时才创建账号，
   * 取按 createdAt 最早的那条账号，它的 providerId 就是用户的入口方式；之后
   * 再绑定第三方账号不会改变这个判断。
   */
  async adminList(query: UsersModel.adminList) {
    const limit = Math.min(Math.max(Number(query.limit ?? 15), 1), 100)
    const offset = Math.max(Number(query.offset ?? 0), 0)

    const conditions: ReturnType<typeof eq>[] = []

    const keyword = query.searchValue?.trim()
    if (keyword) {
      const pattern = `%${keyword}%`
      conditions.push(
        query.searchField === 'name'
          ? ilike(users.name, pattern)
          : ilike(users.email, pattern),
      )
    }

    if (query.status === 'banned') conditions.push(eq(users.banned, true))
    if (query.status === 'active') conditions.push(eq(users.banned, false))

    if (query.authMethod) {
      const firstProvider = sql`(SELECT ${accounts.providerId} FROM ${accounts} WHERE ${accounts.userId} = ${users.id} ORDER BY ${accounts.createdAt} ASC LIMIT 1)`
      conditions.push(
        query.authMethod === 'email'
          ? sql`${firstProvider} = ${EMAIL_PROVIDER_ID}`
          : sql`${firstProvider} <> ${EMAIL_PROVIDER_ID}`,
      )
    }

    const where = conditions.length ? and(...conditions) : undefined

    const [rows, totalRow] = await Promise.all([
      db
        .select()
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt))
        .limit(limit)
        .offset(offset),
      db
        .select({ total: count() })
        .from(users)
        .where(where)
        .then((r) => r[0]),
    ])

    return {
      users: rows,
      total: Number(totalRow?.total ?? 0),
      limit,
      offset,
    }
  },

  /** 公开用户资料：仅返回非敏感展示字段（不含邮箱、角色、封禁信息）与喜欢/收藏计数 */
  async getPublicProfile(userId: string) {
    const [user] = await db
      .select({
        id: users.id,
        name: users.name,
        image: users.image,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)

    if (!user) {
      throw status(404, '未找到该用户喵～')
    }

    const [likesRow, topicFavRow, gameFavRow] = await Promise.all([
      db
        .select({ total: count() })
        .from(topicLikes)
        .innerJoin(articles, eq(topicLikes.topicId, articles.id))
        .where(
          and(
            eq(topicLikes.userId, userId),
            eq(articles.type, 'topic'),
            eq(articles.status, 'published'),
          ),
        )
        .then((r) => r[0]),
      db
        .select({ total: count() })
        .from(topicFavorites)
        .innerJoin(articles, eq(topicFavorites.topicId, articles.id))
        .where(
          and(
            eq(topicFavorites.userId, userId),
            eq(articles.type, 'topic'),
            eq(articles.status, 'published'),
          ),
        )
        .then((r) => r[0]),
      db
        .select({
          total: sql<number>`count(DISTINCT ${gameFavorites.gameId})::int`,
        })
        .from(gameFavorites)
        .where(eq(gameFavorites.userId, userId))
        .then((r) => r[0]),
    ])

    return {
      id: user.id,
      name: user.name,
      image: user.image,
      createdAt: user.createdAt ? user.createdAt.toISOString() : null,
      stats: {
        likesCount: Number(likesRow?.total ?? 0),
        topicFavoritesCount: Number(topicFavRow?.total ?? 0),
        gameFavoritesCount: Number(gameFavRow?.total ?? 0),
      },
    }
  },

  /** 获取当前登录用户的个性设置（不存在时返回默认值） */
  async getPreferences(userId: string) {
    const [row] = await db
      .select({
        showR18: userPreferences.showR18,
      })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1)

    return {
      showR18: row?.showR18 ?? false,
    }
  },

  /** 更新当前登录用户的个性设置 */
  async updatePreferences(
    userId: string,
    body: UsersModel.updatePreferencesBody,
  ) {
    const [row] = await db
      .insert(userPreferences)
      .values({
        userId,
        showR18: body.showR18,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          showR18: body.showR18,
          updatedAt: new Date(),
        },
      })
      .returning({
        showR18: userPreferences.showR18,
      })

    return {
      showR18: row?.showR18 ?? body.showR18,
    }
  },
}
