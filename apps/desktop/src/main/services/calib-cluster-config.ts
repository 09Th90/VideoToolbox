import fs from 'node:fs'
import path from 'node:path'

export {
  parseCalibClusterModelSpec,
  resolveCalibClusterModel,
  clampCalibClusterConcurrency,
  CALIB_CLUSTER_CONCURRENCY_RANGE
} from '@vt/shared'

/** 集群成员配置项（settings/config 的 calibAdvanced.clusterMembers 解析结果）。 */
export interface CalibClusterMemberConfig {
  role: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
}

/** 解析 `角色|名称|base_url|api_key|模型`；多个成员用换行或分号分隔；空字段继承全局。 */
export function parseCalibClusterMembers(rawText: string): CalibClusterMemberConfig[] {
  const members: CalibClusterMemberConfig[] = []
  for (const line of String(rawText ?? '').split(/\r?\n|;/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const parts = trimmed.split('|').map((p) => p.trim())
    while (parts.length < 5) parts.push('')
    const first = (parts[0] ?? '').toLowerCase()
    const role = first === 'calibrate' || first === 'review' ? first : 'calibrate'
    if (role === first) {
      members.push({ role, name: parts[1] ?? '', baseUrl: parts[2] ?? '', apiKey: parts[3] ?? '', model: parts[4] ?? '' })
    } else {
      // 省略角色前缀：`名称|base_url|api_key|模型`
      members.push({ role: 'calibrate', name: parts[0] ?? '', baseUrl: parts[1] ?? '', apiKey: parts[2] ?? '', model: parts[3] ?? '' })
    }
  }
  return members
}

const MEDIA_VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi'])
const MEDIA_AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.flac', '.aac', '.ogg', '.opus'])

function mediaBaseKey(fileName: string): string {
  const noExt = fileName.replace(/\.[^.]+$/, '')
  const noBrackets = noExt.replace(/【[^】]*】|\[[^\]]*\]/g, '')
  const noTag = noBrackets.replace(/(?:[-_.](?:谷歌翻译|机器翻译|机翻|翻译|官方|字幕|校准|calib|en|zh))+\s*$/gi, '')
  return noTag.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 按字幕路径自动发现同目录源媒体（视频优先，其次音频）；找不到返回 undefined。 */
export function findCompanionMediaPath(sourcePath: string): string | undefined {
  try {
    const dir = path.dirname(path.resolve(sourcePath))
    if (!fs.existsSync(dir)) return undefined
    const videoFiles: string[] = []
    const audioFiles: string[] = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (MEDIA_VIDEO_EXTS.has(ext)) videoFiles.push(entry.name)
      else if (MEDIA_AUDIO_EXTS.has(ext)) audioFiles.push(entry.name)
    }
    const candidates = [...videoFiles.sort(), ...audioFiles.sort()]
    if (!candidates.length) return undefined
    const sourceKey = mediaBaseKey(path.basename(sourcePath))
    const exact = candidates.filter((name) => mediaBaseKey(name) === sourceKey)
    if (exact.length) {
      const picked = exact.find((name) => MEDIA_VIDEO_EXTS.has(path.extname(name).toLowerCase())) ?? exact[0]
      return picked ? path.join(dir, picked) : undefined
    }
    const fuzzy = candidates.filter((name) => {
      const key = mediaBaseKey(name)
      return Boolean(key && sourceKey && (key.includes(sourceKey) || sourceKey.includes(key)))
    })
    if (fuzzy.length) return path.join(dir, fuzzy[0] as string)
    // 目录内只有唯一媒体时直接用它，避免因片名符号差异误判无媒体。
    if (candidates.length === 1) return path.join(dir, candidates[0] as string)
    return undefined
  } catch {
    return undefined
  }
}