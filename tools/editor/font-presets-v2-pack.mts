// @version 4.25.0

/**
 * 由同源 V2 参数包生成可导入的 JSON 数据包。
 *
 * 源：font_style_presets/source/font-style-presets-v2/src/presets.ts
 * 产物：font_style_presets/source/font_style_presets_datapack/presets.json
 *
 * 数据包保持 package_name = font_style_presets_datapack，导入后 id 与运行库
 * （font_style_presets/presets.json）一致，按 id 覆盖而不是追加重复项。
 * 只负责导出参数，不改运行库；导入走「字幕编辑 → 轨道样式 → +」或
 * importPack()。
 *
 * 运行：node --import tsx tools/editor/font-presets-v2-pack.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FONT_STYLE_PRESETS,
  PRESET_CATEGORIES,
  REFERENCE_FONT_SIZE_PX
} from '../../font_style_presets/source/font-style-presets-v2/src/index.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT_DIR = path.join(REPO_ROOT, 'font_style_presets', 'source', 'font_style_presets_datapack')
const OUT_FILE = path.join(OUT_DIR, 'presets.json')

const pack = {
  package_name: 'font_style_presets_datapack',
  version: 2,
  reference_font_size_px: REFERENCE_FONT_SIZE_PX,
  total_count: FONT_STYLE_PRESETS.length,
  categories: PRESET_CATEGORIES,
  presets: FONT_STYLE_PRESETS
}

fs.mkdirSync(OUT_DIR, { recursive: true })
fs.writeFileSync(OUT_FILE, JSON.stringify(pack, null, 2) + '\n', 'utf8')
console.log(`写入 ${path.relative(REPO_ROOT, OUT_FILE)}（${FONT_STYLE_PRESETS.length} 条，基准 ${REFERENCE_FONT_SIZE_PX}px）`)