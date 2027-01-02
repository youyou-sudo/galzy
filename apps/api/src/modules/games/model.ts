import { t } from 'elysia'

export namespace GameModel {
  export const gameList = t.Object({
    pageSize: t.Number({ minimum: 1 }),
    pageIndex: t.Number({ minimum: 0 }),
    sortBy: t.Optional(
      t.UnionEnum(['id', 'released', 'downloads', 'views'], {
        default: 'id',
      }),
    ),
    order: t.Optional(t.UnionEnum(['asc', 'desc'], { default: 'desc' })),
  })
  export const infoId = t.Object({
    id: t.String({ minLength: 1 }),
  })
  export const gameTimeNumberGet = t.Object({
    id: t.String({ minLength: 1 }),
    time: t.Optional(t.String()),
  })
  export const openListFiles = t.Object({
    id: t.String({ minLength: 1 }),
  })
  /**
   * 管理员刷新文件列表：实时重建该作品的文件树并返回。
   * 与 openListFiles 同一个 id 语义（/kgX 与 /vNNN 都接受）。
   */
  export const openListFilesRefresh = t.Object({
    id: t.String({ minLength: 1 }),
  })
  export const dataFiltering = t.Object({
    vid: t.Optional(t.Union([t.Number(), t.Null()])),
    otherId: t.Optional(t.Union([t.Number(), t.Null()])),
    query: t.Any(),
    limit: t.Number({ minimum: 1 }),
    page: t.Number({ minimum: 1 }),
  })
  export const vidassociationUpdate = t.Object({
    id: t.Union([t.Number(), t.Null(), t.Undefined()]),
    data: t.Any(),
  })
  export const QuickSearch = t.Object({
    q: t.String({ minLength: 1 }),
    limit: t.Optional(t.Number({ default: 20, minimum: 1, maximum: 50 })),
  })
  export const favoriteToggle = t.Object({
    id: t.String({ minLength: 1 }),
    folderIds: t.Optional(t.Array(t.Number({ minimum: 1 }))),
  })
  export const favoriteFolderCreate = t.Object({
    name: t.String({ minLength: 1, maxLength: 60 }),
  })
  export const favoriteFolderParams = t.Object({
    folderId: t.Numeric({ minimum: 1 }),
  })
  export const favoriteFolderRename = t.Object({
    name: t.String({ minLength: 1, maxLength: 60 }),
  })
  export const favoriteFolderRemoveGame = t.Object({
    gameId: t.String({ minLength: 1 }),
    folderId: t.Number({ minimum: 1 }),
  })
  export const favoritesList = t.Object({
    page: t.Optional(t.Number({ minimum: 1, default: 1 })),
    limit: t.Optional(t.Number({ minimum: 1, maximum: 50, default: 12 })),
    folderId: t.Optional(t.Number({ minimum: 1 })),
  })
  export type TreeNode = {
    id: string
    name: string
    type: 'folder' | 'file'
    size?: string
    format?: string
    volumes?: boolean
    children?: TreeNode[]
    sign?: string
    redame?: string
  }
  export type OpenListFiles = typeof openListFiles.static
  export type openListFilesRefresh = typeof openListFilesRefresh.static
  export type infoId = typeof infoId.static
  export type gameList = typeof gameList.static
  export type dataFiltering = typeof dataFiltering.static
  export type vidassociationUpdate = typeof vidassociationUpdate.static
  export type gameTimeNumberGet = typeof gameTimeNumberGet.static
  export type favoriteToggle = typeof favoriteToggle.static
  export type favoriteFolderCreate = typeof favoriteFolderCreate.static
  export type favoriteFolderParams = typeof favoriteFolderParams.static
  export type favoriteFolderRename = typeof favoriteFolderRename.static
  export type favoriteFolderRemoveGame = typeof favoriteFolderRemoveGame.static
  export type favoritesList = typeof favoritesList.static
}
