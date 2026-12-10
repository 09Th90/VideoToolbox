// @version 4.22.5

/**
 * 视频库纯函数核心（scan / thumbs 原生迁移，Round13）。
 *
 * 逐项照 Python v3.4.0 `src/features/library/_library_service.py`，不做「顺手优化」：
 * - 扩展名表：`features/_media.py:14 VIDEO_EXTS`；
 * - 目录跳过：点开头目录 + 名为 `thumb_cache` 的目录（`_op_scan` 162-163）；
 * - 排序：basename 小写（`_op_scan` 170）；
 * - name 口径：根目录 basename / 子目录相对路径（`_op_scan` 177-178）；
 * - 命名：`thumb_cache_name`（104-112），sanitize 非 `[\w.-]` 逐字符替换为 `_`；
 * - probe argv：`_probe_duration`（126-131）；thumb argv：`_extract_frame`（200-204）。
 *
 * 这里全是不做进程 IO 的纯函数（`thumbCacheName` 允许注入 mtime 以便差分；
 * 默认实现回落到 fs.stat），进程执行在 library-native.ts。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 缩略图宽（page.py:30 THUMB_W=260；高 -2 按比例取偶）。 */
export const THUMB_W = 260

/** 时长探测硬超时秒数（`DURATION_TIMEOUT_SEC`，env `VT_LIB_DURATION_TIMEOUT` 可覆盖）。 */
export const DURATION_TIMEOUT_SEC = Number.parseFloat(
  (process.env.VT_LIB_DURATION_TIMEOUT || '15').trim() || '15'
)

/** 缩略图抽帧超时秒数（对齐 page.py:221 的 120s）。 */
export const THUMB_TIMEOUT_SEC = 120

/**
 * 视频扩展名表（`features/_media.py:14-17 VIDEO_EXTS`，顺序照源仓）。
 * 注意：源仓集合实际为 29 项（任务书写 28 项，以源仓为准）。
 */
export const VIDEO_EXTS: readonly string[] = [
  '.mp4', '.mkv', '.avi', '.mov', '.flv', '.wmv', '.ts', '.m4v',
  '.webm', '.av1', '.264', '.h264', '.x264', '.265', '.h265',
  '.x265', '.hevc', '.m2ts', '.mts', '.vob', '.ogv', '.3gp',
  '.mpg', '.mpeg', '.divx', '.rm', '.rmvb', '.asf', '.mxf'
]

const EXT_SET = new Set(VIDEO_EXTS)

/**
 * 缩略图缓存文件名（`_library_service.thumb_cache_name` 逐字移植）。
 *
 * 口径：`sanitize(stem)[:60] + "__" + md5(abspath utf-8)[:8] + "__" + int(mtime) + ".jpg"`。
 * - sanitize：非 `[\w.-]` 逐字符替换为 `_`。Python `\w` 按 Unicode 匹配字母/数字/下划线，
 *   JS `\w` 只覆盖 ASCII，故这里用 `\p{L}\p{N}_` 等价写法（中文文件名两边保持一致）。
 * - `mtimeMs` 可注入（差分/单测用）；缺省时回落 `fs.stat`，stat 失败记 0（对齐 OSError → 0）。
 */
export function thumbCacheName(file: string, mtimeMs?: number): string {
  const abs = path.resolve(file)
  const stem = path.basename(abs, path.extname(abs))

  let stamp = 0
  if (typeof mtimeMs === 'number' && Number.isFinite(mtimeMs)) {
    stamp = Math.floor(mtimeMs / 1000)
  } else {
    try {
      stamp = Math.floor(fs.statSync(abs).mtimeMs / 1000)
    } catch {
      stamp = 0
    }
  }

  const digest = crypto
    .createHash('md5')
    .update(abs, 'utf8')
    .digest('hex')
    .slice(0, 8)

  const sanitized = stem.replace(/[^\p{L}\p{N}_.-]/gu, '_').slice(0, 60)
  return `${sanitized}__${digest}__${stamp}.jpg`
}

/** 目录是否应被跳过（点开头目录 + `thumb_cache`，对齐 `_op_scan` 162-163）。 */
function isSkippedDir(name: string): boolean {
  return name.startsWith('.') || name === 'thumb_cache'
}

/**
 * 递归收集命中扩展名的视频绝对路径（`os.walk` 口径）。
 * 目录过滤在进入子层之前就地生效；返回已按 basename 小写排序的路径。
 */
export function scanVideoFiles(folder: string): string[] {
  const collected: string[] = []

  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      throw new Error(`无法读取目录：${dir}`)
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!isSkippedDir(entry.name)) walk(full)
      } else if (entry.isFile()) {
        if (EXT_SET.has(path.extname(entry.name).toLowerCase())) {
          collected.push(full)
        }
      }
    }
  }

  walk(path.resolve(folder))
  collected.sort((a, b) => {
    const an = path.basename(a).toLowerCase()
    const bn = path.basename(b).toLowerCase()
    return an < bn ? -1 : an > bn ? 1 : 0
  })
  return collected
}

/**
 * 展示名（`_op_scan` 177-178）：根目录下取 basename；子目录取相对路径（含分隔符）。
 */
export function displayName(file: string, folder: string): string {
  const rel = path.relative(folder, file)
  return path.dirname(rel) === '' ? path.basename(file) : rel
}

/** ffprobe 时长探测 argv（`_probe_duration` 126-131 逐字一致，`-of csv=p=0`）。 */
export function probeDurationArgv(ffprobe: string, file: string): string[] {
  return [
    ffprobe,
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'csv=p=0',
    file
  ]
}

/**
 * ffmpeg 抽帧 argv（`_extract_frame` 200-204 逐字一致）。
 * `seek` 为 0 时不带 `-ss`；`-vf scale=260:-2`；无 `-q:v`。
 */
export function thumbArgv(ffmpeg: string, video: string, thumb: string, seek: number): string[] {
  const cmd: string[] = [ffmpeg, '-y']
  if (seek) cmd.push('-ss', String(seek))
  cmd.push(
    '-i', video,
    '-frames:v', '1',
    '-vf', `scale=${THUMB_W}:-2`,
    thumb
  )
  return cmd
}
