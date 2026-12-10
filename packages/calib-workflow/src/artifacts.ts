// @version 4.22.5

import fs from 'node:fs'
import path from 'node:path'

/**
 * 校准产物命名链（一校 → 二校）。
 *
 * 工程里所有校准产物都靠后缀自证身份：
 * - `.calib`            一校产物（机械校准 / AI 一校 / v2 作业默认落点）；
 * - `.calib2`…`.calib9` 二校及之后的产物（`readCalibrationChain` 也接受手写的层数）；
 * - `.r2`/`.r3`          v3 轮次产物（R2 = 二校）；
 * - `.ai`               subtitle-service `calibrate-ai` 产物；
 * - 末尾 `(2)`/`(3)`     `uniquePath` 去重后缀，必须连同后缀一起看待。
 *
 * 存在的意义：作业起轮前先读这条链。用户把一校产物再丢进校准，必须按
 * 「二校（从该产物起步）」执行，而不是当成新源重跑一校（否则已采纳的改动会
 * 被重做一遍，甚至被改回错形）。
 */

export interface CalibrationArtifactChain {
  /** 用户选中的输入文件（原样保留，未 resolve）。 */
  path: string
  /** 链首原始源：剥掉全部校准后缀后的路径（文件不一定还在）。 */
  rootPath: string
  /** 已完成的校准层数：0 = 原始源，1 = 一校产物，2 = 二校产物。 */
  passes: number
  /** 应当执行的轮次号：1 = 一校；>=2 一律按二校（引擎 round>=3 会进只读，绝不能自动给）。 */
  round: number
  /** 是否已校产物（passes > 0）。 */
  calibrated: boolean
  /** 从内到外命中的后缀标记，如 ['.calib', '.calib']。 */
  markers: string[]
}

interface MarkerRule {
  /** 必须锚定在去掉 `(n)` 去重后缀之后的干名末尾。 */
  pattern: RegExp
  passes: (hit: RegExpExecArray) => number
}

const UNIQUE_SUFFIX = /\(\d+\)$/

const MARKER_RULES: readonly MarkerRule[] = [
  { pattern: /\.calib([2-9])$/i, passes: (hit) => Number(hit[1]) },
  { pattern: /\.calib$/i, passes: () => 1 },
  { pattern: /\.r([2-9])$/i, passes: () => 1 },
  { pattern: /\.ai$/i, passes: () => 1 }
]

/** 读路径的校准链身份（纯字符串运算，不碰文件系统）。 */
export function readCalibrationChain(filePath: string): CalibrationArtifactChain {
  const ext = path.extname(filePath)
  const dir = path.dirname(filePath)
  let stem = ext ? path.basename(filePath, ext) : path.basename(filePath)
  const markers: string[] = []
  let passes = 0

  for (;;) {
    const trimmed = stem.replace(UNIQUE_SUFFIX, '')
    const rule = MARKER_RULES.find((item) => item.pattern.test(trimmed))
    if (!rule) {
      stem = trimmed
      break
    }
    const hit = rule.pattern.exec(trimmed) as RegExpExecArray
    passes += rule.passes(hit)
    markers.unshift(hit[0])
    stem = trimmed.slice(0, trimmed.length - hit[0].length)
  }

  const rootPath = path.join(dir, stem + ext)
  return {
    path: filePath,
    rootPath,
    passes,
    round: Math.min(passes + 1, 2),
    calibrated: passes > 0,
    markers
  }
}

/** 下一轮产物落点：一校产物 → `<根名>.calib2.srt`；原始源 → `<根名>.calib.srt`。 */
export function nextRoundArtifactPath(filePath: string): string {
  const chain = readCalibrationChain(filePath)
  const ext = path.extname(chain.rootPath) || '.srt'
  const stem = path.basename(chain.rootPath, path.extname(chain.rootPath))
  return path.join(path.dirname(chain.rootPath), `${stem}${chain.calibrated ? '.calib2' : '.calib'}${ext}`)
}

/**
 * 二校起点：优先取最靠近根的一层校准产物。
 *
 * 用户手里常有 `.calib.srt` 和 `.calib.calib.srt` 两份（后者的来历正是本轮要修的 bug），
 * 二校必须以**真正的**一校稿为起点，而不是在那份被重复一校过的副本上继续叠。
 * 只有在靠根的一层缺失时才退回复用更深层产物（文件被挪走/删掉的兜底）。
 */
export function preferredResumeArtifact(filePath: string): string | undefined {
  const chain = readCalibrationChain(filePath)
  if (!chain.calibrated) return undefined
  const ext = path.extname(chain.rootPath) || '.srt'
  const stem = path.basename(chain.rootPath, path.extname(chain.rootPath))
  const dir = path.dirname(chain.rootPath)
  for (let depth = 1; depth <= chain.markers.length; depth += 1) {
    const candidate = path.join(dir, `${stem}${chain.markers.slice(0, depth).join('')}${ext}`)
    if (fs.existsSync(candidate)) return candidate
  }
  return undefined
}
