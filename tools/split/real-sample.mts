// @version 4.22.5

/**
 * 真实 ffmpeg 样本证据：生成 4 秒素材 → 走 runSplitNative（copy + encode 各一遍），
 * 产物与清单落盘 .cache/round13/split/，供验收核对「非桩、真产物」。
 *
 * 用法：node --import tsx tools/split/real-sample.mts
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { runSplitNative } from '../../apps/desktop/src/main/services/split-native'

const ROOT = process.cwd()
const CACHE = path.join(ROOT, '.cache', 'round13', 'split')
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe'

fs.mkdirSync(CACHE, { recursive: true })

const source = path.join(CACHE, 'sample-src.mp4')
const make = spawnSync(
  FFMPEG,
  [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=4:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24',
    '-c:a', 'aac', '-shortest', source
  ],
  { encoding: 'utf8', windowsHide: true }
)
if (make.status !== 0) {
  console.error('素材生成失败：' + (make.stderr || '').slice(-400))
  process.exit(1)
}

const manifest: Record<string, unknown> = { source, generatedAt: new Date().toISOString(), runs: {} }

for (const mode of ['copy', 'encode'] as const) {
  const outDir = path.join(CACHE, `sample-${mode}`)
  const logs: string[] = []
  const result = await runSplitNative(
    { file: source, points: '00:00:01, 00:00:02.5', mode, out: outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE, onLog: (_s, text) => logs.push(text) }
  )
  manifest.runs[mode] = {
    ok: result.ok,
    status: result.status,
    error: result.error,
    result: result.result,
    logs
  }
}

fs.writeFileSync(path.join(CACHE, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
console.log(`样本证据已写入 ${CACHE}`)
console.log(JSON.stringify(manifest.runs, null, 2))
