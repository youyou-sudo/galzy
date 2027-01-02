import {
  alistb,
  db,
  forwardTaskLogs,
  images,
  producers,
  releases,
  releasesProducers,
  releasesTitles,
  releasesVn,
  siteConfig,
  sql,
  tags,
  tagsRelations,
  tagsVn,
  vn,
  vnRelationsTable,
  vnScreenshots,
  vnTitles,
  zhtags,
} from '@api/libs'
import { purgeAfterSync } from '@api/libs/cloudflare-cache'
import { MeiliClient } from '@api/libs/meilisearch'
import {
  acquireLockKv,
  isLockHeldKv,
  isRedisEnabled,
  releaseLockKv,
  renewLockKv,
} from '@api/libs/redis'
import {
  dumpIdToTagId,
  idOrFilter,
  VndbClient,
  VndbTagDump,
} from '@api/libs/vndb-api'
import type {
  ProducerResult,
  ReleaseResult,
  TagResult,
  VnResult,
} from '@api/libs/vndb-api/types'
import {
  CLOUDREVE_SYNC_TIME_KEY,
  type CloudreveSyncStats,
} from '@api/modules/cron/lib'
import { CronService } from '@api/modules/cron/service'
import { eq, inArray, isNotNull } from 'drizzle-orm'

const BATCH_SIZE = 100
const VNDB_LOCK_TTL_LONG_MS = 3600_000
const VNDB_LOCK_TTL_DELTA_MS = 600_000
const VNDB_LOCK_TTL_PRODUCERS_MS = 1800_000
const STALE_PROGRESS_MS = 120_000
const VNDB_SYNC_LOCK_KEYS = [
  'vndb-sync-full',
  'vndb-sync-delta',
  'vndb-sync-producers',
] as const

async function withVndbSyncLock(
  lockKey: string,
  ttlMs: number,
  run: () => Promise<void>,
  failureLabel: string,
): Promise<void> {
  const lockVal = crypto.randomUUID()
  if (!(await acquireLockKv(lockKey, lockVal, ttlMs))) {
    const message = `${lockKey} 仍被占用，本轮跳过（可能已有同步在跑）`
    console.log(`⚠️ VNDB ${message}`)
    await VndbSync.addLog('info', message)
    return
  }
  const heartbeat = setInterval(
    () => {
      void renewLockKv(lockKey, lockVal, ttlMs).then((ok) => {
        if (!ok && isRedisEnabled) {
          console.warn(
            `⚠️ VNDB ${lockKey} 续期失败：锁已不归本进程，另一轮同步可能已开始`,
          )
        }
      })
    },
    Math.floor(ttlMs / 3),
  )
  heartbeat.unref?.()
  try {
    await run()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await VndbSync.updateProgress({
      status: 'failed',
      stage: null,
      completedAt: new Date().toISOString(),
    })
    await VndbSync.addLog('error', `${failureLabel}: ${msg}`)
    throw err
  } finally {
    clearInterval(heartbeat)
    await releaseLockKv(lockKey, lockVal)
  }
}

let _progressCache: SyncProgress | null = null

export interface SyncProgress {
  status: 'idle' | 'running' | 'completed' | 'failed'
  type: 'full' | 'delta' | 'producers' | null
  startedAt: string | null
  completedAt: string | null
  stage: 'vn' | 'tags' | 'releases' | 'producers' | 'cache' | null
  totalItems: number
  processedItems: number
  totalBatches: number
  processedBatches: number
  stageTotal: number
  stageProcessed: number
  errors: number
  logs: Array<{
    time: string
    level: 'info' | 'error' | 'success'
    message: string
  }>
  lastUpdated: string
}

export const VndbSync = {
  async syncFull(onProgress?: (processed: number, total: number) => void) {
    await withVndbSyncLock(
      'vndb-sync-full',
      VNDB_LOCK_TTL_LONG_MS,
      async () => {
        await this.runFullSync(onProgress)
      },
      'VNDB 全量同步失败',
    )
  },

  async runFullSync(onProgress?: (processed: number, total: number) => void) {
    const vids = await this.getAlistbVids()
    if (vids.length === 0) {
      const now = new Date().toISOString()
      await this.updateProgress({
        status: 'completed',
        type: 'full',
        startedAt: now,
        completedAt: now,
        stage: null,
        totalItems: 0,
        processedItems: 0,
        totalBatches: 0,
        processedBatches: 0,
        stageTotal: 0,
        stageProcessed: 0,
        errors: 0,
        logs: [
          {
            time: now,
            level: 'info',
            message: '全量同步完成: 没有待同步的 VN',
          },
        ],
      })
      return
    }

    console.log(`🔄 VNDB 全量同步开始: ${vids.length} 个 VN`)

    await this.updateProgress({
      status: 'running',
      type: 'full',
      startedAt: new Date().toISOString(),
      completedAt: null,
      stage: 'vn',
      totalItems: vids.length,
      processedItems: 0,
      totalBatches: Math.ceil(vids.length / BATCH_SIZE),
      processedBatches: 0,
      errors: 0,
      logs: [
        {
          time: new Date().toISOString(),
          level: 'info',
          message: `全量同步开始: ${vids.length} 个 VN`,
        },
      ],
    })

    // Step 1-2: Sync VNs and collect tag IDs
    const allTagIds = new Set<string>()
    for (let i = 0; i < vids.length; i += BATCH_SIZE) {
      const batch = vids.slice(i, i + BATCH_SIZE)
      try {
        const tagIds = await this.syncVnBatch(batch)
        for (const t of tagIds) allTagIds.add(t)
        console.log(
          `📦 VN batch ${i / BATCH_SIZE + 1}/${Math.ceil(vids.length / BATCH_SIZE)} done`,
        )
        await this.updateProgress({
          processedItems: Math.min(i + BATCH_SIZE, vids.length),
          processedBatches: Math.floor(i / BATCH_SIZE) + 1,
        })
        onProgress?.(Math.min(i + BATCH_SIZE, vids.length), vids.length)
        await this.addLog(
          'info',
          `VN batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(vids.length / BATCH_SIZE)} done (${Math.min(i + BATCH_SIZE, vids.length)}/${vids.length})`,
        )
      } catch (err) {
        console.error(`❌ VN batch ${i / BATCH_SIZE + 1} failed:`, err)
        await this.updateProgress({
          errors: (await this.getProgress()).errors + 1,
        })
        await this.addLog(
          'error',
          `VN batch ${Math.floor(i / BATCH_SIZE) + 1} failed: ${String(err)}`,
        )
      }
    }

    // Step 3: Sync Tags
    try {
      await this.updateProgress({
        stage: 'tags',
        stageTotal: allTagIds.size,
        stageProcessed: 0,
      })
      await this.addLog('info', `Starting tags sync: ${allTagIds.size} tag IDs`)
      await this.syncTagsByIds([...allTagIds], (processed, total) => {
        void this.updateProgress({
          stageProcessed: processed,
          stageTotal: total,
        })
      })
      console.log(`✅ Tags synced: ${allTagIds.size} tags`)
      // 层级只能从官方 dump 取（Kuna API 不返回 parents），且必须在标签写入后跑，
      // 否则 dump 的边会因父标签尚未落库而被过滤掉
      await this.trySyncTagHierarchy()
      await this.updateProgress({
        stage: 'releases',
        stageTotal: 0,
        stageProcessed: 0,
      })
      await this.addLog('success', `Tags synced: ${allTagIds.size} tags`)
    } catch (err) {
      console.error('❌ Tag sync failed:', err)
      await this.addLog('error', `Tag sync failed: ${String(err)}`)
    }

    // Step 4: Sync Releases and collect producer IDs (smaller batch for API compatibility)
    const RELEASE_BATCH = 10
    const releaseBatchCount = Math.ceil(vids.length / RELEASE_BATCH)
    const allProducerIds = new Set<string>()
    await this.updateProgress({
      stage: 'releases',
      stageTotal: releaseBatchCount,
      stageProcessed: 0,
    })
    await this.addLog(
      'info',
      `Starting releases sync: ${releaseBatchCount} batches`,
    )
    for (let i = 0; i < vids.length; i += RELEASE_BATCH) {
      const batch = vids.slice(i, i + RELEASE_BATCH)
      try {
        const pids = await this.syncReleaseBatch(batch)
        for (const p of pids) allProducerIds.add(p)
        console.log(
          `📦 Release batch ${Math.floor(i / RELEASE_BATCH) + 1}/${releaseBatchCount} done`,
        )
        await this.updateProgress({
          stageProcessed: Math.floor(i / RELEASE_BATCH) + 1,
        })
        await this.addLog(
          'info',
          `Release batch ${Math.floor(i / RELEASE_BATCH) + 1}/${releaseBatchCount} done`,
        )
      } catch (err) {
        console.error(
          `❌ Release batch ${Math.floor(i / RELEASE_BATCH) + 1} failed:`,
          err,
        )
        await this.updateProgress({
          errors: (await this.getProgress()).errors + 1,
        })
        await this.addLog(
          'error',
          `Release batch ${Math.floor(i / RELEASE_BATCH) + 1} failed: ${String(err)}`,
        )
      }
    }

    // Step 5: Sync Producers
    try {
      await this.updateProgress({
        stage: 'producers',
        stageTotal: allProducerIds.size,
        stageProcessed: 0,
      })
      await this.addLog(
        'info',
        `Starting producers sync: ${allProducerIds.size} producer IDs`,
      )
      await this.syncProducersByIds([...allProducerIds], (processed, total) => {
        void this.updateProgress({
          stageProcessed: processed,
          stageTotal: total,
        })
      })
      console.log(`✅ Producers synced: ${allProducerIds.size} producers`)
      await this.updateProgress({
        stage: 'cache',
        stageTotal: 0,
        stageProcessed: 0,
      })
      await this.addLog(
        'success',
        `Producers synced: ${allProducerIds.size} producers`,
      )
    } catch (err) {
      console.error('❌ Producer sync failed:', err)
      await this.addLog('error', `Producer sync failed: ${String(err)}`)
    }

    await this.updateProgress({
      status: 'completed',
      completedAt: new Date().toISOString(),
      stage: null,
    })
    await this.addLog('success', 'VNDB 全量同步完成')
    console.log('✅ VNDB 全量同步完成')
    await purgeAfterSync()
  },

  async syncProducersFromDb(
    onProgress?: (processed: number, total: number) => void,
  ) {
    await withVndbSyncLock(
      'vndb-sync-producers',
      VNDB_LOCK_TTL_PRODUCERS_MS,
      async () => {
        console.log('🔄 开发者同步开始 (从现有 releases 数据)')
        await this.updateProgress({
          status: 'running',
          type: 'producers',
          startedAt: new Date().toISOString(),
          completedAt: null,
          stage: 'producers',
          totalItems: 0,
          processedItems: 0,
          totalBatches: 0,
          processedBatches: 0,
          errors: 0,
          logs: [
            {
              time: new Date().toISOString(),
              level: 'info',
              message: '开发者同步开始',
            },
          ],
        })
        const rows = await db
          .selectDistinct({ pid: releasesProducers.pid })
          .from(releasesProducers)
        const pids = rows
          .map((r) => r.pid)
          .filter((p): p is string => p !== null)
        console.log(`📦 从 releases_producers 找到 ${pids.length} 个开发者 ID`)
        await this.updateProgress({
          totalItems: pids.length,
          stageTotal: pids.length,
          stageProcessed: 0,
        })
        await this.syncProducersByIds(pids, (processed, total) => {
          void this.updateProgress({
            stageProcessed: processed,
            stageTotal: total,
          })
          onProgress?.(processed, total)
        })
        await this.updateProgress({
          status: 'completed',
          completedAt: new Date().toISOString(),
          stage: null,
        })
        await this.addLog('success', `开发者同步完成: ${pids.length} 个开发者`)
        console.log('✅ 开发者同步完成')
        await purgeAfterSync()
      },
      'VNDB 开发者同步失败',
    )
  },

  async syncDelta(onProgress?: (processed: number, total: number) => void) {
    await withVndbSyncLock(
      'vndb-sync-delta',
      VNDB_LOCK_TTL_DELTA_MS,
      async () => {
        const existingIds = new Set(
          (await db.select({ id: vn.id }).from(vn)).map((r) => r.id),
        )
        const newVids = (await this.getAlistbVids()).filter(
          (v) => !existingIds.has(v),
        )
        if (newVids.length === 0) {
          console.log('🔄 VNDB 增量同步: 无新 VN')
          const now = new Date().toISOString()
          await this.updateProgress({
            status: 'completed',
            type: 'delta',
            startedAt: now,
            completedAt: now,
            stage: null,
            totalItems: 0,
            processedItems: 0,
            totalBatches: 0,
            processedBatches: 0,
            stageTotal: 0,
            stageProcessed: 0,
            errors: 0,
            logs: [
              {
                time: now,
                level: 'info',
                message: '增量同步完成: 无新增 VN',
              },
            ],
          })
          return
        }

        console.log(`🔄 VNDB 增量同步: ${newVids.length} 个新 VN`)

        await this.updateProgress({
          status: 'running',
          type: 'delta',
          startedAt: new Date().toISOString(),
          completedAt: null,
          stage: 'vn',
          totalItems: newVids.length,
          processedItems: 0,
          totalBatches: Math.ceil(newVids.length / BATCH_SIZE),
          processedBatches: 0,
          errors: 0,
          logs: [
            {
              time: new Date().toISOString(),
              level: 'info',
              message: `增量同步开始: ${newVids.length} 个新 VN`,
            },
          ],
        })

        const allTagIds = new Set<string>()
        const allProducerIds = new Set<string>()

        for (let i = 0; i < newVids.length; i += BATCH_SIZE) {
          const batch = newVids.slice(i, i + BATCH_SIZE)
          try {
            const tagIds = await this.syncVnBatch(batch)
            for (const t of tagIds) allTagIds.add(t)
            await this.updateProgress({
              processedItems: Math.min(i + BATCH_SIZE, newVids.length),
              processedBatches: Math.floor(i / BATCH_SIZE) + 1,
            })
            onProgress?.(
              Math.min(i + BATCH_SIZE, newVids.length),
              newVids.length,
            )
            await this.addLog(
              'info',
              `VN batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(newVids.length / BATCH_SIZE)} done (${Math.min(i + BATCH_SIZE, newVids.length)}/${newVids.length})`,
            )
          } catch (err) {
            console.error(
              `❌ VN batch ${Math.floor(i / BATCH_SIZE) + 1} failed:`,
              err,
            )
            await this.updateProgress({
              errors: (await this.getProgress()).errors + 1,
            })
            await this.addLog(
              'error',
              `VN batch ${Math.floor(i / BATCH_SIZE) + 1} failed: ${String(err)}`,
            )
          }
        }

        try {
          await this.updateProgress({
            stage: 'tags',
            stageTotal: allTagIds.size,
            stageProcessed: 0,
          })
          await this.addLog(
            'info',
            `Starting tags sync: ${allTagIds.size} tag IDs`,
          )
          await this.syncTagsByIds([...allTagIds], (processed, total) => {
            void this.updateProgress({
              stageProcessed: processed,
              stageTotal: total,
            })
          })
          await this.trySyncTagHierarchy()
          await this.updateProgress({
            stage: 'releases',
            stageTotal: 0,
            stageProcessed: 0,
          })
          await this.addLog('success', `Tags synced: ${allTagIds.size} tags`)
        } catch (err) {
          console.error('❌ Tag sync failed:', err)
          await this.addLog('error', `Tag sync failed: ${String(err)}`)
        }

        const RELEASE_BATCH = 10
        const releaseBatchCount = Math.ceil(newVids.length / RELEASE_BATCH)
        await this.updateProgress({
          stage: 'releases',
          stageTotal: releaseBatchCount,
          stageProcessed: 0,
        })
        await this.addLog(
          'info',
          `Starting releases sync: ${releaseBatchCount} batches`,
        )
        for (let i = 0; i < newVids.length; i += RELEASE_BATCH) {
          const batch = newVids.slice(i, i + RELEASE_BATCH)
          try {
            const pids = await this.syncReleaseBatch(batch)
            for (const p of pids) allProducerIds.add(p)
            await this.updateProgress({
              stageProcessed: Math.floor(i / RELEASE_BATCH) + 1,
            })
            await this.addLog(
              'info',
              `Release batch ${Math.floor(i / RELEASE_BATCH) + 1}/${releaseBatchCount} done`,
            )
          } catch (err) {
            console.error(
              `❌ Release batch ${Math.floor(i / RELEASE_BATCH) + 1} failed:`,
              err,
            )
            await this.updateProgress({
              errors: (await this.getProgress()).errors + 1,
            })
            await this.addLog(
              'error',
              `Release batch ${Math.floor(i / RELEASE_BATCH) + 1} failed: ${String(err)}`,
            )
          }
        }

        try {
          await this.updateProgress({
            stage: 'producers',
            stageTotal: allProducerIds.size,
            stageProcessed: 0,
          })
          await this.addLog(
            'info',
            `Starting producers sync: ${allProducerIds.size} producer IDs`,
          )
          await this.syncProducersByIds(
            [...allProducerIds],
            (processed, total) => {
              void this.updateProgress({
                stageProcessed: processed,
                stageTotal: total,
              })
            },
          )
          await this.updateProgress({
            stage: 'cache',
            stageTotal: 0,
            stageProcessed: 0,
          })
          await this.addLog(
            'success',
            `Producers synced: ${allProducerIds.size} producers`,
          )
        } catch (err) {
          console.error('❌ Producer sync failed:', err)
          await this.addLog('error', `Producer sync failed: ${String(err)}`)
        }

        await this.updateProgress({
          status: 'completed',
          completedAt: new Date().toISOString(),
          stage: null,
        })
        await this.addLog('success', 'VNDB 增量同步完成')
        console.log('✅ VNDB 增量同步完成')
        await purgeAfterSync()
      },
      'VNDB 增量同步失败',
    )
  },

  // ========== Progress Tracking ==========

  async updateProgress(partial: Partial<SyncProgress>) {
    _progressCache ??= await this.getProgress()
    const updated: SyncProgress = {
      ..._progressCache,
      ...partial,
      lastUpdated: new Date().toISOString(),
    }
    _progressCache = updated
    await db
      .insert(siteConfig)
      .values({ key: 'vndbSyncProgress', config: updated as any })
      .onConflictDoUpdate({
        target: siteConfig.key,
        set: { config: updated as any },
      })
    // /admin/tasks 的日志读的是 galrc_queue_job_log，而本函数的 logs 仍写在
    // siteConfig 进度 JSON 里（旧同步页数据源）。队列化后必须桥接一份过去，
    // 否则管理端任务详情永远是「暂无日志」。无任务上下文时本调用是空操作。
    forwardTaskLogs(partial.logs)
  },

  async reconcileStaleProgress(): Promise<number> {
    if (!isRedisEnabled) return 0
    const progress = await this.getProgress()
    if (progress.status !== 'running') return 0
    const lastUpdated = Date.parse(progress.lastUpdated)
    const idleMs = Number.isNaN(lastUpdated)
      ? Number.POSITIVE_INFINITY
      : Date.now() - lastUpdated
    if (idleMs < STALE_PROGRESS_MS) return 0
    for (const lockKey of VNDB_SYNC_LOCK_KEYS) {
      const held = await isLockHeldKv(lockKey)
      if (held === null || held) return 0
    }
    const message = '检测到上次同步进程已中断（无锁持有），已标记为失败'
    await this.updateProgress({
      status: 'failed',
      stage: null,
      completedAt: new Date().toISOString(),
    })
    await this.addLog('error', message)
    console.log(`⚠️ VNDB ${message}`)
    return 1
  },

  async getProgressForUi(): Promise<SyncProgress> {
    try {
      await this.reconcileStaleProgress()
    } catch (err) {
      console.warn('⚠️ VNDB 进度对账失败（忽略，继续返回当前进度）:', err)
    }
    return await this.getProgress()
  },

  async getProgress(): Promise<SyncProgress> {
    const row = await db
      .select({ config: siteConfig.config })
      .from(siteConfig)
      .where(eq(siteConfig.key, 'vndbSyncProgress'))
      .limit(1)
    return (
      (row[0]?.config as SyncProgress) ?? {
        status: 'idle',
        type: null,
        startedAt: null,
        completedAt: null,
        stage: null,
        totalItems: 0,
        processedItems: 0,
        totalBatches: 0,
        processedBatches: 0,
        stageTotal: 0,
        stageProcessed: 0,
        errors: 0,
        logs: [],
        lastUpdated: new Date().toISOString(),
      }
    )
  },

  async addLog(level: SyncProgress['logs'][0]['level'], message: string) {
    const current = await this.getProgress()
    const logs = [
      ...current.logs,
      { time: new Date().toISOString(), level, message },
    ].slice(-100)
    await this.updateProgress({ logs })
  },

  // ========== Helpers ==========

  async getAlistbVids(): Promise<string[]> {
    const rows = await db
      .selectDistinct({ vid: alistb.vid })
      .from(alistb)
      .where(isNotNull(alistb.vid))
    return rows.map((r) => r.vid!).filter((v) => /^v\d+$/i.test(v))
  },

  /** 最近一次 Cloudreve 文件同步的结果（cloudreveSyncScript 写入），无记录返回 null */
  async cloudreveSyncStatus(): Promise<CloudreveSyncStats | null> {
    const row = await db
      .select({ config: siteConfig.config })
      .from(siteConfig)
      .where(eq(siteConfig.key, CLOUDREVE_SYNC_TIME_KEY))
      .limit(1)
    return (row[0]?.config as CloudreveSyncStats | undefined) ?? null
  },

  // ========== VN Sync ==========

  async syncVnBatch(
    vids: string[],
    options?: { skipMeiliSync?: boolean },
  ): Promise<string[]> {
    console.log(`  → syncVnBatch: ${vids.length} vids`)
    const fields = [
      'id',
      'olang',
      'length',
      'devstatus',
      'description',
      'votecount',
      'rating',
      'average',
      'aliases',
      'titles{lang,title,latin,official,main}',
      'image{id,url,dims,sexual,violence,votecount}',
      'screenshots{id,url,dims,sexual,violence,votecount,thumbnail,thumbnail_dims}',
      'tags{id,rating,spoiler,lie}',
      'relations{id,relation,relation_official,title}',
    ].join(',')

    const tagIds = new Set<string>()

    for await (const results of VndbClient.paginateAll<VnResult>(
      'vn',
      fields,
      idOrFilter(vids),
      BATCH_SIZE,
    )) {
      // 一整页共用一个事务。原实现是在 for 里对每个 VN 各开一个事务
      // （一页 100 个 VN = 100 次 BEGIN/COMMIT），一次全量同步约 2000 次事务，
      // 每次都独占连接池（上限 10）里的一条连接并单独 fsync。
      // 同页各 VN 的写入互不依赖（按 id upsert、子表按 id 先删后插），
      // 合并成一个事务语义完全不变，往返次数从「行数」降到「页数」。
      await db.transaction(async (trx) => {
        for (const vnData of results) {
          await trx
            .insert(vn)
            .values({
              id: vnData.id,
              olang: vnData.olang as any,
              cVotecount: vnData.votecount,
              cRating: vnData.rating == null ? null : Math.round(vnData.rating),
              cAverage:
                vnData.average == null ? null : Math.round(vnData.average),
              length: vnData.length as any,
              devstatus: vnData.devstatus as any,
              alias: vnData.aliases?.[0] ?? null,
              description: vnData.description,
              cImage: vnData.image?.id ?? null,
              imageUrl: vnData.image?.url ?? null,
              syncedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: vn.id,
              set: {
                olang: vnData.olang as any,
                cVotecount: vnData.votecount,
                cRating:
                  vnData.rating == null ? null : Math.round(vnData.rating),
                cAverage:
                  vnData.average == null ? null : Math.round(vnData.average),
                length: vnData.length as any,
                devstatus: vnData.devstatus as any,
                alias: vnData.aliases?.[0] ?? null,
                description: vnData.description,
                cImage: vnData.image?.id ?? null,
                imageUrl: vnData.image?.url ?? null,
                syncedAt: new Date(),
              },
            })

          if (vnData.titles?.length) {
            await trx.delete(vnTitles).where(eq(vnTitles.id, vnData.id))
            await trx.insert(vnTitles).values(
              vnData.titles.map((t) => ({
                id: vnData.id,
                lang: t.lang as any,
                official: t.official,
                title: t.title,
                latin: t.latin,
                main: t.main,
                syncedAt: new Date(),
              })),
            )
          }

          if (vnData.image?.id) {
            await trx
              .insert(images)
              .values({
                id: vnData.image.id,
                url: vnData.image.url,
                width: vnData.image.dims[0],
                height: vnData.image.dims[1],
                cVotecount: vnData.image.votecount,
                cSexualAvg: vnData.image.sexual,
                cViolenceAvg: vnData.image.violence,
                cWeight: 0,
                cSexualStddev: 0,
                cViolenceStddev: 0,
                syncedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: images.id,
                set: {
                  url: vnData.image.url,
                  width: vnData.image.dims[0],
                  height: vnData.image.dims[1],
                  cVotecount: vnData.image.votecount,
                  cSexualAvg: vnData.image.sexual,
                  cViolenceAvg: vnData.image.violence,
                  syncedAt: new Date(),
                },
              })
          }

          if (vnData.tags?.length) {
            for (const tag of vnData.tags) tagIds.add(tag.id)
            await trx.delete(tagsVn).where(eq(tagsVn.vid, vnData.id))
            await trx.insert(tagsVn).values(
              vnData.tags.map((t) => ({
                tag: t.id,
                vid: vnData.id,
                vote: t.rating,
                spoiler: t.spoiler,
                lie: t.lie,
                ignore: false,
                syncedAt: new Date(),
              })),
            )
          }

          if (vnData.relations?.length) {
            await trx
              .delete(vnRelationsTable)
              .where(eq(vnRelationsTable.id, vnData.id))
            await trx.insert(vnRelationsTable).values(
              vnData.relations.map((r) => ({
                id: vnData.id,
                vid: r.id,
                relation: r.relation,
                relationOfficial: r.relation_official,
                title: r.title,
                syncedAt: new Date(),
              })),
            )
          }

          await trx
            .delete(vnScreenshots)
            .where(eq(vnScreenshots.vid, vnData.id))
          if (vnData.screenshots?.length) {
            const seenScreenshotIds = new Set<string>()
            const screenshotRows = vnData.screenshots
              .filter((s) => {
                if (!s?.id || !s?.url || seenScreenshotIds.has(s.id))
                  return false
                seenScreenshotIds.add(s.id)
                return true
              })
              .map((s, idx) => ({
                vid: vnData.id,
                id: s.id,
                url: s.url,
                width: s.dims?.[0] ?? null,
                height: s.dims?.[1] ?? null,
                thumbnail: s.thumbnail ?? null,
                thumbnailWidth: s.thumbnail_dims?.[0] ?? null,
                thumbnailHeight: s.thumbnail_dims?.[1] ?? null,
                sexual: s.sexual ?? 0,
                violence: s.violence ?? 0,
                votecount: s.votecount ?? 0,
                sortOrder: idx,
                syncedAt: new Date(),
              }))
            if (screenshotRows.length > 0) {
              await trx.insert(vnScreenshots).values(screenshotRows)
            }
          }
        }
      })
      console.log(`  → batch transaction done, sleeping 2s...`)
      await new Promise((r) => setTimeout(r, 2000))
    }

    // 刷新搜索文档走 cron 的统一出口（完整文档，kungal 优先）。
    // 不能再用「8 字段 partial doc」：updateDocuments 对不存在的文档会新建，
    // 新 vn 会留下半截文档（缺 titles_obj/images/released_first/has_download）；
    // 对已存在的完整文档则会把 titles/description 覆盖成 VNDB-only，
    // 把 kungal 的中文标题冲掉，直到下一次全量重建才自愈。
    if (vids.length > 0 && !options?.skipMeiliSync) {
      await CronService.syncGamesByDisplayIds(vids)
    }

    console.log(`  ← syncVnBatch returning ${tagIds.size} tagIds`)
    return [...tagIds]
  },

  /**
   * 按指定 VNDB ID 同步完整元数据（VN 本体/封面/简介/标题/标签/发行版/开发者）。
   *
   * 供后台「手动抓取指定条目」调用：不占用全量/增量全局锁，也不覆写全局进度卡；
   * 标签只补库里缺失的 ID（不顺带重扫全量 zhtags），发行版/开发者异常不打断已落库的 VN 本体。
   */
  async syncVnsByIds(rawVids: string[]): Promise<{
    requested: number
    synced: number
    tagsSynced: number
    producersSynced: number
    errors: string[]
  }> {
    const vids = [
      ...new Set(
        rawVids
          .map((v) => v.trim().toLowerCase())
          .filter((v) => /^v\d+$/.test(v)),
      ),
    ]
    if (vids.length === 0) {
      return {
        requested: 0,
        synced: 0,
        tagsSynced: 0,
        producersSynced: 0,
        errors: [],
      }
    }

    const errors: string[] = []
    const allTagIds = new Set<string>()
    for (let i = 0; i < vids.length; i += BATCH_SIZE) {
      const batch = vids.slice(i, i + BATCH_SIZE)
      try {
        const tagIds = await this.syncVnBatch(batch, { skipMeiliSync: true })
        for (const tagId of tagIds) allTagIds.add(tagId)
      } catch (err) {
        errors.push(
          `VNDB 作品拉取失败(${batch[0]}…): ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    const syncedRows = await db
      .select({ id: vn.id })
      .from(vn)
      .where(inArray(vn.id, vids))

    let tagsSynced = 0
    if (allTagIds.size > 0) {
      try {
        const tagIdList = [...allTagIds]
        const existingTags = new Set(
          (
            await db
              .select({ id: tags.id })
              .from(tags)
              .where(inArray(tags.id, tagIdList))
          ).map((r) => r.id),
        )
        const missingTagIds = tagIdList.filter((id) => !existingTags.has(id))
        if (missingTagIds.length > 0) {
          await this.syncTagsExactIds(missingTagIds)
          tagsSynced = missingTagIds.length
        }
      } catch (err) {
        errors.push(
          `VNDB 标签补齐失败: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    const allProducerIds = new Set<string>()
    const RELEASE_BATCH = 10
    for (let i = 0; i < vids.length; i += RELEASE_BATCH) {
      const batch = vids.slice(i, i + RELEASE_BATCH)
      try {
        const pids = await this.syncReleaseBatch(batch)
        for (const pid of pids) allProducerIds.add(pid)
      } catch (err) {
        errors.push(
          `VNDB 发行版拉取失败(${batch[0]}…): ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    let producersSynced = 0
    if (allProducerIds.size > 0) {
      try {
        const pids = [...allProducerIds]
        await this.syncProducersByIds(pids)
        producersSynced = pids.length
      } catch (err) {
        errors.push(
          `VNDB 开发者拉取失败: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    return {
      requested: vids.length,
      synced: syncedRows.length,
      tagsSynced,
      producersSynced,
      errors,
    }
  },

  /** 只同步给定 tag IDs（不合并全量 zhtags），供手动抓取补齐缺失标签。 */
  async syncTagsExactIds(tagIds: string[]) {
    if (tagIds.length === 0) return
    const fields =
      'id,name,aliases,description,category,searchable,applicable,vn_count'
    for (let i = 0; i < tagIds.length; i += BATCH_SIZE) {
      const batch = tagIds.slice(i, i + BATCH_SIZE)
      for await (const results of VndbClient.paginateAll<TagResult>(
        'tag',
        fields,
        idOrFilter(batch),
        BATCH_SIZE,
      )) {
        if (results.length > 0) {
          const syncedAt = new Date()
          await db
            .insert(tags)
            .values(
              results.map((tag) => ({
                id: tag.id,
                cat: tag.category,
                name: tag.name,
                alias: tag.aliases?.join(',') ?? null,
                description: tag.description,
                searchable: tag.searchable,
                applicable: tag.applicable,
                syncedAt,
              })),
            )
            .onConflictDoUpdate({
              target: tags.id,
              set: {
                cat: sql`excluded.cat`,
                name: sql`excluded.name`,
                alias: sql`excluded.alias`,
                description: sql`excluded.description`,
                searchable: sql`excluded.searchable`,
                applicable: sql`excluded.applicable`,
                syncedAt: sql`excluded.synced_at`,
              },
            })
        }
      }
    }
  },

  // ========== Tag Sync ==========

  async syncTagsByIds(
    tagIds: string[],
    onProgress?: (processed: number, total: number) => void,
  ) {
    if (tagIds.length === 0) return

    // Also include tags referenced by galrc_zhtag
    const zhTagRows = await db.select({ id: zhtags.id }).from(zhtags)
    const allIds = [...new Set([...tagIds, ...zhTagRows.map((z) => z.id)])]

    const fields =
      'id,name,aliases,description,category,searchable,applicable,vn_count'

    for (let i = 0; i < allIds.length; i += BATCH_SIZE) {
      const batch = allIds.slice(i, i + BATCH_SIZE)
      for await (const results of VndbClient.paginateAll<TagResult>(
        'tag',
        fields,
        idOrFilter(batch),
        BATCH_SIZE,
      )) {
        // 单条多行 upsert：原实现每个 tag 一条 INSERT ... ON CONFLICT
        // （一页 100 次往返），批量后一页只要 1 次。冲突时统一取 excluded.*，
        // 语义与逐行 upsert 完全一致。
        if (results.length > 0) {
          const syncedAt = new Date()
          await db
            .insert(tags)
            .values(
              results.map((tag) => ({
                id: tag.id,
                cat: tag.category,
                name: tag.name,
                alias: tag.aliases?.join(',') ?? null,
                description: tag.description,
                searchable: tag.searchable,
                applicable: tag.applicable,
                syncedAt,
              })),
            )
            .onConflictDoUpdate({
              target: tags.id,
              set: {
                cat: sql`excluded.cat`,
                name: sql`excluded.name`,
                alias: sql`excluded.alias`,
                description: sql`excluded.description`,
                searchable: sql`excluded.searchable`,
                applicable: sql`excluded.applicable`,
                syncedAt: sql`excluded.synced_at`,
              },
            })
        }
      }
      if (onProgress) {
        try {
          onProgress(Math.min(i + BATCH_SIZE, allIds.length), allIds.length)
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
  },

  /**
   * 流水线内的层级同步包装：dump 下载失败不应把整个标签阶段标记为失败，
   * 标签本体已经同步成功，层级只是附加数据，下次同步会自行补上。
   */
  async trySyncTagHierarchy(): Promise<void> {
    try {
      const hier = await this.syncTagHierarchy()
      await this.addLog(
        'success',
        `Tag hierarchy synced: ${hier.tags} tags, ${hier.edges} edges`,
      )
    } catch (err) {
      console.error('❌ Tag hierarchy sync failed:', err)
      await this.addLog(
        'error',
        `Tag hierarchy sync failed (不影响标签本体): ${String(err)}`,
      )
    }
  },

  /**
   * 同步标签层级（parent/child 边 + meta + 全站作品数）。
   *
   * Kuna API 的 POST /tag 不返回层级，只能用官方 tag dump。
   * dump 是权威全量快照（约 3000 条 / 350KB），因此这里做全量替换而非增量：
   * 一次事务内先 upsert tags 全量，再整体重建 tags_relations。
   * 边表用复合主键去重，重复写入无副作用。
   */
  async syncTagHierarchy(): Promise<{ tags: number; edges: number }> {
    const dump = await VndbTagDump.fetchTagDump()
    const now = new Date()

    // dump 的裸整数 id → gN。
    //
    // 刻意写入 dump 中「全部」标签，而不是只更新本地 tags 表已有的那些：
    // tags 表仅收录站内出现过的标签，若按本地 id 过滤边，某个中间节点缺失就会
    // 同时丢掉它上下的边，递归 CTE 便无法穿过该缺口，导致面包屑丢祖先、
    // includeChildren 少算游戏，而且不会报错。多出的行不影响既有查询——
    // 读取路径基本都与 zhtags 做 innerJoin，未本地化的标签自然不会露出；
    // MeiliSearch 标签索引同样按 zhtags.exhibition 裁剪。
    // 5 个 meta 根标签（Theme/Character/…）本身极少被直接标注，最容易成为这种缺口。
    const edges: Array<{ parent: string; child: string; syncedAt: Date }> = []
    const tagRows: Array<{
      id: string
      cat: string
      name: string
      alias: string | null
      description: string | null
      searchable: boolean
      applicable: boolean
      meta: boolean
      vnCount: number
      syncedAt: Date
    }> = []

    for (const entry of dump) {
      const child = dumpIdToTagId(entry.id)
      for (const parentId of entry.parents) {
        edges.push({
          parent: dumpIdToTagId(parentId),
          child,
          syncedAt: now,
        })
      }
      tagRows.push({
        id: child,
        cat: entry.cat,
        name: entry.name,
        alias: entry.aliases?.join(',') ?? null,
        description: entry.description ?? null,
        searchable: entry.searchable,
        applicable: entry.applicable,
        meta: entry.meta,
        vnCount: entry.vns,
        syncedAt: now,
      })
    }

    await db.transaction(async (trx) => {
      for (let i = 0; i < tagRows.length; i += BATCH_SIZE) {
        await trx
          .insert(tags)
          .values(tagRows.slice(i, i + BATCH_SIZE))
          .onConflictDoUpdate({
            target: tags.id,
            set: {
              cat: sql`excluded.cat`,
              name: sql`excluded.name`,
              alias: sql`excluded.alias`,
              description: sql`excluded.description`,
              searchable: sql`excluded.searchable`,
              applicable: sql`excluded.applicable`,
              meta: sql`excluded.meta`,
              vnCount: sql`excluded.vn_count`,
            },
          })
      }
      // 边表整体重建：dump 是全量权威快照，增量无法感知「父标签被移除」
      await trx.delete(tagsRelations)
      for (let i = 0; i < edges.length; i += BATCH_SIZE) {
        await trx
          .insert(tagsRelations)
          .values(edges.slice(i, i + BATCH_SIZE))
          .onConflictDoNothing()
      }
      // 层级变更后重建标签闭包 / 子树覆盖表（迁移 0037，供 tagGames 快速查询）。
      await trx.execute(sql`SELECT galrc_rebuild_tag_closure_and_pairs()`)
    })

    console.log(
      `✅ Tag hierarchy synced: ${tagRows.length} tags, ${edges.length} edges`,
    )
    return { tags: tagRows.length, edges: edges.length }
  },

  // ========== Release Sync ==========

  async syncReleaseBatch(vids: string[]): Promise<string[]> {
    console.log(`  → syncReleaseBatch: ${vids.length} vids`)
    const vnFilter =
      vids.length === 1
        ? ['id', '=', vids[0]]
        : ['or', ...vids.map((v) => ['id', '=', v] as [string, string, string])]

    const fields = [
      'id',
      'title',
      'released',
      'minage',
      'patch',
      'freeware',
      'uncensored',
      'official',
      'has_ero',
      'engine',
      'voiced',
      'gtin',
      'catalog',
      'notes',
      'languages{lang,title,latin,mtl,main}',
      'vns{id,rtype}',
      'producers{id,developer,publisher,name,original}',
    ].join(',')

    const producerIds = new Set<string>()

    for await (const results of VndbClient.paginateAll<ReleaseResult>(
      'release',
      fields,
      ['vn', '=', vnFilter],
      BATCH_SIZE,
    )) {
      console.log(`  → release page: ${results.length} results`)
      // 同 syncVnBatch：一整页共用一个事务，而不是每个 release 一个。
      // 原来一页就是 100 次 BEGIN/COMMIT，release 全量约 19000 次事务。
      await db.transaction(async (trx) => {
        for (const rel of results) {
          await trx
            .insert(releases)
            .values({
              id: rel.id,
              title: rel.title,
              released: rel.released,
              minage: rel.minage,
              patch: rel.patch,
              freeware: rel.freeware,
              uncensored: rel.uncensored,
              official: rel.official,
              hasEro: rel.has_ero,
              engine: rel.engine,
              voiced: rel.voiced,
              gtin: rel.gtin ? Number(rel.gtin) : null,
              catalog: rel.catalog,
              notes: rel.notes,
              syncedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: releases.id,
              set: {
                title: rel.title,
                released: rel.released,
                minage: rel.minage,
                patch: rel.patch,
                freeware: rel.freeware,
                uncensored: rel.uncensored,
                official: rel.official,
                hasEro: rel.has_ero,
                engine: rel.engine,
                voiced: rel.voiced,
                gtin: rel.gtin ? Number(rel.gtin) : null,
                catalog: rel.catalog,
                notes: rel.notes,
                syncedAt: new Date(),
              },
            })

          if (rel.vns?.length) {
            await trx.delete(releasesVn).where(eq(releasesVn.id, rel.id))
            await trx.insert(releasesVn).values(
              rel.vns.map((v) => ({
                id: rel.id,
                vid: v.id,
                rtype: v.rtype,
                syncedAt: new Date(),
              })),
            )
          }

          if (rel.languages?.length) {
            await trx
              .delete(releasesTitles)
              .where(eq(releasesTitles.id, rel.id))
            await trx.insert(releasesTitles).values(
              rel.languages.map((l) => ({
                id: rel.id,
                lang: l.lang as any,
                title: l.title,
                latin: l.latin,
                mtl: l.mtl,
                main: l.main,
              })),
            )
          }

          if (rel.producers?.length) {
            for (const p of rel.producers) producerIds.add(p.id)
            await trx
              .delete(releasesProducers)
              .where(eq(releasesProducers.id, rel.id))
            await trx.insert(releasesProducers).values(
              rel.producers.map((p) => ({
                id: rel.id,
                pid: p.id,
                developer: p.developer,
                publisher: p.publisher,
                syncedAt: new Date(),
              })),
            )
          }
        }
      })
      await new Promise((r) => setTimeout(r, 2000))
    }
    console.log(
      `  ← syncReleaseBatch returning ${producerIds.size} producerIds`,
    )
    return [...producerIds]
  },

  // ========== Producer Sync ==========

  async syncProducersByIds(
    pids: string[],
    onProgress?: (processed: number, total: number) => void,
  ) {
    if (pids.length === 0) return

    const fields = 'id,name,original,aliases,lang,type,description'

    // Collect docs for incremental Meilisearch sync
    const meiliDocs: Array<Record<string, unknown>> = []

    for (let i = 0; i < pids.length; i += BATCH_SIZE) {
      const batch = pids.slice(i, i + BATCH_SIZE)
      for await (const results of VndbClient.paginateAll<ProducerResult>(
        'producer',
        fields,
        idOrFilter(batch),
        BATCH_SIZE,
      )) {
        // 单条多行 upsert：原实现每个 producer 一条 INSERT ... ON CONFLICT。
        if (results.length > 0) {
          const syncedAt = new Date()
          await db
            .insert(producers)
            .values(
              results.map((prod) => ({
                id: prod.id,
                type: prod.type as any,
                lang: prod.lang as any,
                name: prod.name,
                original: prod.original,
                latin: prod.original,
                alias: prod.aliases?.join(',') ?? null,
                description: prod.description,
                syncedAt,
              })),
            )
            .onConflictDoUpdate({
              target: producers.id,
              set: {
                type: sql`excluded.type`,
                name: sql`excluded.name`,
                original: sql`excluded.original`,
                latin: sql`excluded.latin`,
                alias: sql`excluded.alias`,
                description: sql`excluded.description`,
                syncedAt: sql`excluded.synced_at`,
              },
            })
        }

        // Build partial Meilisearch doc from VNDB API data（纯内存）
        for (const prod of results) {
          meiliDocs.push({
            id: prod.id,
            name: prod.name,
            latin: prod.original,
            original: prod.original,
            alias: prod.aliases?.join(',') ?? null,
            type: prod.type,
            lang: prod.lang,
            description: prod.description,
          })
        }
      }
      if (onProgress) {
        try {
          onProgress(Math.min(i + BATCH_SIZE, pids.length), pids.length)
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 2000))
    }

    // Push to Meilisearch incrementally
    if (meiliDocs.length > 0) {
      try {
        const index = MeiliClient.index(
          process.env.MEILISEARCH_PRODUCER_INDEXNAME || 'galrc_Producer',
        )
        await index.updateDocuments(meiliDocs, { primaryKey: 'id' })
        console.log(`  → MeiliSearch 厂商增量更新: ${meiliDocs.length} docs`)
      } catch (e) {
        console.error('  → MeiliSearch 厂商增量更新失败:', e)
      }
    }
  },
}
