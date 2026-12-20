
/**
 * 通用文件选择槽（merge / split 等积木共用）。
 *
 * - 点击槽位 → 经 preload 白名单 api.pickMedia 打开系统对话框；
 * - 拖入文件 → 路径由壳层注入的 resolveDroppedFile 解析（FileSlot 自己不碰 window.filePath）；
 * - 选中后只显示文件名，tooltip 挂完整绝对路径。
 *
 * 本组件放在 ui/（共享层），不属于任何积木：积木侧的 api.ts 因此不需要声明
 * dialog.pickMedia 服务（门禁第 7 条只扫描 features/<id>/ 内的调用）。
 */
import type { DragEvent } from 'react'
import { Icon } from './Icon'
import type { SubtitleApi } from '../../../shared/contracts/ipc-api'
import type { MediaFileKind } from '../../../shared/contracts/media'

export const VIDEO_EXTS = ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.flv', '.ts', '.mpg', '.wmv']
export const AUDIO_EXTS = ['.m4a', '.weba', '.mp3', '.wav', '.aac', '.flac', '.ogg', '.opus', '.wma']
export const SUBTITLE_EXTS = ['.srt', '.ass', '.ssa', '.vtt', '.sub', '.smi', '.lrc']

const KIND_EXTS: Record<MediaFileKind, readonly string[]> = {
  video: VIDEO_EXTS,
  audio: AUDIO_EXTS,
  subtitle: SUBTITLE_EXTS
}

/** 按扩展名粗判媒体大类；解析失败返回 null（存在性仍由服务校验）。 */
export function extKindOf(path: string): MediaFileKind | null {
  const value = path.trim().toLowerCase()
  const dot = value.lastIndexOf('.')
  if (dot < 0) return null
  const ext = value.slice(dot)
  if (KIND_EXTS.video.includes(ext)) return 'video'
  if (KIND_EXTS.audio.includes(ext)) return 'audio'
  if (KIND_EXTS.subtitle.includes(ext)) return 'subtitle'
  return null
}

export function fileLabel(path: string): string {
  const value = path.replace(/[\\/]+$/, '')
  const cut = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'))
  return cut >= 0 ? value.slice(cut + 1) : value
}

export interface FileSlotProps {
  api: SubtitleApi
  /** 对话框标题，如「选择视频文件」。 */
  dialogTitle: string
  /** 槽内提示文案，如「拖入视频文件，或点击这里选择」。 */
  hint: string
  /** 期望的媒体大类；对话框返回或拖入文件不符合时拒绝并回调 notify。 */
  kind: MediaFileKind
  value: string
  onChange: (path: string) => void
  /** 选择 / 拖入 / 拒绝时的旁路提示（积木可转发到自己的日志）。 */
  onNotify?: (text: string, tone: 'dim' | 'ok' | 'warn' | 'err') => void
  /** 壳层注入的拖拽路径解析函数；缺省时拖入不可用。 */
  resolveDroppedFile?: (file: File) => string
  disabled?: boolean
}

export function FileSlot({
  api,
  dialogTitle,
  hint,
  kind,
  value,
  onChange,
  onNotify,
  resolveDroppedFile,
  disabled = false
}: FileSlotProps) {
  const pick = async (): Promise<void> => {
    if (disabled) return
    let result
    try {
      result = await api.pickMedia({ title: dialogTitle })
    } catch (error) {
      onNotify?.('文件选择失败：' + errorText(error), 'err')
      return
    }
    if (!result || result.canceled) return
    if (!result.ok || !result.path) {
      onNotify?.(result.error || '文件选择失败：服务未返回路径。', 'err')
      return
    }
    if (result.kind && result.kind !== kind) {
      onNotify?.(`所选文件不是${kindText(kind)}：${result.path}`, 'warn')
      return
    }
    onChange(result.path)
    onNotify?.(`[选择${kindText(kind)}] ${result.path}`, 'dim')
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    if (disabled) return
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    const path = (resolveDroppedFile ? resolveDroppedFile(files[0]) : '').trim()
    if (!path) {
      onNotify?.('拖拽未取得本机路径：请确认应用由 Electron 壳启动，或改用点击选择。', 'warn')
      return
    }
    if (extKindOf(path) !== kind) {
      onNotify?.(`拖入的文件不是${kindText(kind)}：${path}`, 'warn')
      return
    }
    onChange(path)
    onNotify?.(`[拖入${kindText(kind)}] ${path}`, 'ok')
  }

  return (
    <div
      className="file-slot"
      role="button"
      tabIndex={0}
      aria-label={dialogTitle}
      data-has-value={value ? 'true' : 'false'}
      onClick={() => void pick()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          void pick()
        }
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={handleDrop}
    >
      <span className="file-slot-icon">
        <Icon name={kindIcon(kind)} size={22} />
      </span>
      <span className="file-slot-body">
        <span className="file-slot-name" title={value || undefined}>
          {value ? fileLabel(value) : hint}
        </span>
        <span className="file-slot-hint">{value ? value : '点击选择或拖入文件'}</span>
      </span>
      {value ? (
        <button
          type="button"
          className="file-slot-clear"
          aria-label="清除"
          title="清除已选文件"
          onClick={(event) => {
            event.stopPropagation()
            onChange('')
          }}
        >
          <Icon name="close" size={13} />
        </button>
      ) : null}
    </div>
  )
}

function kindIcon(kind: MediaFileKind): string {
  return kind === 'video' ? 'video' : kind === 'audio' ? 'media' : 'font'
}

function kindText(kind: MediaFileKind): string {
  return kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '字幕'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
