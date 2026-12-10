// @version 4.22.5

/**
 * 校准页「片源模式」展示目录 —— Python 引擎 `calib_core` 的 MODE_REGISTRY 快照。
 *
 * 数据真源在引擎 `src/calib_core/modes.py` 的 `MODE_REGISTRY`（配套 `_MODE_FLAGS` /
 * `_NO_SIMPLE_FLAG` 两张旗标表）。这里只保留 UI 展示元数据（key / flag / name /
 * label），不含术语表、上下文规则或替换算法；执行时把 key 原样交给
 * subtitle-service，由引擎 `normalize_mode` 归一。
 *
 * 旧版这份目录只抄了 v1 的 12 项文案：引擎 2026-11 起把变体键降级成「游戏-细类」
 * 子键（`ja` → `wuwa-ja`、`jpe` → `endo-ja`、`akko` → `ak-ko`、`pgren` → `pgr-en` …）
 * 并新增了多部作品，两边长期对不上。2026-12-02 按 MODE_REGISTRY 重新对齐为 35 项
 * （`fix-en` 由页面上的独立开关承担，故不入列）。
 *
 * 维护约定：引擎增删模式时同步本文件；顺序按「通用 → 鸣潮 → 终末地 → 明日方舟 →
 * 战双 → 其它作品」分组，组内保持引擎声明序，方便在长下拉里定位。
 *
 * flag 一栏是该模式在引擎 CLI 里的写法：注册了简单旗标的用 `--<key>`，只能经
 * `--mode` 进入的（`_NO_SIMPLE_FLAG`）写 `--mode <key>`。
 */
import type { CalibModeInfo } from './types'

export const CALIB_MODES: readonly CalibModeInfo[] = Object.freeze([
  // ---------------- 通用 ----------------
  { key: 'bi', flag: '', name: '中英双语', label: '中英双语（默认，BILINGUAL_TERMS）' },
  { key: 'react', flag: '--react', name: '音乐点评', label: '音乐点评（reaction / OST 点评）' },
  { key: 'zho', flag: '--zho', name: '中文行专属', label: '中文行专属（只套中文噪音表）' },
  { key: 'wwoc', flag: '--wwoc', name: '综合手游OST', label: '综合手游OST' },

  // ---------------- 鸣潮 ----------------
  { key: 'wuwa-ja', flag: '--mode wuwa-ja', name: '鸣潮 · 日语', label: '鸣潮 · 日语原声' },
  { key: 'wuwa-ko', flag: '--mode wuwa-ko', name: '鸣潮 · 韩语', label: '鸣潮 · 韩语原声' },
  { key: 'wuwa-40ko', flag: '--mode wuwa-40ko', name: '鸣潮 · 4.0韩语', label: '鸣潮 · 4.0 韩语' },
  { key: 'wuwa-40ign', flag: '--mode wuwa-40ign', name: '鸣潮 · 4.0IGN', label: '鸣潮 · 4.0 IGN' },
  {
    key: 'wuwa-40pv',
    flag: '--mode wuwa-40pv',
    name: '鸣潮 · 4.0新地区PV',
    label: '鸣潮 · 4.0 新地区 PV'
  },
  {
    key: 'wuwa-40reveal',
    flag: '--mode wuwa-40reveal',
    name: '鸣潮 · 4.0新联邦实机',
    label: '鸣潮 · 4.0 新联邦实机'
  },
  {
    key: 'wuwa-40anim',
    flag: '--mode wuwa-40anim',
    name: '鸣潮 · 4.0IGN实机',
    label: '鸣潮 · 4.0 IGN 实机 reaction'
  },
  {
    key: 'wuwa-40vs',
    flag: '--mode wuwa-40vs',
    name: '鸣潮 · 4.0对原神论战',
    label: '鸣潮 · 4.0 对原神论战'
  },
  {
    key: 'wuwa-showcase',
    flag: '--mode wuwa-showcase',
    name: '鸣潮 · 全角色战斗演示',
    label: '鸣潮 · 全角色战斗演示'
  },

  // ---------------- 终末地 ----------------
  { key: 'endo', flag: '--endo', name: '终末地', label: '终末地' },
  { key: 'endo-bi', flag: '--mode endo-bi', name: '终末地 · 双语', label: '终末地 · 双语' },
  { key: 'endo-ja', flag: '--mode endo-ja', name: '终末地 · 日语', label: '终末地 · 日语原声' },
  { key: 'endo-ko', flag: '--mode endo-ko', name: '终末地 · 韩语', label: '终末地 · 韩语' },

  // ---------------- 明日方舟 ----------------
  { key: 'ak', flag: '--ak', name: '明日方舟', label: '明日方舟' },
  { key: 'ak-ja', flag: '--mode ak-ja', name: '明日方舟 · 日语', label: '明日方舟 · 日语' },
  { key: 'ak-ko', flag: '--mode ak-ko', name: '明日方舟 · 韩语', label: '明日方舟 · 韩语' },
  {
    key: 'ak-arcaea',
    flag: '--mode ak-arcaea',
    name: '明日方舟 · Arcaea',
    label: '明日方舟 · Arcaea 联动'
  },

  // ---------------- 战双 ----------------
  { key: 'pgr', flag: '--pgr', name: '战双帕弥什', label: '战双帕弥什' },
  { key: 'pgr-en', flag: '--mode pgr-en', name: '战双 · 英文', label: '战双 · 英文原声' },
  { key: 'pgr-ja', flag: '--mode pgr-ja', name: '战双 · 日语', label: '战双 · 日语原声' },

  // ---------------- 其它作品 ----------------
  { key: 'hsr', flag: '--hsr', name: '崩坏：星穹铁道', label: '崩坏：星穹铁道' },
  { key: 'gfl2', flag: '--gfl2', name: '少女前线2：追放', label: '少女前线2：追放' },
  { key: 'limbus', flag: '--limbus', name: '边狱巴士', label: '边狱巴士' },
  { key: 'ff14', flag: '--ff14', name: '最终幻想14', label: '最终幻想14' },
  { key: 'ffrs', flag: '--ffrs', name: '最终幻想：共鸣', label: '最终幻想：共鸣' },
  { key: 'pbz', flag: '--pbz', name: '影之刃零', label: '影之刃零' },
  { key: 'ssv', flag: '--ssv', name: '星之救援者', label: '星之救援者' },
  { key: 'tga26', flag: '--tga26', name: 'TGA 2026', label: 'TGA 2026 游戏大奖' },
  { key: 'pkm', flag: '--pkm', name: '宝可梦城镇主题', label: '宝可梦城镇主题' },
  { key: 'wwm', flag: '--mode wwm', name: '燕云十六声', label: '燕云十六声' },
  { key: 'zel', flag: '--zel', name: '塞尔达传说', label: '塞尔达传说' }
])
