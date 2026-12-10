// @version 4.22.5

/**
 * 视频库本地格式化口径（与 Qt `features/library/page.py` 逐字对齐）。
 *
 * - 大小：`core/download/util.py::format_size`，B/KB/MB/GB 两级 1024、两位小数，TB 兜底；
 * - 时长：`page.py::fmt_hms`，`m:ss` / `h:mm:ss`，复用共享 `fmtDuration`。
 */
import { fmtDuration } from '../../lib/format'

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB'] as const

/** 对齐 Qt `format_size`：两位小数，1024 进制。 */
export function formatSize(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '—'
  let value = bytes
  for (const unit of SIZE_UNITS) {
    if (value < 1024) return `${value.toFixed(2)} ${unit}`
    value /= 1024
  }
  return `${value.toFixed(2)} TB`
}

/** 对齐 Qt `fmt_hms`：不足一小时 `mm:ss`，否则 `h:mm:ss`。 */
export function formatDuration(seconds?: number): string {
  return fmtDuration(seconds)
}
