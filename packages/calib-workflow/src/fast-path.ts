// @version 4.26.0

import { isEnglishLine, type CalibCue } from './proposer.js'

/**
 * 0-Token 确定性快路径。
 *
 * 只做「绝对安全」的判断：一个块里没有任何可校准的文字行
 * （英文参考行只读；纯符号 / 音乐符号 / 数字 / 空行无需改写）时，
 * 直接以零改动提交，不调 LLM、不花 token。
 *
 * 任何含中文、日文假名、韩文等字母文字的行都进入正常校准流程，
 * 宁可多花一次调用，也不拿质量赌省 token。
 */

const HAS_LETTER = /\p{L}/u

/** 该行是否存在需要校准流程判断的文字（英文参考行只读，不算）。 */
export function isCalibratableLine(line: string): boolean {
  if (isEnglishLine(line)) return false
  return HAS_LETTER.test(line)
}

/** 块内所有 cue 都不含可校准文字行时为 true；空块返回 false（交给正常流程）。 */
export function isDeterministicallyCleanCues(cues: readonly CalibCue[]): boolean {
  if (!cues.length) return false
  for (const cue of cues) {
    for (const line of cue.lines) {
      if (isCalibratableLine(line)) return false
    }
  }
  return true
}