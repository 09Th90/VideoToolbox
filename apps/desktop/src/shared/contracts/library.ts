/**
 * 视频库域契约：扫描、缩略图、打开请求与错误。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

/* ------------------------------------------------------------------ *
 * 视频库（Round8 A-2）：library.scan / library.thumbs / shell.open
 * 信封与 contracts/library-service.schema.json 逐字对齐；scan / thumbs 走
 * 无 Qt Python sidecar，shell.open 由主进程 Electron shell 直出，不过 Python。
 * ------------------------------------------------------------------ */

/** 视频库服务错误码（schema ServiceError.code 枚举）。 */
export type LibraryErrorCode =
  | 'invalid-request'
  | 'dir-not-found'
  | 'tool-missing'
  | 'scan-error'
  | 'thumb-failed'
  | 'engine-error'
  | 'timeout'
  | 'canceled'
  | 'internal'

/** 视频库服务错误（与 EditorServiceError / PlayerServiceError 同形）。 */
export interface LibraryServiceError {
  code: LibraryErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** scan 返回的单个视频条目（schema VideoItem）。 */
export interface LibraryVideoItem {
  /** 绝对路径。 */
  path: string
  /** 混合口径：根目录 basename / 子目录相对路径。 */
  name: string
  /** 字节整数；stat 失败为 0。 */
  size: number
  /** ffprobe 时长秒；探测失败为 0（不是 null）。 */
  durationSec: number
  /** 缩略图缓存绝对路径。 */
  thumbPath: string
  /** 缓存文件是否已存在（存在即命中，不校验大小/可解码）。 */
  thumbExists: boolean
}

export type LibraryScanResult =
  | {
      ok: true
      status: 'ok'
      error: null
      result: { videos: LibraryVideoItem[]; count: number; totalBytes: number }
    }
  | { ok: false; status: 'failed' | 'timeout'; error: LibraryServiceError }

/** thumbs 返回的单个缩略图条目（schema ThumbItem）。 */
export interface LibraryThumbItem {
  path: string
  thumbPath: string
  ok: boolean
  error: string | null
  /**
   * TS 适配层附加（Python 信封不含此字段）：缓存图读取成功后的 data URL，
   * 供渲染层 <img> 直接解码；读取失败为 null，页面走渐变占位。
   */
  dataUrl?: string | null
}

export type LibraryThumbsResult =
  | { ok: true; status: 'ok'; error: null; result: { items: LibraryThumbItem[] } }
  | { ok: false; status: 'failed' | 'timeout'; error: LibraryServiceError }

/** shell.open 入参：reveal=true 资源管理器定位，false 系统默认程序打开。 */
export interface LibraryOpenRequest {
  path: string
  reveal?: boolean
}

export type LibraryOpenResult =
  | { ok: true; reveal: boolean }
  | { ok: false; error: { code: string; message: string } }
