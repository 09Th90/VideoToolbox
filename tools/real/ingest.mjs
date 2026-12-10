#!/usr/bin/env node
// @version 4.22.5

/**
 * 从引擎真实产物目录挑选 20 个片源入库（只复制字幕文件，不复制媒体）。
 * 选择标准：pipeline_work 下不同视频目录、2–80KB、含中文、10–400 cue、排除 .calib[2].srt。
 * 用法：node tools/real/ingest.mjs "D:\Agent Work\软件开发\视频工具箱"
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ENGINE = process.argv[2] || 'D:\\Agent Work\\软件开发\\视频工具箱'
const PIPELINE = path.join(ENGINE, 'data', 'pipeline_work')
const OUT = path.join(ROOT, 'tools', 'fixtures', 'real')
const MANIFEST = path.join(OUT, 'manifest.json')
const TARGET = 20

if (!fs.existsSync(PIPELINE)) {
  console.error(`找不到真实产物目录：${PIPELINE}`)
  process.exit(1)
}

function cueCount(text) {
  return (text.match(/^\d+\s*$/gm) || []).length
}

function inspect(file) {
  const buffer = fs.readFileSync(file)
  const text = buffer.toString('utf8')
  if (!/[\u4e00-\u9fff]/.test(text)) return null
  if (buffer.length < 2000 || buffer.length > 80000) return null
  const cues = cueCount(text)
  if (cues < 10 || cues > 400) return null
  return { bytes: buffer.length, cues, sha256: createHash('sha256').update(buffer).digest('hex') }
}

const candidates = []
for (const videoDir of fs.readdirSync(PIPELINE)) {
  const dir = path.join(PIPELINE, videoDir)
  if (!fs.statSync(dir).isDirectory()) continue
  const files = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.toLowerCase().endsWith('.srt') && !/\.calib2?\.srt$/i.test(entry.name)) files.push(full)
    }
  }
  walk(dir)
  const ranked = files
    .map((file) => ({ file, info: inspect(file) }))
    .filter((entry) => entry.info)
    .sort((a, b) => a.info.bytes - b.info.bytes)
  if (ranked.length > 0) candidates.push({ videoDir, ...ranked[0] })
}

candidates.sort((a, b) => a.info.bytes - b.info.bytes)
const picked = candidates.slice(0, TARGET)
if (picked.length < TARGET) {
  console.error(`可用真实片源不足：${picked.length}/${TARGET}`)
  process.exit(1)
}

fs.rmSync(OUT, { recursive: true, force: true })
fs.mkdirSync(OUT, { recursive: true })
const entries = picked.map((entry, index) => {
  const name = `real_${String(index + 1).padStart(2, '0')}.srt`
  fs.copyFileSync(entry.file, path.join(OUT, name))
  return {
    file: `tools/fixtures/real/${name}`,
    source: path.relative(ENGINE, entry.file).replace(/\\/g, '/'),
    bytes: entry.info.bytes,
    cueCount: entry.info.cues,
    sha256: `sha256:${entry.info.sha256}`
  }
})
fs.writeFileSync(MANIFEST, `${JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), engineRoot: ENGINE, count: entries.length, files: entries }, null, 2)}\n`, 'utf8')
console.log(`real sources=${entries.length} bytes=${entries.reduce((sum, entry) => sum + entry.bytes, 0)}`)
console.log(`written: ${path.relative(ROOT, MANIFEST)}`)
