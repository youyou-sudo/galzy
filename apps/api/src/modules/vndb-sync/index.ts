import { QUEUE } from '@api/libs/queue'
import { betterAuth } from '@api/modules/auth'
import { CronService } from '@api/modules/cron/service'
import { enqueue } from '@api/modules/tasks/service'
import { Elysia, t } from 'elysia'
import { VndbSync } from './service'

export const vndbSync = new Elysia({ prefix: '/vndb-sync' })
  .use(betterAuth)
  .get(
    '/progress',
    async () => {
      return await VndbSync.getProgressForUi()
    },
    { isAdmin: true },
  )
  .get(
    '/cloudreve',
    async () => {
      return await VndbSync.cloudreveSyncStatus()
    },
    { isAdmin: true },
  )
  .post(
    '/cloudreve/sync',
    async () => {
      // 同步本身约数秒（搜索+upsert），等待结果返回，让管理页能感知"锁被占用/失败"
      const result = await CronService.cloudreveSyncScript()
      return (
        result ?? {
          ok: false,
          message: '已有 Cloudreve 同步正在运行，请稍后再试',
        }
      )
    },
    { isAdmin: true },
  )
  .post(
    '/cloudreve/check',
    async () => {
      return await CronService.cloudreveSyncCheck()
    },
    { isAdmin: true },
  )
  .post(
    '/cloudreve/manual',
    async ({ body }) => {
      // 只抓管理员指定的 ID：按分类精确搜目录名，写入走与全量同步同一套逻辑
      return await CronService.cloudreveManualSync(body)
    },
    {
      isAdmin: true,
      body: t.Object({
        category: t.Union([t.Literal('vndb'), t.Literal('kungal')]),
        // 多个 ID 用逗号 / 空格 / 顿号分隔，服务端再归一
        ids: t.String({ minLength: 1, maxLength: 2000 }),
      }),
    },
  )
  .post(
    '/full',
    async () => {
      const jobId = await enqueue(QUEUE.vndbSync, { type: 'vndb-full' })
      return { ok: true, message: '全量同步已入队', jobId }
    },
    { isAdmin: true },
  )
  .post(
    '/delta',
    async () => {
      const jobId = await enqueue(QUEUE.vndbSync, { type: 'vndb-delta' })
      return { ok: true, message: '增量同步已入队', jobId }
    },
    { isAdmin: true },
  )
  .post(
    '/producers',
    async () => {
      const jobId = await enqueue(QUEUE.vndbSync, { type: 'vndb-producers' })
      return { ok: true, message: '开发者同步已入队', jobId }
    },
    { isAdmin: true },
  )
  .post(
    '/tag-hierarchy',
    async () => {
      // 层级只能从官方 dump 取，独立入口便于修正层级而不必重跑全量
      const result = await VndbSync.syncTagHierarchy()
      return { ok: true, ...result, message: '标签层级同步完成' }
    },
    { isAdmin: true },
  )
