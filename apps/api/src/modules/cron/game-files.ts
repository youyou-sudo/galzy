import { createHash } from 'node:crypto'
import { alistb, db } from '@api/libs'
import {
  cloudreveUriToPath,
  listCloudreveFiles,
  pathToCloudreveUri,
} from '@api/libs/cloudreve'
import { inArray } from 'drizzle-orm'

export type IndexedGameFile = {
  /** 完整网盘路径，用于调 `/download/path` 换直链 */
  path: string
  /** 文件名 */
  name: string
  /** 文件字节数 */
  size: number
  /** 人类可读大小，例如 1.2GB */
  sizeText: string
  /** 相对游戏根目录的子路径（同级文件即文件名） */
  relativePath: string
  /** 基于路径与大小的唯一哈希，用于去重与变更校验 */
  hash: string
}

export type ExistingGameFilesMeta = {
  files_hash: string
  files: IndexedGameFile[]
}

export function formatFileSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = size
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(i === 0 ? 0 : 1)}${units[i]}`
}

/** 单个文件的唯一哈希：路径 + 大小确定性映射（16 位 hex）。 */
export function computeSingleFileHash(path: string, size: number): string {
  return createHash('sha256')
    .update(`${path}\0${size}`)
    .digest('hex')
    .slice(0, 16)
}

/**
 * 归一化、按哈希去重、稳定排序并计算整个文件列表的哈希。
 * 只要任意文件新增、删除、改名或大小变化，列表哈希就会改变，从而触发整体替换。
 */
export function buildHashedGameFiles(
  rawFiles: Array<{
    path: string
    name: string
    size: number
    relativePath?: string
  }>,
): { files: IndexedGameFile[]; files_hash: string } {
  const deduped = new Map<string, IndexedGameFile>()
  for (const item of rawFiles) {
    const path = item.path.trim()
    const name = item.name.trim()
    if (!path || !name) continue
    const size = Number.isFinite(item.size) && item.size > 0 ? item.size : 0
    const hash = computeSingleFileHash(path, size)
    if (deduped.has(hash)) continue
    deduped.set(hash, {
      path,
      name,
      size,
      sizeText: formatFileSize(size),
      relativePath: (item.relativePath ?? name).trim() || name,
      hash,
    })
  }

  const files = [...deduped.values()].sort((a, b) =>
    a.path.localeCompare(b.path),
  )
  if (files.length === 0) {
    return { files: [], files_hash: '' }
  }
  const listHash = createHash('sha256')
    .update(files.map((f) => `${f.hash}:${f.path}:${f.size}`).join('\n'))
    .digest('hex')
    .slice(0, 32)
  return { files, files_hash: listHash }
}

/**
 * 兼容历史 Meilisearch 索引中误存的 Cloudreve URL 编码路径（如 `/Games/%5Bvndb-v1%5D/%E3%80%90...`）：
 * 仅当解码后尾部与真实文件名一致时还原为未编码路径，避免 `/download/path` 再次编码导致 404。
 */
function decodeLegacyEncodedPath(path: string, name: string): string {
  if (!path.includes('%')) return path
  const decoded = cloudreveUriToPath(path)
  if (decoded === path) return path
  if (decoded.endsWith(`/${name}`) || decoded === `/${name}`) {
    return decoded
  }
  return path
}

/** 将 Meilisearch 返回的原始 files 字段安全归一化。 */
export function normalizeIndexedGameFiles(raw: unknown): IndexedGameFile[] {
  if (!Array.isArray(raw)) return []
  const out: IndexedGameFile[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawPath = typeof rec.path === 'string' ? rec.path.trim() : ''
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!rawPath || !name) continue
    const path = decodeLegacyEncodedPath(rawPath, name)
    const size =
      typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size > 0
        ? rec.size
        : 0
    const hash =
      typeof rec.hash === 'string' && rec.hash.trim()
        ? rec.hash.trim()
        : computeSingleFileHash(path, size)
    const sizeText =
      typeof rec.sizeText === 'string' && rec.sizeText.trim()
        ? rec.sizeText.trim()
        : formatFileSize(size)
    const relativePath =
      typeof rec.relativePath === 'string' && rec.relativePath.trim()
        ? rec.relativePath.trim()
        : name
    out.push({ path, name, size, sizeText, relativePath, hash })
  }
  return out
}

function joinChildPath(parent: string, name: string): string {
  const base = parent.endsWith('/') ? parent.slice(0, -1) : parent
  return `${base}/${name}`
}

function isReadmeSidecar(name: string): boolean {
  return name.toLowerCase().endsWith('.md')
}

/**
 * 递归拉取指定 Cloudreve 目录列表下的所有可下载文件（跳过子目录本身与 .md 说明文件）。
 * 若所有根目录请求均失败（例如 Cloudreve 瞬时不可达），返回 null 以便调用方保留旧索引。
 */
export async function collectCloudreveFilesForPaths(
  paths: string[],
  options?: { maxDepth?: number },
): Promise<{ files: IndexedGameFile[]; files_hash: string } | null> {
  const cleanPaths = [
    ...new Set(paths.map((p) => p.trim()).filter((p) => p.length > 0)),
  ]
  if (cleanPaths.length === 0) {
    return { files: [], files_hash: '' }
  }

  const maxDepth = options?.maxDepth ?? 6
  const collected: Array<{
    path: string
    name: string
    size: number
    relativePath: string
  }> = []
  let succeededRoots = 0

  const walk = async (
    dirPath: string,
    rootPath: string,
    depth: number,
  ): Promise<boolean> => {
    if (depth > maxDepth) return true
    let entries: Awaited<ReturnType<typeof listCloudreveFiles>>
    try {
      entries = await listCloudreveFiles(pathToCloudreveUri(dirPath))
    } catch (err) {
      console.warn(
        `[GameFiles] 列举目录失败 (${dirPath}): ${err instanceof Error ? err.message : String(err)}`,
      )
      return false
    }

    const subDirs: string[] = []
    for (const entry of entries) {
      // Cloudreve listCloudreveFiles 返回的 entry.path 保留了 URL 编码段，直接存库会在
      // `/download/path` 调 pathToCloudreveUri 时二次编码导致 404；与详情页文件树一致，
      // 统一基于已解码的 dirPath + entry.name 拼接真实路径。
      const fullPath = joinChildPath(dirPath, entry.name)
      if (entry.type === 1) {
        subDirs.push(fullPath)
      } else if (!isReadmeSidecar(entry.name)) {
        const prefix = rootPath.endsWith('/') ? rootPath : `${rootPath}/`
        const relativePath = fullPath.startsWith(prefix)
          ? fullPath.slice(prefix.length)
          : entry.name
        collected.push({
          path: fullPath,
          name: entry.name,
          size: entry.size,
          relativePath,
        })
      }
    }

    if (subDirs.length > 0) {
      await Promise.all(subDirs.map((sub) => walk(sub, rootPath, depth + 1)))
    }
    return true
  }

  const rootResults = await Promise.all(
    cleanPaths.map((root) => walk(root, root, 0)),
  )
  for (const ok of rootResults) {
    if (ok) succeededRoots++
  }
  if (succeededRoots === 0) return null

  return buildHashedGameFiles(collected)
}

/** 按游戏 displayId 实时从 Cloudreve 拉取可下载文件列表（用于索引尚未补齐时的兜底）。 */
export async function collectCloudreveFilesForGameId(
  displayId: string,
): Promise<{ files: IndexedGameFile[]; files_hash: string } | null> {
  const row = await db
    .select({ path: alistb.path })
    .from(alistb)
    .where(inArray(alistb.displayId, [displayId]))
    .limit(1)
    .then((r) => r[0])
  const paths = Array.isArray(row?.path)
    ? row.path.filter((p): p is string => typeof p === 'string')
    : []
  if (paths.length === 0) return { files: [], files_hash: '' }
  return collectCloudreveFilesForPaths(paths)
}

/**
 * 读取 Meilisearch 现有文档的 `files_hash` 与 `files`，用于增量对比：
 * - 传入 displayIds 时按 ID 并行读取（单条/少量增量同步用）；
 * - 不传 displayIds 时全量翻页读取（全量索引重建用）。
 */
export async function loadExistingFilesMetaFromMeili(
  index: {
    getDocument: (
      id: string,
      params?: { fields?: string[] },
    ) => Promise<Record<string, unknown>>
    getDocuments: (params?: {
      fields?: string[]
      offset?: number
      limit?: number
    }) => Promise<{ results: Array<Record<string, unknown>> }>
  },
  displayIds?: string[],
): Promise<Map<string, ExistingGameFilesMeta>> {
  const map = new Map<string, ExistingGameFilesMeta>()

  const storeRow = (doc: Record<string, unknown> | null | undefined) => {
    if (!doc || typeof doc !== 'object') return
    const id = doc.id == null ? '' : String(doc.id)
    if (!id) return
    const hash = typeof doc.files_hash === 'string' ? doc.files_hash.trim() : ''
    const files = normalizeIndexedGameFiles(doc.files)
    if (hash || files.length > 0) {
      map.set(id, { files_hash: hash, files })
    }
  }

  if (displayIds) {
    const ids = [...new Set(displayIds.filter(Boolean))]
    const CONCURRENCY = 8
    for (let i = 0; i < ids.length; i += CONCURRENCY) {
      const chunk = ids.slice(i, i + CONCURRENCY)
      const docs = await Promise.all(
        chunk.map((id) =>
          index
            .getDocument(id, { fields: ['id', 'files_hash', 'files'] })
            .catch(() => null),
        ),
      )
      for (const doc of docs) storeRow(doc)
    }
    return map
  }

  try {
    let offset = 0
    const limit = 1000
    for (;;) {
      const res = await index.getDocuments({
        fields: ['id', 'files_hash', 'files'],
        offset,
        limit,
      })
      for (const doc of res.results) storeRow(doc)
      if (res.results.length < limit) break
      offset += limit
    }
  } catch (err) {
    // 全新索引尚不存在时 getDocuments 会 404，忽略即可
    console.warn(
      `[GameFiles] 读取现有 Meili 文件哈希跳过: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  return map
}

/**
 * 为一批待写入 Meilisearch 的游戏文档补齐 `files` 与 `files_hash`：
 * - 文件列表按哈希唯一化；
 * - 若 `files_hash` 与现有索引一致，复用原列表；
 * - 若 `files_hash` 变化（文件增删改），整体替换 `files` 与 `files_hash`；
 * - 若 Cloudreve 瞬时拉取失败，保留已有索引中的 `files` 不清空。
 */
export async function attachGameFilesToMeiliDocs(
  docs: Array<Record<string, unknown>>,
  existingMeta: Map<string, ExistingGameFilesMeta>,
  options?: { concurrency?: number },
): Promise<{ updated: number; unchanged: number; failed: number }> {
  if (docs.length === 0) return { updated: 0, unchanged: 0, failed: 0 }

  const ids = [
    ...new Set(
      docs
        .map((d) => (d.id == null ? '' : String(d.id)))
        .filter((id) => id.length > 0),
    ),
  ]
  const pathMap = new Map<string, string[]>()
  if (ids.length > 0) {
    const rows = await db
      .select({ displayId: alistb.displayId, path: alistb.path })
      .from(alistb)
      .where(inArray(alistb.displayId, ids))
    for (const row of rows) {
      const paths = Array.isArray(row.path)
        ? row.path.filter((p): p is string => typeof p === 'string')
        : []
      pathMap.set(row.displayId, paths)
    }
  }

  let updated = 0
  let unchanged = 0
  let failed = 0
  const concurrency = Math.max(1, options?.concurrency ?? 6)
  let cursor = 0

  const worker = async () => {
    for (;;) {
      const idx = cursor++
      if (idx >= docs.length) return
      const doc = docs[idx]
      const id = doc.id == null ? '' : String(doc.id)
      const prev = existingMeta.get(id)
      const paths = pathMap.get(id) ?? []

      const collected = await collectCloudreveFilesForPaths(paths)
      if (collected === null) {
        failed++
        doc.files = prev?.files ?? []
        doc.files_hash = prev?.files_hash ?? ''
        continue
      }

      if (prev && prev.files_hash === collected.files_hash) {
        unchanged++
        doc.files = prev.files
        doc.files_hash = prev.files_hash
      } else {
        updated++
        doc.files = collected.files
        doc.files_hash = collected.files_hash
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, docs.length) }, () => worker()),
  )
  return { updated, unchanged, failed }
}
