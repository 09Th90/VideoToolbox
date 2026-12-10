// @version 4.22.5

/**
 * library 原生迁移的 TS actual（与 oracles/library_oracle.py 同形输出，用于差分）。
 *
 * 运行：node --import tsx tools/parity/library-actual.mts
 * 环境：VT_PARITY_FIXTURE（共享媒体目录）、VT_DATA_ROOT（临时数据根）。
 */
import fs from 'node:fs'
import path from 'node:path'

import { thumbCacheName } from '../../apps/desktop/src/main/services/library-core'
import { runLibraryScan } from '../../apps/desktop/src/main/services/library-native'

const fixture = process.env.VT_PARITY_FIXTURE
const dataRoot = process.env.VT_DATA_ROOT
if (!fixture || !dataRoot) {
  console.error('缺少 VT_PARITY_FIXTURE / VT_DATA_ROOT')
  process.exit(2)
}

async function main(): Promise<void> {
  const scan = await runLibraryScan(fixture, { dataRoot })
  if (!scan.ok) {
    console.error(`TS scan 失败：${scan.error.code} ${scan.error.message}`)
    process.exit(2)
  }

  const videos = scan.result.videos.map((v) => ({
    path: v.path,
    name: v.name,
    size: v.size,
    durationSec: v.durationSec,
    thumbPath: v.thumbPath,
    thumbFile: path.basename(v.thumbPath),
    thumbExists: v.thumbExists
  }))

  const sampleNames = [
    path.join(fixture, 'a 视频(1).mp4'),
    path.join(fixture, 'B 片段.MKV'),
    path.join(fixture, '中文 名称.avi'),
    path.join(fixture, '子目录', 'c 镜头.mov'),
    path.join(fixture, '超长文件名测试_这是一个非常长的视频文件名用来验证截取六十字符上限_结尾.webm'),
    path.join(fixture, 'dash-dot.name.mkv'),
    path.join(fixture, 'under_score_01.avi'),
    path.join(fixture, '空格 与 括号 (副本).mp4'),
    path.join(fixture, 'emoji 配乐★.flv')
  ]
  const thumbNames = sampleNames.map((file) => {
    const abs = path.resolve(file)
    let mtimeMs: number | undefined
    try {
      mtimeMs = fs.statSync(abs).mtimeMs
    } catch {
      mtimeMs = undefined
    }
    return { file: abs, name: thumbCacheName(abs, mtimeMs) }
  })

  const out = {
    scan: { videos, count: scan.result.count, totalBytes: scan.result.totalBytes },
    thumbNames
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n')
}

await main()
