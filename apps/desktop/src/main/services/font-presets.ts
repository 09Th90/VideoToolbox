
/**
 * 字幕样式预设库（字幕编辑「轨道样式」下拉的数据源）。
 *
 * 数据目录：`<programRoot>/font_style_presets/`
 *   - presets.json  归一化后的预设（原子写：.tmp → rename）
 *   - fonts/        数据包附带的字体文件（只入库，不装系统）
 *
 * 支持的数据包内容（自动识别，不依赖固定文件名）：
 *   - JSON：顶层数组，或 `{ presets: [...] }`，字段名兼容 text_color / stroke_color /
 *     background_color / shadow_color / stroke_width_px / background_padding_px /
 *     shadow_offset_px / category
 *   - JSON（同源 V2）：stroke_width_em_outer / stroke_width_px_at_60_outer /
 *     background_padding_em / background_padding_px_at_60 / background_border_radius_em /
 *     shadow_offset_em / shadow_offset_px_at_60 / recommended_bold /
 *     recommended_font_weight / reference_font_size_px（缺省 60）
 *   - ASS：`[V4+ Styles]` 的 `Style:` 行（Fontname/Fontsize/PrimaryColour/...）
 *
 * 归一化只保留 AssStyle 里能表达的外观键；圆角、投影模糊这类 ASS 没有的属性
 * 记进 `notes`，不静默丢弃。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { programRoot } from './portable-paths'
import { readFontName } from './font-name'
import type {
  AssStyle,
  StylePreset,
  StylePresetFont,
  StylePresetsImportResult,
  StylePresetsListResult,
  StylePresetsRemoveResult
} from '../../shared/contracts/editor'

interface PresetFile {
  version: number
  presets: StylePreset[]
}

/**
 * v2：修正底框预设颜色映射（BorderStyle=3 的底框填充色是 OutlineColour，
 * 旧版错把 background_color 写进了 BackColour，导致白底/黄底预设渲染成黑框）。
 */
const STORE_VERSION = 2

export function presetsDir(): string {
  return path.join(programRoot(), 'font_style_presets')
}

function storePath(): string {
  return path.join(presetsDir(), 'presets.json')
}

function fontsDir(): string {
  return path.join(presetsDir(), 'fonts')
}

/**
 * 旧版（version < 2）底框预设迁移：v1 的 normalizeJsonPreset 总是把
 * background_color 写进 `back_color`，把 stroke_color 写进 `outline_color`。
 * libass 的 BorderStyle=3 用 OutlineColour 画底框、BackColour 只画阴影，
 * 所以把 `back_color` 挪回 `outline_color`，`back_color` 归黑。
 * 幂等：迁移后的条目 outline_color 已是底色、back_color 是 #000000，
 * 再执行一次结果不变。
 */
function migrateBackgroundBox(preset: StylePreset): StylePreset {
  const style = preset.style
  if (!style || style.border_style !== 3) return preset
  const fill = style.back_color
  if (!fill) return preset
  return {
    ...preset,
    style: { ...style, outline_color: fill, back_color: '#000000' }
  }
}

function readStore(): PresetFile {
  try {
    const raw = fs.readFileSync(storePath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PresetFile>
    const version = typeof parsed.version === 'number' ? parsed.version : 1
    let presets = Array.isArray(parsed.presets) ? parsed.presets.filter(isPreset) : []
    if (version < 2) presets = presets.map(migrateBackgroundBox)
    return { version: STORE_VERSION, presets }
  } catch {
    return { version: STORE_VERSION, presets: [] }
  }
}

function isPreset(value: unknown): value is StylePreset {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<StylePreset>
  return typeof p.id === 'string' && typeof p.name === 'string' && !!p.style
}

function writeStore(presets: StylePreset[]): void {
  fs.mkdirSync(presetsDir(), { recursive: true })
  const tmp = storePath() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ version: STORE_VERSION, presets }, null, 2), 'utf8')
  fs.renameSync(tmp, storePath())
}

/**
 * 数据包字体：`family` 取自字体文件 `name` 表（libass / ASS Fontname 匹配用），
 * 解析失败才回落去扩展名的文件名。
 */
function listFonts(): StylePresetFont[] {
  try {
    return fs
      .readdirSync(fontsDir())
      .filter((name) => /\.(ttf|otf|ttc)$/i.test(name))
      .sort()
      .map((file) => {
        const info = readFontName(path.join(fontsDir(), file))
        const fallback = file.replace(/\.[^.]+$/, '')
        return {
          file,
          family: info?.family || fallback,
          fullName: info?.fullName || fallback
        }
      })
  } catch {
    return []
  }
}

export function listPresets(): StylePresetsListResult {
  const store = readStore()
  return { ok: true, presets: store.presets, fonts: listFonts(), dir: presetsDir() }
}

export function removePreset(id: string): StylePresetsRemoveResult {
  const store = readStore()
  const next = store.presets.filter((p) => p.id !== id)
  if (next.length === store.presets.length) {
    return { ok: false, presets: store.presets, error: '预设不存在：' + id }
  }
  writeStore(next)
  return { ok: true, presets: next }
}

/* ------------------------------------------------------------------ */
/* 导入                                                                */
/* ------------------------------------------------------------------ */

export async function importPack(zipPath: string): Promise<StylePresetsImportResult> {
  const empty = { imported: 0, skipped: 0, warnings: [] as string[] }
  if (!zipPath || !fs.existsSync(zipPath)) {
    return { ok: false, ...empty, presets: readStore().presets, error: '数据包不存在：' + zipPath }
  }
  const source = path.basename(zipPath).replace(/\.zip$/i, '')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-font-presets-'))
  try {
    await extractZip(zipPath, tmp)
    const files = walk(tmp)
    const warnings: string[] = []
    const staged: StylePreset[] = []
    let skipped = 0

    for (const file of files) {
      if (/\.json$/i.test(file)) {
        const { presets, skipped: bad, warnings: w } = readJsonPresets(file, source)
        staged.push(...presets)
        skipped += bad
        warnings.push(...w)
      } else if (/\.ass$/i.test(file) || /\.ssa$/i.test(file)) {
        const { presets, warnings: w } = readAssPresets(file, source)
        staged.push(...presets)
        warnings.push(...w)
      }
    }

    const fonts = files.filter((f) => /\.(ttf|otf|ttc)$/i.test(f))
    if (fonts.length) {
      fs.mkdirSync(fontsDir(), { recursive: true })
      for (const font of fonts) fs.copyFileSync(font, path.join(fontsDir(), path.basename(font)))
    }

    for (const preset of staged) warnings.push(...(preset.notes ?? []))

    if (!staged.length) {
      return {
        ok: false,
        ...empty,
        warnings,
        presets: readStore().presets,
        error: '没有找到可识别的样式定义（支持 presets.json 或 ASS [V4+ Styles]）'
      }
    }

    const store = readStore()
    const byId = new Map(store.presets.map((p) => [p.id, p]))
    for (const preset of staged) byId.set(preset.id, preset)
    const merged = [...byId.values()]
    writeStore(merged)
    return {
      ok: true,
      imported: staged.length,
      skipped,
      warnings: [...new Set(warnings)],
      presets: merged
    }
  } catch (error) {
    return {
      ok: false,
      ...empty,
      presets: readStore().presets,
      error: '导入失败：' + (error instanceof Error ? error.message : String(error))
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function runCommandAsync(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err) => {
        if (err) reject(err)
        else resolve()
      }
    )
  })
}

function candidatePythonExes(): string[] {
  const list = [
    (process.env.VT_PYTHON_EXE || '').trim(),
    path.join(programRoot(), 'engine', 'tools', 'python', 'python.exe'),
    path.join(programRoot(), 'tools', 'python', 'python.exe'),
    'python'
  ]
  return list.filter((item, idx) => item && (item === 'python' || fs.existsSync(item)) && list.indexOf(item) === idx)
}

async function extractZip(zipPath: string, dest: string): Promise<void> {
  // 异步解压，绝不在主进程 UI 线程跑 execFileSync 长阻塞（大 zip 会冻结整个窗口）。
  const errors: string[] = []
  for (const py of candidatePythonExes()) {
    try {
      await runCommandAsync(py, ['-m', 'zipfile', '-e', zipPath, dest], 60_000)
      return
    } catch (error) {
      errors.push(py + ': ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  try {
    await runCommandAsync('tar', ['-xf', zipPath, '-C', dest], 60_000)
    return
  } catch (error) {
    errors.push('tar: ' + (error instanceof Error ? error.message : String(error)))
  }
  const script = `Expand-Archive -LiteralPath ${psQuote(zipPath)} -DestinationPath ${psQuote(dest)} -Force`
  try {
    await runCommandAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], 120_000)
    return
  } catch (error) {
    errors.push('powershell: ' + (error instanceof Error ? error.message : String(error)))
  }
  throw new Error('数据包解压失败（zip 损坏或没有可用解压器）：' + errors.slice(-2).join(' | '))
}

function psQuote(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'"
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* JSON → StylePreset                                                  */
/* ------------------------------------------------------------------ */

function readJsonPresets(
  file: string,
  source: string
): { presets: StylePreset[]; skipped: number; warnings: string[] } {
  const presets: StylePreset[] = []
  let skipped = 0
  const warnings: string[] = []
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { presets, skipped: 0, warnings }
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { presets?: unknown }).presets)
      ? ((data as { presets: unknown[] }).presets as unknown[])
      : null
  if (!list) return { presets, skipped: 0, warnings }

  list.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      skipped += 1
      return
    }
    const preset = normalizeJsonPreset(item as Record<string, unknown>, source, index)
    if (preset) presets.push(preset)
    else skipped += 1
  })
  if (skipped) warnings.push(`${path.basename(file)}：${skipped} 项缺少可识别字段，已跳过`)
  return { presets, skipped, warnings }
}

function normalizeJsonPreset(
  raw: Record<string, unknown>,
  source: string,
  index: number
): StylePreset | null {
  const str = (key: string): string | null => {
    const value = raw[key]
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : null
  }
  const num = (key: string): number | null => {
    const value = raw[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (Array.isArray(value) && typeof value[0] === 'number') return value[0]
    return null
  }
  /**
   * 同源 V2 参数是「em + 60px 实测」两套：优先取 px（含 *_at_60），
   * 没有再按基准字号把 em 换算成 ASS 单位（V2 缺省 60px）。
   */
  const referenceSize = num('reference_font_size_px') ?? 60
  const pxOrEm = (baseKey: string, emKey: string, px60Key = `${baseKey}_at_60`): number | null => {
    const direct = num(baseKey) ?? num(px60Key)
    if (direct !== null) return direct
    const em = num(emKey)
    return em === null ? null : em * referenceSize
  }
  /** 投影偏移取 [dx, dy] 的较大值（ASS Shadow 只有一个值）。 */
  const shadowOffset = (): number | null => {
    for (const key of ['shadow_offset_px', 'shadow_offset_px_at_60']) {
      const value = raw[key]
      if (Array.isArray(value)) {
        const dx = Number(value[0])
        const dy = Number(value[1])
        if (Number.isFinite(dx) || Number.isFinite(dy)) {
          return Math.max(Number.isFinite(dx) ? dx : 0, Number.isFinite(dy) ? dy : 0)
        }
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        return value
      }
    }
    const em = raw.shadow_offset_em
    if (Array.isArray(em)) {
      const dx = Number(em[0])
      const dy = Number(em[1])
      return (
        Math.max(Number.isFinite(dx) ? dx : 0, Number.isFinite(dy) ? dy : 0) * referenceSize
      )
    }
    if (typeof em === 'number' && Number.isFinite(em)) return em * referenceSize
    return null
  }

  const text = str('text_color')
  const stroke = str('stroke_color')
  const background = str('background_color')
  const shadowColor = str('shadow_color')
  const declared = typeof raw.category === 'string' ? raw.category : ''
  if (!text && !stroke && !background && !shadowColor && declared !== 'none') return null

  const category = (
    ['none', 'outline', 'background_box', 'drop_shadow'].includes(declared)
      ? declared
      : background
        ? 'background_box'
        : shadowColor
          ? 'drop_shadow'
          : stroke
            ? 'outline'
            : 'none'
  ) as StylePreset['category']

  const notes: string[] = []
  const style: Partial<AssStyle> = {
    color: text ?? '#FFFFFF',
    outline_color: stroke ?? '#000000',
    back_color: '#000000',
    outline: 0,
    shadow: 0,
    border_style: 1
  }

  const radius = pxOrEm('background_border_radius_px', 'background_border_radius_em')

  if (category === 'outline') {
    const width = pxOrEm('stroke_width_px', 'stroke_width_em_outer', 'stroke_width_px_at_60_outer') ?? 2
    style.outline = clampRound(width, 0, 12)
    style.border_style = 1
    style.shadow = 0
  } else if (category === 'background_box') {
    // libass / VSFilter 对 BorderStyle=3（不透明底框）的渲染规则：
    //   PrimaryColour = 文字色，OutlineColour = 底框填充色，Outline = 框内边距，
    //   BackColour 只参与阴影（不画底框）。所以 background_color 必须写进
    //   outline_color，而不是 back_color（旧版写错位置，白底/黄底预设成了黑框）。
    style.border_style = 3
    style.outline_color = background ?? '#000000'
    style.back_color = shadowColor ?? '#000000'
    const pad = pxOrEm('background_padding_px', 'background_padding_em')
    style.outline = clampRound(pad ?? 6, 0, 24)
    // V2 底框预设不带投影（toAssStyleFields Shadow: 0），这里强制清零，
    // 避免从投影预设切过来时残留旧投影。
    style.shadow = 0
    if (num('shadow_blur_px')) notes.push('投影模糊 ASS 不支持，已按硬边投影处理')
    if (radius) notes.push('背景圆角 ASS 不支持，已按直角处理')
  } else if (category === 'drop_shadow') {
    style.border_style = 1
    style.outline = 0
    style.back_color = shadowColor ?? '#000000'
    style.shadow = clampRound(shadowOffset() ?? 3, 0, 20)
    if (num('shadow_blur_px')) notes.push('投影模糊 ASS 不支持，已按硬边投影处理')
  } else if (category === 'none') {
    // 「无样式」= 回到纯白细体，V2 toAssStyleFields 的默认分支 Bold: 0。
    style.bold = false
  }

  // V2 的「粗黑体视觉」：recommended_font_weight 800 / recommended_bold true → ASS Bold。
  const weight = num('recommended_font_weight')
  if (raw.recommended_bold === true || (weight !== null && weight >= 600)) style.bold = true

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `预设 ${index + 1}`
  const nameEn = typeof raw.name_en === 'string' ? raw.name_en : undefined
  const rawId = typeof raw.id === 'string' && raw.id ? raw.id : `p${index + 1}`
  // 只有带 em / *_at_60 的 V2 包才记基准字号：老数据包与 ASS 导入是绝对像素，
  // 不能按字号缩放，否则 v1 的 2px 描边在 46px 字下会缩成 1.5。
  const scaleBased = [
    'stroke_width_em_outer',
    'stroke_width_px_at_60_outer',
    'background_padding_em',
    'background_padding_px_at_60',
    'background_border_radius_em',
    'background_border_radius_px_at_60',
    'shadow_offset_em',
    'shadow_offset_px_at_60'
  ].some((key) => key in raw)
  return {
    id: `${source}::${rawId}`,
    name,
    ...(nameEn ? { nameEn } : {}),
    category,
    style,
    source,
    ...(scaleBased ? { basisSize: referenceSize } : {}),
    ...(notes.length ? { notes } : {})
  }
}

function clampRound(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, Math.round(value)))
}

/* ------------------------------------------------------------------ */
/* ASS → StylePreset                                                   */
/* ------------------------------------------------------------------ */

function readAssPresets(file: string, source: string): { presets: StylePreset[]; warnings: string[] } {
  const presets: StylePreset[] = []
  const warnings: string[] = []
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return { presets, warnings }
  }
  const lines = text.split(/\r?\n/)
  let inStyles = false
  let format: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^\[.*\]$/.test(trimmed)) {
      inStyles = /^\[V4\+? Styles\]$/i.test(trimmed)
      format = []
      continue
    }
    if (!inStyles) continue
    if (/^Format\s*:/i.test(trimmed)) {
      format = trimmed
        .slice(trimmed.indexOf(':') + 1)
        .split(',')
        .map((part) => part.trim().toLowerCase())
      continue
    }
    if (!/^Style\s*:/i.test(trimmed) || !format.length) continue
    const values = trimmed
      .slice(trimmed.indexOf(':') + 1)
      .split(',')
      .map((part) => part.trim())
    const field = (key: string): string => {
      const at = format.indexOf(key)
      return at >= 0 ? (values[at] ?? '') : ''
    }
    const name = values[0] || `style ${presets.length + 1}`
    const style: Partial<AssStyle> = {
      font: field('fontname') || undefined,
      size: intOrUndefined(field('fontsize')),
      color: assColor(field('primarycolour')) ?? '#FFFFFF',
      outline_color: assColor(field('outlinecolour')) ?? '#000000',
      back_color: assColor(field('backcolour')) ?? '#000000',
      bold: /^-?1$/.test(field('bold')),
      italic: /^-?1$/.test(field('italic')),
      outline: intOrUndefined(field('outline')),
      shadow: intOrUndefined(field('shadow')),
      alignment: intOrUndefined(field('alignment')),
      margin_v: intOrUndefined(field('marginv')),
      margin_l: intOrUndefined(field('marginl')),
      margin_r: intOrUndefined(field('marginr')),
      spacing: intOrUndefined(field('spacing')),
      scale_x: intOrUndefined(field('scalex')),
      scale_y: intOrUndefined(field('scaley')),
      border_style: intOrUndefined(field('borderstyle'))
    }
    for (const key of Object.keys(style) as (keyof AssStyle)[]) {
      if (style[key] === undefined) delete style[key]
    }
    const borderStyle = style.border_style ?? 1
    const category: StylePreset['category'] =
      borderStyle === 3 ? 'background_box' : (style.shadow ?? 0) > 0 ? 'drop_shadow' : (style.outline ?? 0) > 0 ? 'outline' : 'none'
    presets.push({
      id: `${source}::ass-${slug(name)}-${presets.length + 1}`,
      name,
      category,
      style,
      source
    })
  }
  if (presets.length) warnings.push(`${path.basename(file)}：解析 ${presets.length} 条 ASS 样式`)
  return { presets, warnings }
}

function intOrUndefined(value: string): number | undefined {
  if (value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n) : undefined
}

function assColor(value: string): string | null {
  const match = /^&?H([0-9a-fA-F]{1,8})&?$/.exec(value.trim())
  if (!match) return null
  const hex = match[1].padStart(8, '0')
  const rr = hex.slice(hex.length - 6, hex.length - 4)
  const gg = hex.slice(hex.length - 4, hex.length - 2)
  const bb = hex.slice(hex.length - 2)
  return ('#' + bb + gg + rr).toUpperCase()
}

function slug(value: string): string {
  return value.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 24) || 'style'
}