import { betterAuth } from '@api/modules/auth'
import { auth } from '@api/modules/auth/service'
import { Elysia } from 'elysia'
import { GameModel } from './model'
import { Game } from './service'

export const game = new Elysia({ prefix: '/games' })
  // 只有 openlistfiles/refresh 需要管理员身份；betterAuth 有 name 去重，
  // 这里再 use 一次不会重复注册 CORS/onRequest（与 modules/tasks 同一写法）。
  .use(betterAuth)
  .get(
    '/',
    async ({ query: { id } }) => {
      return await Game.InfoGet({ id })
    },
    {
      query: GameModel.infoId,
    },
  )
  .get('/count', async () => {
    return await Game.Count()
  })
  .get(
    '/gamelist',
    async ({ query: { pageIndex, pageSize, sortBy, order } }) => {
      return await Game.List({
        pageIndex,
        pageSize,
        sortBy,
        order,
      })
    },
    {
      query: GameModel.gameList,
    },
  )
  .get(
    '/search',
    async ({ query: { pageIndex, pageSize } }) => {
      return await Game.List({
        pageIndex: pageIndex,
        pageSize: pageSize,
      })
    },
    { query: GameModel.gameList },
  )
  .get(
    '/openlistfiles',
    async ({ query: { id } }) => {
      const res = await Game.OpenListFiles({ id })
      return res
    },
    {
      query: GameModel.openListFiles,
    },
  )
  /**
   * 管理员刷新文件列表：文件树已不缓存，这里实时重建并返回最新文件树
   * （前端直接 setQueryData，无需再发一次 GET）。
   */
  .post(
    '/openlistfiles/refresh',
    async ({ body }) => {
      return await Game.RefreshOpenListFiles(body)
    },
    {
      isAdmin: true,
      body: GameModel.openListFilesRefresh,
    },
  )
  .get('/datafilteringstats', async () => {
    return await Game.DataFilteringStats()
  })
  .get(
    '/datafiltering',
    async ({ query: { vid, otherId, query, limit, page } }) => {
      const data = await Game.DataFiltering({
        vid,
        otherId,
        query,
        limit,
        page,
      })
      return data
    },
    {
      query: GameModel.dataFiltering,
    },
  )
  .get(
    '/vidassociation',
    async ({ query: { id } }) => {
      const data = await Game.VidassociationGet({
        id,
      })
      return data
    },
    {
      query: GameModel.infoId,
    },
  )
  .post(
    '/vidassociationupdate',
    async ({ body: { id, data } }) => {
      return await Game.vidassociationUpdate({
        id,
        data,
      })
    },
    {
      body: GameModel.vidassociationUpdate,
    },
  )
  .post('/vidassociationCreate', async () => {
    return await Game.vidassociationCreate()
  })
  .get(
    '/gameTimeNumberGet',
    async ({ query: { id, time } }) => {
      return await Game.gameTimeNumberGet({ id, time })
    },
    { query: GameModel.gameTimeNumberGet },
  )
  .get(
    '/quick-search',
    async ({ query }) => {
      return await Game.quickSearch(query as any)
    },
    { query: GameModel.QuickSearch },
  )
  .get(
    '/relations',
    async ({ query: { id } }) => {
      return await Game.Relations({ id })
    },
    { query: GameModel.infoId },
  )
  .get(
    '/screenshots',
    async ({ query: { id } }) => {
      return await Game.Screenshots({ id })
    },
    { query: GameModel.infoId },
  )
  .get(
    '/favorite-status',
    async ({ query: { id }, request }) => {
      const session = await auth.api.getSession({ headers: request.headers })
      return await Game.FavoriteStatus({ id }, session?.user?.id)
    },
    { query: GameModel.infoId },
  )
  .get(
    '/favorite-folders',
    async ({ user }) => {
      return await Game.GetFavoriteFolders(user.id)
    },
    {
      auth: true,
    },
  )
  .post(
    '/favorite-folders',
    async ({ body, user }) => {
      return await Game.CreateFavoriteFolder(body, user.id)
    },
    {
      auth: true,
      body: GameModel.favoriteFolderCreate,
    },
  )
  .patch(
    '/favorite-folders/:folderId',
    async ({ params, body, user }) => {
      return await Game.RenameFavoriteFolder(params.folderId, body, user.id)
    },
    {
      auth: true,
      params: GameModel.favoriteFolderParams,
      body: GameModel.favoriteFolderRename,
    },
  )
  .delete(
    '/favorite-folders/:folderId',
    async ({ params, user }) => {
      return await Game.DeleteFavoriteFolder(params.folderId, user.id)
    },
    {
      auth: true,
      params: GameModel.favoriteFolderParams,
    },
  )
  .post(
    '/favorite',
    async ({ body, user }) => {
      return await Game.ToggleFavorite(body, user.id)
    },
    {
      auth: true,
      body: GameModel.favoriteToggle,
    },
  )
  .post(
    '/favorite/remove',
    async ({ body, user }) => {
      return await Game.RemoveGameFromFolder(body, user.id)
    },
    {
      auth: true,
      body: GameModel.favoriteFolderRemoveGame,
    },
  )
  .get(
    '/favorites',
    async ({ query, user }) => {
      return await Game.GetFavorites(query, user.id)
    },
    {
      auth: true,
      query: GameModel.favoritesList,
    },
  )
