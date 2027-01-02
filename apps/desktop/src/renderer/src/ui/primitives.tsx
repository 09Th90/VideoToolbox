
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  ReactNode
} from 'react'
import { Icon } from './Icon'
import type { LogLevel } from '../../../shared/contracts/common'

/* ------------------------------------------------------------------ */
/* 卡片 / 按钮 / 表单行                                                */
/* ------------------------------------------------------------------ */

export function Card({
  title,
  caption,
  children,
  className = ''
}: {
  title?: ReactNode
  caption?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={`card ${className}`}>
      {title ? <div className="card-title">{title}</div> : null}
      {caption ? <div className="card-caption">{caption}</div> : null}
      {children}
    </div>
  )
}

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  primary?: boolean
  small?: boolean
  icon?: string
}

export function Btn({ primary, small, icon, children, className = '', ...rest }: BtnProps) {
  return (
    <button
      type="button"
      className={`btn${primary ? ' btn-primary' : ''}${small ? ' btn-sm' : ''} ${className}`}
      {...rest}
    >
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  )
}

export function FieldRow({
  label,
  children,
  note,
  className
}: {
  label: ReactNode
  children: ReactNode
  note?: ReactNode
  /** 额外类名：用于让个别行（如带快捷档位的数字行）改走自适应高度。 */
  className?: string
}) {
  return (
    <div className={className ? `field-row ${className}` : 'field-row'}>
      <span className="field-label">{label}</span>
      <div className="ctl">
        {children}
        {note ? <span className="field-note">{note}</span> : null}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 开关 / 下拉 / 数字框 / 滑杆 / 进度条                                  */
/* ------------------------------------------------------------------ */

export function Switch({
  checked,
  onChange,
  disabled,
  title,
  className = ''
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  title?: string
  className?: string
}) {
  return (
    <label className={`switch ${className}`} title={title}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="track" />
      <span className="thumb" />
    </label>
  )
}

export interface ComboOption {
  value: string
  label: string
  /** 可选分组标题：相邻同组选项只渲染一次组头（片源模式按 游戏 · 版本 分组）。 */
  group?: string
}

/** 下拉底部的「自定义」可填写项：值非空时优先于普通选项展示与选中。 */
export interface ComboCustomOption {
  label: string
  value: string
  placeholder?: string
  disabled?: boolean
  onChange: (value: string) => void
}

export function Combo({
  value,
  options,
  onChange,
  className = '',
  title,
  displayText,
  disabled = false,
  customOption
}: {
  value: string
  options: ComboOption[]
  onChange: (value: string) => void
  className?: string
  title?: string
  /** 触发器文案覆盖：当前值不在选项里时用它显示（菜单里不因此多出一条重复项）。 */
  displayText?: string
  /** 在选项列表底部追加一个可直接填写的自定义项；非空时视为当前选中值。 */
  customOption?: ComboCustomOption
  /** 禁用：触发器不可点开（样式控件在无激活轨时整体置灰）。 */
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<'down' | 'up'>('down')
  const [maxHeight, setMaxHeight] = useState<number | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const customInputRef = useRef<HTMLInputElement | null>(null)
  const customText = String(customOption?.value ?? '').trim()
  const customActive = Boolean(customOption && customText !== '')
  // 当前值不在选项里时如实显示当前值（如 ASS 里的「微软雅黑」），不能回落成
  // 第一项——否则触发器显示 A 实际样式是 B，改色校字时会被误导。
  const matched = options.find((option) => option.value === value)
  const selected = matched || (value ? { value, label: value } : options[0])
  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])
  const triggerText = displayText ?? (customActive
    ? `${customOption?.label ?? '自定义'}：${customText}`
    : selected?.label ?? '')

  // 空间不足时向上展开（片源模式等长列表在窄窗/底部不裁切）。
  const measurePlacement = (): void => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const triggerRect = trigger.getBoundingClientRect()
    let clipTop = 0
    let clipBottom = window.innerHeight
    for (let el = rootRef.current?.parentElement ?? null; el; el = el.parentElement) {
      const overflowY = getComputedStyle(el).overflowY
      if (!/(auto|scroll|hidden|clip)/.test(overflowY)) continue
      const rect = el.getBoundingClientRect()
      clipTop = Math.max(clipTop, rect.top)
      clipBottom = Math.min(clipBottom, rect.bottom)
    }
    const GAP = 4
    const EDGE = 6
    const MIN_HEIGHT = 120
    const MAX_HEIGHT = 320
    const below = Math.max(0, Math.floor(clipBottom - triggerRect.bottom - GAP - EDGE))
    const above = Math.max(0, Math.floor(triggerRect.top - clipTop - GAP - EDGE))
    const fullHeight = Math.min(MAX_HEIGHT, menu.scrollHeight)
    const nextPlacement = below >= fullHeight || below >= above ? 'down' : 'up'
    const available = nextPlacement === 'down' ? below : above
    setPlacement(nextPlacement)
    setMaxHeight(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, available)))
  }

  useLayoutEffect(() => {
    if (open) measurePlacement()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length])

  useEffect(() => {
    if (!open) return
    const onResize = (): void => measurePlacement()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length])

  // 打开时把当前选中项滚进菜单视野（居中优先，不跳动外层页面滚动）。
  useLayoutEffect(() => {
    if (!open) return
    const menu = menuRef.current
    if (!menu) return
    const selectedEl = menu.querySelector<HTMLElement>('.combo-item.selected')
    if (!selectedEl) {
      menu.scrollTop = 0
      return
    }
    const menuRect = menu.getBoundingClientRect()
    const itemRect = selectedEl.getBoundingClientRect()
    const itemTop = itemRect.top - menuRect.top + menu.scrollTop
    const target = itemTop - (menu.clientHeight - itemRect.height) / 2
    const maxScroll = Math.max(0, menu.scrollHeight - menu.clientHeight)
    menu.scrollTop = Math.max(0, Math.min(maxScroll, target))
  }, [open, placement, maxHeight, value, options.length])

  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div
      ref={rootRef}
      className={`combo${open ? ' open' : ''}${placement === 'up' ? ' open-up' : ''}${customActive ? ' has-custom' : ''}${disabled ? ' is-disabled' : ''} ${className}`}
      title={title}
    >
      <button
        ref={triggerRef}
        type="button"
        className="combo-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        aria-disabled={disabled || undefined}
        style={disabled ? { cursor: 'not-allowed', opacity: 0.55 } : undefined}
        onClick={(event) => {
          event.stopPropagation()
          if (disabled) return
          setOpen((previous) => !previous)
        }}
      >
        <span className="combo-text">{triggerText}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      <div
        ref={menuRef}
        className="combo-menu"
        role="listbox"
        style={maxHeight != null ? { maxHeight } : undefined}
      >
        {options.map((option, index) => {
          const showGroup = Boolean(option.group) && option.group !== options[index - 1]?.group
          return (
            <Fragment key={option.value}>
              {showGroup ? (
                <div className="combo-group" role="presentation">
                  {option.group}
                </div>
              ) : null}
              <div
                className={`combo-item${!customActive && option.value === value ? ' selected' : ''}`}
                role="option"
                aria-selected={!customActive && option.value === value}
                onClick={(event) => {
                  event.stopPropagation()
                  onChange(option.value)
                  setOpen(false)
                }}
              >
                {option.label}
              </div>
            </Fragment>
          )
        })}
        {customOption ? (
          <>
            {options.length > 0 ? <div className="combo-divider" role="separator" /> : null}
            <div className={`combo-custom${customActive ? ' is-active' : ''}`}>
              <button
                type="button"
                className="combo-custom-label"
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation()
                  customInputRef.current?.focus()
                }}
              >
                {customOption.label}
              </button>
              <input
                ref={customInputRef}
                className="combo-custom-input"
                value={customOption.value}
                placeholder={customOption.placeholder ?? '输入自定义值'}
                disabled={customOption.disabled}
                spellCheck={false}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => customOption.onChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === 'Escape') {
                    event.stopPropagation()
                    setOpen(false)
                  }
                }}
              />
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}

/**
 * 动作型下拉（菜单式按钮）：触发器文案固定，选中某项只回调、不记选中值。
 * 用于「保存▾」「译文在上▾」这类点一下执行一次动作的按钮。
 */
export function MenuBtn({
  label,
  options,
  onPick,
  disabled,
  className = '',
  title
}: {
  label: ReactNode
  options: ComboOption[]
  onPick: (value: string) => void
  disabled?: boolean
  className?: string
  title?: string
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])

  return (
    <div className={`combo menu-btn${open ? ' open' : ''} ${className}`} title={title}>
      <button
        type="button"
        className="combo-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((previous) => !previous)
        }}
      >
        <span className="combo-text">{label}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      <div className="combo-menu" role="menu">
        {options.map((option) => (
          <div
            key={option.value}
            className="combo-item"
            role="menuitem"
            onClick={(event) => {
              event.stopPropagation()
              onPick(option.value)
              setOpen(false)
            }}
          >
            {option.label}
          </div>
        ))}
      </div>
    </div>
  )
}

function clamp(value: number, min?: number, max?: number): number {
  let result = value
  if (min !== undefined) result = Math.max(min, result)
  if (max !== undefined) result = Math.min(max, result)
  return result
}

export function Spin({
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled = false
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
}) {
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = (): void => {
    if (disabled) {
      setDraft(String(value))
      return
    }
    const parsed = parseFloat(draft)
    if (Number.isNaN(parsed)) {
      setDraft(String(value))
      return
    }
    const next = clamp(parsed, min, max)
    setDraft(String(next))
    onChange(next)
  }

  const nudge = (direction: 1 | -1): void => {
    if (disabled) return
    const next = clamp(value + step * direction, min, max)
    onChange(Number.isInteger(step) ? next : Math.round(next * 100) / 100)
  }

  const boxRef = useRef<HTMLDivElement>(null)
  // 滚轮回调要拿最新的 value / 边界，监听只挂一次，用 ref 透传。
  const nudgeRef = useRef(nudge)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  nudgeRef.current = nudge

  /**
   * 滚轮调节数值（Qt QSpinBox 手感：指针悬停即可上下滚）。
   * wheel 必须用非被动原生监听，React 的合成 wheel 是 passive，拦不住页面滚动。
   */
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (event: WheelEvent): void => {
      if (disabledRef.current) return
      if (event.deltaY === 0) return
      event.preventDefault()
      nudgeRef.current(event.deltaY < 0 ? 1 : -1)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [])

  return (
    <div className={`spin${disabled ? ' is-disabled' : ''}`} ref={boxRef} title={disabled ? undefined : '滚轮可调节数值'} style={disabled ? { opacity: 0.55 } : undefined}>
      <input
        type="number"
        disabled={disabled}
        value={draft}
        min={min}
        max={max}
        step={step}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
        }}
      />
      <span className="spin-btns">
        <button type="button" aria-label="增加" disabled={disabled} onClick={() => nudge(1)}>▲</button>
        <button type="button" aria-label="减少" disabled={disabled} onClick={() => nudge(-1)}>▼</button>
      </span>
    </div>
  )
}

/**
 * 滑杆：槽（groove）+ 填充（rail/fill）+ 原生 range（只保留拖动 / 键盘 / 无障碍）。
 *
 * 填充不交给 `::-webkit-slider-runnable-track` 的百分比渐变：那条渐变的 100% 是轨道盒
 * 宽度，圆点的可走区间却是「宽度 − 圆点直径」，两者基准不同，绿条永远顶不到圆心。
 * 这里用 `--r`（0–1 的比例）自己算填充宽度 = 半圆点 + (100% − 圆点直径) × 比例，
 * 任意取值下填充右端都正好落在圆心。
 */
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  showValue,
  valueText,
  valueFirst = false,
  disabled = false,
  ariaLabel,
  className = ''
}: {
  value: number
  min?: number
  max?: number
  step?: number
  onChange: (value: number) => void
  showValue?: boolean
  /** 数值标签文案；缺省为「{数值}%」。线程数这类非百分比量必须自己给。 */
  valueText?: string
  /** 数值标签放在滑轨左侧（refs 的线程数就是「16 ▬▬▬▬」）。 */
  valueFirst?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
}) {
  const span = max - min
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0
  const style = { '--r': String(ratio) } as CSSProperties
  return (
    <>
      {showValue && valueFirst ? (
        <span className="slider-val">{valueText ?? `${Math.round(value)}%`}</span>
      ) : null}
      <span className={`slider-shell ${className}`.trim()} style={style}>
        <span className="slider-groove" aria-hidden="true" />
        <span className="slider-rail" aria-hidden="true">
          <span className="slider-fill" />
        </span>
        <input
          className="slider-native"
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          onChange={(event) => onChange(parseFloat(event.target.value))}
        />
      </span>
      {showValue && !valueFirst ? (
        <span className="slider-val">{valueText ?? `${Math.round(value)}%`}</span>
      ) : null}
    </>
  )
}

export function Progress({ value, className = '' }: { value: number; className?: string }) {
  return (
    <div className={`progress ${className}`}>
      <div className="chunk" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 分段页签 / 日志 / 模态框 / 气泡                                     */
/* ------------------------------------------------------------------ */

export function Segmented({
  value,
  items,
  onChange,
  contained
}: {
  value: string
  items: Array<{ value: string; label: string }>
  onChange: (value: string) => void
  contained?: boolean
}) {
  return (
    <div className={`segmented${contained ? ' contained' : ''}`}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          className={`seg-item${item.value === value ? ' active' : ''}`}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

export type LogTone = LogLevel | 'think'

export interface LogEntry {
  time?: string
  text: string
  tone?: LogTone
  meta?: string
  key?: string
}

export function LogView({
  entries,
  height,
  className = ''
}: {
  entries: LogEntry[]
  height?: number
  className?: string
}) {
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const box = boxRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [entries])

  return (
    <div className={`log-body ${className}`} ref={boxRef} style={height ? { height } : undefined}>
      {entries.map((entry, index) =>
        entry.tone === 'think' ? (
          <div className="log-line log-line-think" key={entry.key ?? index}>
            <div className="log-think-body">{entry.text}</div>
          </div>
        ) : (
          <div className={`log-line${entry.time ? '' : ' log-' + (entry.tone || 'dim')}`} key={entry.key ?? index}>
            {entry.time ? <span className="t">[{entry.time}]</span> : null}
            {entry.time ? <span className={`log-${entry.tone || 'dim'}`}> {entry.text}</span> : entry.text}
          </div>
        )
      )}
    </div>
  )
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width
}: {
  open: boolean
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  return (
    <div
      className={`modal-mask${open ? ' open' : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal" style={width ? { width } : undefined}>
        <div className="modal-head">
          <span className="modal-title">{title}</span>
          <button type="button" className="close-x" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  )
}

type ToastKind = 'info' | 'success' | 'warning' | 'error' | 'ok' | 'warn' | 'err'

interface ToastItem {
  id: number
  title: string
  text?: string
  kind: string
  leaving: boolean
}

const ToastContext = createContext<((title: string, text?: string, kind?: ToastKind) => void) | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const sequence = useRef(0)
  const timers = useRef<number[]>([])

  useEffect(() => {
    return () => {
      timers.current.forEach((timer) => window.clearTimeout(timer))
    }
  }, [])

  const toast = useCallback((title: string, text?: string, kind: ToastKind = 'info') => {
    const id = ++sequence.current
    const normalized =
      kind === 'ok' ? 'success' : kind === 'warn' ? 'warning' : kind === 'err' ? 'error' : kind
    setItems((previous) => [...previous, { id, title, text, kind: normalized, leaving: false }])

    const fade = window.setTimeout(() => {
      setItems((previous) => previous.map((item) => (item.id === id ? { ...item, leaving: true } : item)))
    }, 3800)
    const remove = window.setTimeout(() => {
      setItems((previous) => previous.filter((item) => item.id !== id))
    }, 4100)
    timers.current.push(fade, remove)
  }, [])

  const value = useMemo(() => toast, [toast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="infobar-host">
        {items.map((item) => (
          <div
            key={item.id}
            className={`infobar ${item.kind}`}
            style={
              item.leaving
                ? { opacity: 0, transform: 'translateY(6px)', transition: 'opacity .25s, transform .25s' }
                : undefined
            }
          >
            <div className="ib-title">{item.title}</div>
            <div className="ib-text">{item.text || ''}</div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): (title: string, text?: string, kind?: ToastKind) => void {
  const context = useContext(ToastContext)
  if (!context) throw new Error('useToast 必须在 ToastProvider 内使用')
  return context
}