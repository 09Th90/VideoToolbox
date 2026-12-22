/**
 * 100% Display P3 调色盘组件。
 *
 * - 画布与预览色块使用 `color(display-p3 r g b)`（浏览器支持时启用 `display-p3` canvas 上下文）；
 * - 由于 ASS 契约与 libass 导出采用 sRGB `#RRGGBB`，每次选色会按 CSS Color 4 矩阵
 *   把 Display P3 精确映射为 sRGB hex 回写到 `AssStyle`，并在超出 sRGB 色域时给出提示。
 * - 支持收藏自定义颜色到 localStorage，方便反复复用。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

interface P3Rgb {
  r: number
  g: number
  b: number
}

interface Hsv {
  h: number // 0..360
  s: number // 0..1
  v: number // 0..1
}

interface P3ColorPickerProps {
  /** 当前目标的 sRGB hex（如 #FFDE00）。 */
  value: string
  /** 当前编辑目标标签（填充 / 描边 / 底框 / 阴影）。 */
  targetLabel: string
  /** 回写 sRGB hex（供 AssStyle 与 ASS 导出使用）。 */
  onChange: (hex: string) => void
}

const CUSTOM_STORAGE_KEY = 'vt.edit.p3CustomColors.v1'
const MAX_CUSTOM_COLORS = 14

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function fromLinear(c: number): number {
  if (c <= 0) return 0
  if (c >= 1) return 1
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

/** Display P3 [0..1] → sRGB hex + 是否超出 sRGB 色域。 */
export function p3ToSrgb(p3: P3Rgb): { hex: string; outOfSrgb: boolean; cssP3: string } {
  const rl = toLinear(clamp01(p3.r))
  const gl = toLinear(clamp01(p3.g))
  const bl = toLinear(clamp01(p3.b))

  // CSS Color 4 标准矩阵：linear display-p3 → linear srgb（D65 白点不变）
  const srLin = 1.2249401 * rl - 0.2249401 * gl
  const sgLin = -0.0420569 * rl + 1.0420569 * gl
  const sbLin = -0.0196376 * rl - 0.0786361 * gl + 1.0982737 * bl

  const outOfSrgb =
    srLin < -0.0005 || srLin > 1.0005 ||
    sgLin < -0.0005 || sgLin > 1.0005 ||
    sbLin < -0.0005 || sbLin > 1.0005

  const toByte = (v: number) =>
    Math.round(clamp01(fromLinear(v)) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()

  const hex = `#${toByte(srLin)}${toByte(sgLin)}${toByte(sbLin)}`
  const cssP3 = `color(display-p3 ${clamp01(p3.r).toFixed(3)} ${clamp01(p3.g).toFixed(3)} ${clamp01(p3.b).toFixed(3)})`
  return { hex, outOfSrgb, cssP3 }
}

/** sRGB hex → Display P3 [0..1]。 */
export function hexToP3(hex: string): P3Rgb {
  const raw = String(hex || '').trim().replace(/^#/, '')
  const norm =
    /^[0-9a-fA-F]{3}$/.test(raw)
      ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
      : /^[0-9a-fA-F]{6}$/.test(raw)
        ? raw
        : /^[0-9a-fA-F]{8}$/.test(raw)
          ? raw.slice(0, 6)
          : 'FFFFFF'

  const sr = parseInt(norm.slice(0, 2), 16) / 255
  const sg = parseInt(norm.slice(2, 4), 16) / 255
  const sb = parseInt(norm.slice(4, 6), 16) / 255

  const rLin = toLinear(sr)
  const gLin = toLinear(sg)
  const bLin = toLinear(sb)

  const prLin = 0.8224621 * rLin + 0.177538 * gLin
  const pgLin = 0.0331941 * rLin + 0.9668058 * gLin
  const pbLin = 0.0170827 * rLin + 0.0723974 * gLin + 0.9105199 * bLin

  return {
    r: fromLinear(prLin),
    g: fromLinear(pgLin),
    b: fromLinear(pbLin)
  }
}

function hsvToRgb(hsv: Hsv): P3Rgb {
  const h = ((hsv.h % 360) + 360) % 360
  const c = hsv.v * hsv.s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = hsv.v - c
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (h < 60) [r1, g1, b1] = [c, x, 0]
  else if (h < 120) [r1, g1, b1] = [x, c, 0]
  else if (h < 180) [r1, g1, b1] = [0, c, x]
  else if (h < 240) [r1, g1, b1] = [0, x, c]
  else if (h < 300) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  return { r: r1 + m, g: g1 + m, b: b1 + m }
}

function rgbToHsv(rgb: P3Rgb): Hsv {
  const max = Math.max(rgb.r, rgb.g, rgb.b)
  const min = Math.min(rgb.r, rgb.g, rgb.b)
  const d = max - min
  let h = 0
  if (d > 1e-6) {
    if (max === rgb.r) h = 60 * (((rgb.g - rgb.b) / d) % 6)
    else if (max === rgb.g) h = 60 * ((rgb.b - rgb.r) / d + 2)
    else h = 60 * ((rgb.r - rgb.g) / d + 4)
  }
  if (h < 0) h += 360
  return { h, s: max > 1e-6 ? d / max : 0, v: max }
}

function loadCustomColors(): string[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && /^#[0-9a-fA-F]{6}$/.test(item))
      .map((item) => item.toUpperCase())
      .slice(0, MAX_CUSTOM_COLORS)
  } catch {
    return []
  }
}

function saveCustomColors(colors: string[]): void {
  try {
    window.localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(colors))
  } catch {
    /* ignore storage errors */
  }
}

function formatP3Css(rgb: P3Rgb): string {
  return `color(display-p3 ${clamp01(rgb.r).toFixed(3)} ${clamp01(rgb.g).toFixed(3)} ${clamp01(rgb.b).toFixed(3)})`
}

export function P3ColorPicker({ value, targetLabel, onChange }: P3ColorPickerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const lastEmittedHexRef = useRef<string>(value.toUpperCase())
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(hexToP3(value)))
  const [hexDraft, setHexDraft] = useState<string>(() => value.toUpperCase())
  const [customColors, setCustomColors] = useState<string[]>(() => loadCustomColors())
  const [supportsP3, setSupportsP3] = useState<boolean>(true)
  const draggingRef = useRef(false)

  // 外部切换目标（填充/描边/阴影）或预设变更时，同步回 P3 HSV
  useEffect(() => {
    const upper = value.toUpperCase()
    if (upper !== lastEmittedHexRef.current) {
      lastEmittedHexRef.current = upper
      setHsv(rgbToHsv(hexToP3(upper)))
      setHexDraft(upper)
    }
  }, [value])

  const p3 = useMemo(() => hsvToRgb(hsv), [hsv])
  const converted = useMemo(() => p3ToSrgb(p3), [p3])

  const commitHsv = useCallback(
    (next: Hsv) => {
      setHsv(next)
      const nextP3 = hsvToRgb(next)
      const nextConv = p3ToSrgb(nextP3)
      lastEmittedHexRef.current = nextConv.hex
      setHexDraft(nextConv.hex)
      onChange(nextConv.hex)
    },
    [onChange]
  )

  const commitP3 = useCallback(
    (nextP3: P3Rgb) => {
      const clamped = { r: clamp01(nextP3.r), g: clamp01(nextP3.g), b: clamp01(nextP3.b) }
      const nextHsv = rgbToHsv(clamped)
      // 保留当前色相以避免灰度时色相跳回 0
      if (nextHsv.s < 1e-4) nextHsv.h = hsv.h
      setHsv(nextHsv)
      const nextConv = p3ToSrgb(clamped)
      lastEmittedHexRef.current = nextConv.hex
      setHexDraft(nextConv.hex)
      onChange(nextConv.hex)
    },
    [hsv.h, onChange]
  )

  // 绘制 100% Display P3 2D 饱和度/明度画布
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx =
      canvas.getContext('2d', { colorSpace: 'display-p3' }) ||
      canvas.getContext('2d')
    if (!ctx) return
    const attr = (ctx as CanvasRenderingContext2D & { getContextAttributes?: () => { colorSpace?: string } }).getContextAttributes?.()
    setSupportsP3(attr?.colorSpace === 'display-p3')

    const w = canvas.width
    const h = canvas.height
    const hueRgb = hsvToRgb({ h: hsv.h, s: 1, v: 1 })
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = formatP3Css(hueRgb)
    ctx.fillRect(0, 0, w, h)

    const whiteGrad = ctx.createLinearGradient(0, 0, w, 0)
    whiteGrad.addColorStop(0, 'color(display-p3 1 1 1 / 1)')
    whiteGrad.addColorStop(1, 'color(display-p3 1 1 1 / 0)')
    ctx.fillStyle = whiteGrad
    ctx.fillRect(0, 0, w, h)

    const blackGrad = ctx.createLinearGradient(0, 0, 0, h)
    blackGrad.addColorStop(0, 'color(display-p3 0 0 0 / 0)')
    blackGrad.addColorStop(1, 'color(display-p3 0 0 0 / 1)')
    ctx.fillStyle = blackGrad
    ctx.fillRect(0, 0, w, h)
  }, [hsv.h])

  const pickAt = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const s = clamp01((clientX - rect.left) / rect.width)
      const v = clamp01(1 - (clientY - rect.top) / rect.height)
      commitHsv({ h: hsv.h, s, v })
    },
    [commitHsv, hsv.h]
  )

  const handleHexInput = (raw: string): void => {
    setHexDraft(raw)
    const trimmed = raw.trim()
    if (/^#?[0-9a-fA-F]{6}$/.test(trimmed)) {
      const full = (trimmed.startsWith('#') ? trimmed : '#' + trimmed).toUpperCase()
      lastEmittedHexRef.current = full
      setHsv(rgbToHsv(hexToP3(full)))
      onChange(full)
    }
  }

  const addCustomColor = (): void => {
    const hex = converted.hex
    setCustomColors((prev) => {
      const next = [hex, ...prev.filter((c) => c !== hex)].slice(0, MAX_CUSTOM_COLORS)
      saveCustomColors(next)
      return next
    })
  }

  const removeCustomColor = (hex: string): void => {
    setCustomColors((prev) => {
      const next = prev.filter((c) => c !== hex)
      saveCustomColors(next)
      return next
    })
  }

  const hueGradient =
    'linear-gradient(to right, ' +
    [
      formatP3Css({ r: 1, g: 0, b: 0 }),
      formatP3Css({ r: 1, g: 1, b: 0 }),
      formatP3Css({ r: 0, g: 1, b: 0 }),
      formatP3Css({ r: 0, g: 1, b: 1 }),
      formatP3Css({ r: 0, g: 0, b: 1 }),
      formatP3Css({ r: 1, g: 0, b: 1 }),
      formatP3Css({ r: 1, g: 0, b: 0 })
    ].join(', ') +
    ')'

  return (
    <div className="p3-picker">
      <div className="p3-picker-head">
        <span className="p3-badge" title={supportsP3 ? '当前画布已启用 Display P3 色域' : '当前显示环境回退为 sRGB'}>
          100% Display P3 · {targetLabel}
        </span>
        {converted.outOfSrgb ? (
          <span className="p3-gamut-warn" title="超出 sRGB 色域，导出 ASS 时已自动映射为最接近的 sRGB 色值">
            超 sRGB 已映射
          </span>
        ) : null}
      </div>

      <div
        className="p3-sv-wrap"
        onPointerDown={(e) => {
          draggingRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          pickAt(e.clientX, e.clientY)
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) pickAt(e.clientX, e.clientY)
        }}
        onPointerUp={() => {
          draggingRef.current = false
        }}
        onPointerCancel={() => {
          draggingRef.current = false
        }}
      >
        <canvas ref={canvasRef} width={220} height={132} className="p3-sv-canvas" />
        <i
          className="p3-sv-cursor"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            background: converted.cssP3
          }}
        />
      </div>

      <div className="p3-hue-row">
        <span className="p3-preview-dot" style={{ background: converted.cssP3 }} title={converted.cssP3} />
        <input
          type="range"
          className="p3-hue-slider"
          min={0}
          max={360}
          step={1}
          value={Math.round(hsv.h)}
          style={{ background: hueGradient }}
          aria-label="Display P3 色相"
          onChange={(e) => commitHsv({ ...hsv, h: Number(e.target.value) })}
        />
      </div>

      <div className="p3-rgb-rows">
        {(['r', 'g', 'b'] as const).map((ch) => (
          <label key={ch} className="p3-rgb-row">
            <span className="p3-ch">{ch.toUpperCase()}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(p3[ch] * 100)}
              onChange={(e) => commitP3({ ...p3, [ch]: Number(e.target.value) / 100 })}
            />
            <span className="p3-pct">{Math.round(p3[ch] * 100)}%</span>
          </label>
        ))}
      </div>

      <div className="p3-io-row">
        <input
          type="text"
          className="input mono p3-hex-input"
          value={hexDraft}
          maxLength={7}
          aria-label="sRGB 十六进制色值"
          onChange={(e) => handleHexInput(e.target.value)}
        />
        <button type="button" className="btn btn-sm" onClick={addCustomColor} title="收藏到我的色板">
          + 收藏
        </button>
      </div>

      <div className="p3-coord mono" title="100% Display P3 坐标">
        {converted.cssP3}
      </div>

      {customColors.length > 0 ? (
        <div className="p3-saved">
          <span className="dim ed-mini">我的收藏（右键删除）</span>
          <div className="color-palette-grid">
            {customColors.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`color-palette-item${converted.hex === hex ? ' on' : ''}`}
                style={{ background: hex }}
                title={`${hex}（点击应用，右键移除）`}
                aria-label={`收藏色 ${hex}`}
                onClick={() => {
                  lastEmittedHexRef.current = hex
                  setHsv(rgbToHsv(hexToP3(hex)))
                  setHexDraft(hex)
                  onChange(hex)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  removeCustomColor(hex)
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
