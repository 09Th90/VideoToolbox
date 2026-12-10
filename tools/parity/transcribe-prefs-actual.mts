// @version 4.22.5

/**
 * 差分门禁的 TS 侧：只打印共享常量，不碰 Electron / 配置。
 * 用法：node --import tsx tools/parity/transcribe-prefs-actual.mts
 */
import {
  TRANSCRIBE_ENGINE_MODES,
  TRANSCRIBE_LANGUAGE_LABELS,
  TRANSCRIBE_OUTPUT_FORMATS
} from '../../apps/desktop/src/shared/transcribe-prefs'

const payload = {
  languages: [...TRANSCRIBE_LANGUAGE_LABELS],
  formats: [...TRANSCRIBE_OUTPUT_FORMATS],
  engineModes: TRANSCRIBE_ENGINE_MODES.map((mode) => ({ value: mode.value, label: mode.label }))
}

process.stdout.write(JSON.stringify(payload, null, 2))
