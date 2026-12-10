// @version 4.22.5

/**
 * 通用目录输入行（merge / split 等积木共用）。
 *
 * 点击「浏览…」→ 经 preload 白名单 api.pickDirectory 打开系统目录对话框；
 * 组件放在 ui/ 共享层，积木侧 api.ts 无需声明 settings.pickDirectory（门禁第 7 条）。
 */
import { useRef } from 'react'
import { Btn } from './primitives'
import type { SubtitleApi } from '../../../shared/types'

export interface DirFieldProps {
  api: SubtitleApi
  /** 输入框 aria 标签，如「输入文件夹」。 */
  label: string
  value: string
  onChange: (path: string) => void
  placeholder?: string
  disabled?: boolean
  /** 取消 / 失败时的旁路提示（可转发到积木日志）。 */
  onNotify?: (text: string, tone: 'dim' | 'warn' | 'err') => void
  /** 仅在「浏览…」成功选到目录时回调（区别于键盘输入触发的 onChange）。 */
  onPick?: (path: string) => void
  /**
   * 键盘输入的提交回调：失焦或回车且值有变化时触发（避免逐键触发写回）。
   * 浏览选择走 onPick，不走 onCommit。
   */
  onCommit?: (path: string) => void
}

export function DirField({
  api,
  label,
  value,
  onChange,
  placeholder,
  disabled = false,
  onNotify,
  onPick,
  onCommit
}: DirFieldProps) {
  const focusValue = useRef(value)

  const browse = async (): Promise<void> => {
    if (disabled) return
    let result
    try {
      result = await api.pickDirectory({ title: `选择${label}`, defaultPath: value.trim() || undefined })
    } catch (error) {
      onNotify?.('目录选择失败：' + errorText(error), 'err')
      return
    }
    if (!result || result.canceled) return
    if (!result.ok || !result.path) {
      onNotify?.(result.error || '目录选择失败：服务未返回路径。', 'err')
      return
    }
    onChange(result.path)
    focusValue.current = result.path
    onPick?.(result.path)
  }

  const commitIfChanged = (): void => {
    const next = value.trim()
    if (onCommit && next && next !== focusValue.current.trim()) {
      focusValue.current = value
      onCommit(next)
    }
  }

  return (
    <div className="dir-field">
      <input
        className="input dir-field-input"
        type="text"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={label}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => {
          focusValue.current = value
        }}
        onBlur={commitIfChanged}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitIfChanged()
          }
        }}
      />
      <Btn small onClick={() => void browse()} disabled={disabled}>
        浏览…
      </Btn>
    </div>
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
