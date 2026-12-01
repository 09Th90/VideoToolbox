/**
 * 旧字幕校准页的片源模式展示目录（12 项，保持 R3 顺序与文案）。
 *
 * 这里只有 UI 展示元数据（key / flag / name / label），不含任何术语表、
 * 上下文规则或替换算法；真正的校准数据与执行语义全部在 Python 引擎，
 * flag 原样交给 subtitle-service，由 Python 的 normalize_mode 归一。
 *
 * 独立成文件是因为旧 `calib-data.ts` 同时承担了术语表装载与编译，属于
 * TS 第二引擎的一部分，已在 I3 退役；这里仅保留展示目录。
 */
import type { CalibModeInfo } from './types'

export const LEGACY_CALIB_MODES: readonly CalibModeInfo[] = Object.freeze([
  { key: 'bi', flag: '', name: '中英双语', label: '中英双语（默认，BILINGUAL_TERMS）' },
  { key: 'ja', flag: '--ja', name: '日语原声·鸣潮', label: '日语原声·鸣潮（--ja）' },
  { key: 'jpe', flag: '--jpe', name: '日语原声·终末地', label: '日语原声·终末地（--jpe）' },
  { key: 'ko', flag: '--ko', name: '韩语原声·鸣潮', label: '韩语原声·鸣潮（--ko）' },
  { key: 'ak', flag: '--ak', name: '明日方舟', label: '明日方舟（--ak）' },
  { key: 'akko', flag: '--akko', name: '明日方舟·韩语', label: '明日方舟·韩语（--akko）' },
  { key: 'endo', flag: '--endo', name: '终末地', label: '终末地（--endo）' },
  { key: 'zho', flag: '--zho', name: '中文行专属', label: '中文行专属（--zho）' },
  { key: 'pgr', flag: '--pgr', name: '战双帕弥什', label: '战双帕弥什（--pgr）' },
  { key: 'pgren', flag: '--pgren', name: '战双英文原声', label: '战双英文原声（--pgren）' },
  { key: 'wwoc', flag: '--wwoc', name: '综合手游OST', label: '综合手游OST（--wwoc）' },
  { key: 'react', flag: '--react', name: '音乐点评', label: '音乐点评（--react）' }
])
