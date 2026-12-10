// @version 4.22.5

import { sha256Hex } from '@vt/calib-memory'

/** 规划器主版本：进入 lineage 身份键，规划器换代即新谱系（v2 计划 §7.2 口径）。 */
export const PLANNER_MAJOR = 'v3'

/**
 * 谱系身份：锚定「原始源文件 + 片源模式 + 规划器主版本」。
 * 一校/二校产物是新 artifact，但 lineage 不变——这是「一校后重放不重跑一校」的根基。
 */
export function lineageId(anchorSha256: string, mode: string, plannerMajor: string = PLANNER_MAJOR): string {
  return sha256Hex(`${anchorSha256}:${mode}:${plannerMajor}`).slice(0, 16)
}

/** 工件身份：文件内容全量 sha256。改名/移动/复制不改变身份。 */
export function artifactId(content: Buffer | string): string {
  return sha256Hex(content)
}

export { cueAnchor, parseTiming, sha256Hex, textHash } from '@vt/calib-memory'