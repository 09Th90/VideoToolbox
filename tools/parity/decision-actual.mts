// @version 4.22.5

/**
 * 与 oracles/decision_oracle.py 同形输出的 TS 侧实现（用于差分对比）。
 * 运行：npx tsx tools/parity/decision-actual.mts
 */
import {
  collectDecisionModeAt,
  decisionEnabledOf,
  decisionModeIndex
} from '../../apps/desktop/src/shared/settings-v2'

const indexCases: unknown[] = ['shadow', 'assist', 'auto', 'off', 'SHADOW', ' shadow ', '', null, 'weird']

const collectCases: Array<[boolean, number]> = [
  [false, 0],
  [false, 2],
  [true, 0],
  [true, 1],
  [true, 2],
  [true, 5],
  [true, -1]
]

const enabledCases: Array<Record<string, unknown> | null> = [
  { decision_enabled: true, decision_mode: 'off' },
  { decision_enabled: false, decision_mode: 'auto' },
  { decision_mode: 'off' },
  { decision_mode: 'OFF' },
  { decision_mode: 'shadow' },
  {},
  null
]

/** Python 侧用 repr 当键：字符串带单引号，None 为 None。 */
const reprOf = (value: unknown): string => {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'string') return `'${value}'`
  return String(value)
}

const modeIndex: Record<string, number> = {}
for (const value of indexCases) modeIndex[reprOf(value)] = decisionModeIndex(value)

const out = {
  source: 'src/vt_app/settings_page.py',
  modeIndex,
  collect: collectCases.map(([enabled, index]) => ({
    enabled,
    index,
    mode: collectDecisionModeAt(enabled, index)
  })),
  enabledOf: enabledCases.map((cfg) => ({
    cfg,
    enabled: decisionEnabledOf({
      enabled: cfg && typeof cfg.decision_enabled === 'boolean' ? cfg.decision_enabled : undefined,
      mode:
        cfg && cfg.decision_mode !== undefined
          ? (String(cfg.decision_mode).trim().toLowerCase() as never)
          : undefined
    })
  }))
}

process.stdout.write(JSON.stringify(out, null, 2) + '\n')
