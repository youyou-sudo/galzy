import { betterAuth } from '@api/modules/auth'
import { Game } from '@api/modules/games/service'
import { TopicService } from '@api/modules/topics/service'
import { Elysia } from 'elysia'
import { UsersModel } from './model'
import { UserService } from './service'

export const users = new Elysia({ prefix: '/users' })
  .use(betterAuth)
  .get('/admin', async ({ query }) => await UserService.adminList(query), {
    isAdmin: true,
    query: UsersModel.adminList,
  })
  .get(
    '/me/preferences',
    async ({ user }) => await UserService.getPreferences(user.id),
    {
      auth: true,
    },
  )
  .patch(
    '/me/preferences',
    async ({ body, user }) =>
      await UserService.updatePreferences(user.id, body),
    {
      auth: true,
      body: UsersModel.updatePreferencesBody,
    },
  )
  .get(
    '/:userId/profile',
    async ({ params }) => await UserService.getPublicProfile(params.userId),
    {
      params: UsersModel.userIdParams,
    },
  )
  .get(
    '/:userId/likes',
    async ({ params, query }) =>
      await TopicService.getLikes(
        { page: query.page, limit: query.limit },
        params.userId,
      ),
    {
      params: UsersModel.userIdParams,
      query: UsersModel.publicListQuery,
    },
  )
  .get(
    '/:userId/favorites/topics',
    async ({ params, query }) =>
      await TopicService.getFavorites(
        { page: query.page, limit: query.limit },
        params.userId,
      ),
    {
      params: UsersModel.userIdParams,
      query: UsersModel.publicListQuery,
    },
  )
  .get(
    '/:userId/favorites/game-folders',
    async ({ params }) =>
      await Game.GetFavoriteFolders(params.userId, { ensureDefault: false }),
    {
      params: UsersModel.userIdParams,
    },
  )
  .get(
    '/:userId/favorites/games',
    async ({ params, query }) =>
      await Game.GetFavorites(
        { page: query.page, limit: query.limit, folderId: query.folderId },
        params.userId,
      ),
    {
      params: UsersModel.userIdParams,
      query: UsersModel.publicGamesQuery,
    },
  )
