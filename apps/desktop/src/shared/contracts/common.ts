/**
 * 基础共享类型：只放跨域共用的显示 / 日志 / 服务枚举与日志载荷。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

export type ThemeMode = 'dark' | 'light'

export type LogLevel = 'dim' | 'info' | 'ok' | 'err' | 'warn'

/** download 覆盖 download / merge / split 三个功能（ADR D11：不新增 merge/split scope）；edit 为 Round7 编辑服务（编辑 4 op + 播放器共用，不新增 player scope）。 */
export type LogScope = 'calib' | 'translate' | 'transcribe' | 'compose' | 'download' | 'edit' | 'library'

export type TranslateService = 'bing' | 'deepl' | 'deeplx' | 'google'

export type AsrMode = 'service' | 'local'

export type CalibStyle = 'term' | 'rewrite' | 'smart'

export interface LogPayload {
  scope: LogScope
  text: string
  level: LogLevel
}

export interface ProgressPayload {
  scope: LogScope
  label: string
  pct: number
}
