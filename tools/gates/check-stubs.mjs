#!/usr/bin/env node
// @version 4.22.5

/**
 * 桩扫描门禁：renderer 里不允许出现「未接入 / 演示 / 占位」这类可见文案。
 *
 * 用法：
 *   node tools/gates/check-stubs.mjs            # 有命中即失败
 *   node tools/gates/check-stubs.mjs --json     # 机器可读
 *   node tools/gates/check-stubs.mjs --baseline # 只记录基线，不判失败（P0 用）
 *
 * 说明：只扫渲染层用户可见文案（tsx 里的字符串字面量与 JSX 文本），
 * 注释里的历史说明不计入；`mock.ts` 这类数据文件名也不计入。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src')
const MARKERS = ['未接入', '未实现', '演示', '占位', '尚未随包', '敬请期待']
const JSON_OUT = process.argv.includes('--json')
const BASELINE = process.argv.includes('--baseline')

const walk = (dir) => {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.(tsx|ts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

/** 去掉 // 与 /* *\/ 注释，保留行号（避免注释里的历史说明误报）。 */
const stripComments = (text) => {
  let out = ''
  let i = 0
  let mode = 'code'
  let quote = ''
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (mode === 'code') {
      if (ch === '/' && next === '/') { mode = 'line'; i += 2; continue }
      if (ch === '/' && next === '*') { mode = 'block'; i += 2; continue }
      if (ch === '"' || ch === "'" || ch === '`') { mode = 'str'; quote = ch; out += ch; i++; continue }
      out += ch; i++; continue
    }
    if (mode === 'line') {
      if (ch === '\n') { mode = 'code'; out += ch }
      i++; continue
    }
    if (mode === 'block') {
      if (ch === '*' && next === '/') { mode = 'code'; i += 2; continue }
      if (ch === '\n') out += ch
      i++; continue
    }
    // str
    out += ch
    if (ch === '\\') { out += next || ''; i += 2; continue }
    if (ch === quote) { mode = 'code'; quote = '' }
    i++
  }
  return out
}

const hits = []
for (const file of walk(SRC)) {
  const raw = fs.readFileSync(file, 'utf8')
  const text = stripComments(raw)
  const lines = text.split(/\r?\n/)
  lines.forEach((line, idx) => {
    for (const marker of MARKERS) {
      if (line.includes(marker)) {
        hits.push({
          file: path.relative(ROOT, file).replaceAll('\\', '/'),
          line: idx + 1,
          marker,
          text: line.trim().slice(0, 160)
        })
        break
      }
    }
  })
}

if (JSON_OUT) {
  console.log(JSON.stringify({ count: hits.length, hits }, null, 2))
} else {
  for (const hit of hits) console.log(`${hit.file}:${hit.line}  [${hit.marker}]  ${hit.text}`)
  console.log(`\nstub markers: ${hits.length}`)
}

if (!BASELINE && hits.length > 0) process.exit(1)
if (BASELINE) {
  const target = path.join(ROOT, 'docs', 'round10', 'stubs-baseline.json')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify({ capturedAt: new Date().toISOString(), count: hits.length, hits }, null, 2))
  console.log('baseline written:', path.relative(ROOT, target))
}
