// @version 4.22.5

/** 界面复刻用的静态演示数据（主题色、设置页示例值）。 */

/* R5：下载 / 合并两份静态演示日志已随旧视频处理 mock 页退役删除——
 * 视频处理改走真实 media 通道，不再吃静态演示日志。
 * R8：流水线任务卡 / 流水线日志已随旧 mock 流水线页退役删除——
 * 流水线改走 pipeline:command 全量快照 + pipeline:state 差分 + pipeline:log 平面。 */

export const ACCENTS = [
  '#45c877', '#2f8d63', '#3b82f6', '#06b6d4',
  '#8b5cf6', '#ec4899', '#f59e0b', '#ef4444'
]

export const BG_PAGES: Array<[string, string]> = [
  ['home', '主页'],
  ['download', '视频处理'],
  ['library', '视频库'],
  ['subtitle', '字幕处理'],
  ['edit', '编辑器']
]

export const CODE_ACCOUNT = 'YT-2026-1128'
export const CODE_COLLAPSED = false
export const CODE_TOOLBAR = false
export const CODE_THEME = 'auto'
