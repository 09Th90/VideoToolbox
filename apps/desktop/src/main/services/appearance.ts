// @version 4.22.5

/**
 * 界面背景图读取（appearance:image）。
 *
 * 渲染层只拿到 data URL：CSP 是 `img-src 'self' data: blob:`，file:// 会被拦；
 * 走主进程还能顺手把 4K 壁纸缩到 1920 宽，避免每次切页都解码原图。
 *
 * 约束：
 * - 只接受绝对路径与常见图片扩展名；
 * - 文件不存在 / 非图片 / 解码失败都返回结构化错误，不抛异常；
 * - 按「路径 + mtime + size」缓存，同一张图重复请求不再读盘。
 */
import fs from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import type { AppearanceImageResult } from '../../shared/types'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif'])
const MAX_WIDTH = 1920
const CACHE_LIMIT = 12

interface CacheEntry {
  readonly key: string
  readonly result: AppearanceImageResult
}

const cache: CacheEntry[] = []

function cacheGet(key: string): AppearanceImageResult | null {
  const hit = cache.find((entry) => entry.key === key)
  return hit ? hit.result : null
}

function cacheSet(key: string, result: AppearanceImageResult): void {
  cache.unshift({ key, result })
  while (cache.length > CACHE_LIMIT) cache.pop()
}

/** 清空缓存（测试 / 主题切换时可选调用）。 */
export function clearAppearanceImageCache(): void {
  cache.length = 0
}

export function readAppearanceImage(file: string): AppearanceImageResult {
  const raw = typeof file === 'string' ? file.trim() : ''
  if (!raw) return { ok: false, error: '背景图路径为空。' }
  if (!path.isAbsolute(raw)) return { ok: false, error: '背景图必须是绝对路径。' }
  if (!IMAGE_EXTENSIONS.has(path.extname(raw).toLowerCase())) {
    return { ok: false, error: '只支持 png / jpg / jpeg / webp / bmp / gif / avif 图片。' }
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(raw)
  } catch {
    return { ok: false, error: '图片不存在：' + raw }
  }
  if (!stat.isFile()) return { ok: false, error: '目标不是文件：' + raw }

  const key = `${raw}|${stat.mtimeMs}|${stat.size}`
  const cached = cacheGet(key)
  if (cached) return cached

  try {
    const image = nativeImage.createFromPath(raw)
    if (image.isEmpty()) {
      const failed: AppearanceImageResult = { ok: false, error: '图片无法解码：' + path.basename(raw) }
      cacheSet(key, failed)
      return failed
    }
    const size = image.getSize()
    const scaled =
      size.width > MAX_WIDTH ? image.resize({ width: MAX_WIDTH, quality: 'good' }) : image
    const result: AppearanceImageResult = {
      ok: true,
      dataUrl: scaled.toDataURL(),
      width: scaled.getSize().width,
      height: scaled.getSize().height
    }
    cacheSet(key, result)
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: '读取背景图失败：' + message }
  }
}
