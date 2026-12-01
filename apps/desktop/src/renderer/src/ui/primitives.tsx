import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
import type { LogLevel } from '../../../shared/types'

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
  note
}: {
  label: ReactNode
  children: ReactNode
  note?: ReactNode
}) {
  return (
    <div className="field-row">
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
}

export function Combo({
  value,
  options,
  onChange,
  className = '',
  title
}: {
  value: string
  options: ComboOption[]
  onChange: (value: string) => void
  className?: string
  title?: string
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find((option) => option.value === value) || options[0]

  useEffect(() => {
    if (!open) return
    const close = (): void => setOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])

  return (
    <div className={`combo${open ? ' open' : ''} ${className}`} title={title}>
      <button
        type="button"
        className="combo-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((previous) => !previous)
        }}
      >
        <span className="combo-text">{selected?.label ?? ''}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      <div className="combo-menu" role="listbox">
        {options.map((option) => (
          <div
            key={option.value}
            className={`combo-item${option.value === value ? ' selected' : ''}`}
            role="option"
            aria-selected={option.value === value}
            onClick={(event) => {
              event.stopPropagation()
              onChange(option.value)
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
  step = 1
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
}) {
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = (): void => {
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
    const next = clamp(value + step * direction, min, max)
    onChange(Number.isInteger(step) ? next : Math.round(next * 100) / 100)
  }

  return (
    <div className="spin">
      <input
        type="number"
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
        <button type="button" aria-label="增加" onClick={() => nudge(1)}>▲</button>
        <button type="button" aria-label="减少" onClick={() => nudge(-1)}>▼</button>
      </span>
    </div>
  )
}

export function Slider({
  value,
  min = 0,
  max = 100,
  onChange,
  showValue,
  className = ''
}: {
  value: number
  min?: number
  max?: number
  onChange: (value: number) => void
  showValue?: boolean
  className?: string
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0
  const style = { '--fill': `${pct}%` } as CSSProperties
  return (
    <>
      <input
        className={`slider ${className}`}
        type="range"
        min={min}
        max={max}
        value={value}
        style={style}
        onChange={(event) => onChange(parseFloat(event.target.value))}
      />
      {showValue ? <span className="slider-val">{value}%</span> : null}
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
      {entries.map((entry, index) => (
        <div className={`log-line${entry.time ? '' : ' log-' + (entry.tone || 'dim')}`} key={index}>
          {entry.time ? <span className="t">[{entry.time}]</span> : null}
          {entry.time ? <span className={`log-${entry.tone || 'dim'}`}> {entry.text}</span> : entry.text}
        </div>
      ))}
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
