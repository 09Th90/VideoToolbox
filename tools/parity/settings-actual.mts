
/**
 * 设置差分门禁的 TS 侧执行器。
 *
 * 用真实的 services/settings + settings-store 产出结果，不做任何手写副本。
 * 用法：
 *   node --import tsx tools/parity/settings-actual.mts protocol
 *   node --import tsx tools/parity/settings-actual.mts get --seed <snapshot.json>
 *   node --import tsx tools/parity/settings-actual.mts patch <patch-json>
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  ASR_PROTOCOLS,
  asrProtocolLabel
} from '../../apps/desktop/src/shared/settings-schema'
import { getSettings, patchSettings } from '../../apps/desktop/src/main/services/settings'
import { invalidateSettingsStore } from '../../apps/desktop/src/main/services/settings-store'

function useTempStore(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-parity-settings-'))
  process.chdir(root)
  invalidateSettingsStore()
  return root
}

async function protocol(): Promise<unknown> {
  return {
    keys: [...ASR_PROTOCOLS],
    labels: ASR_PROTOCOLS.map((key) => asrProtocolLabel(key))
  }
}

async function get(seedFile?: string): Promise<unknown> {
  const root = useTempStore()
  try {
    if (seedFile) {
      const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8')) as {
        ai?: Record<string, unknown>
        asr?: Record<string, unknown>
        calib?: Record<string, unknown>
        dirs?: Record<string, unknown>
      }
      const store = {
        version: 1,
        ai: {
          enabled: seed.ai?.enabled ?? true,
          baseUrl: seed.ai?.baseUrl ?? '',
          textModel: seed.ai?.textModel ?? '',
          visionModel: seed.ai?.visionModel ?? '',
          // 门禁只关心 configured 状态，用一个占位密钥表达「已配置」。
          secret: seed.ai?.secretConfigured ? 'parity-placeholder' : '',
          contextTokens: seed.ai?.contextTokens ?? 0
        },
        asr: {
          mode: seed.asr?.mode ?? 'service',
          baseUrl: seed.asr?.baseUrl ?? '',
          model: seed.asr?.model ?? '',
          prompt: seed.asr?.prompt ?? '',
          protocol: seed.asr?.protocol ?? 'auto',
          language: seed.asr?.language ?? 'auto',
          diarize: seed.asr?.diarize ?? true,
          separate: seed.asr?.separate ?? false,
          localModel: seed.asr?.localModel ?? '',
          localModelDir: seed.asr?.localModelDir ?? '',
          secret: seed.asr?.secretConfigured ? 'parity-placeholder' : ''
        },
        calib: {
          chunkCues: seed.calib?.chunkCues ?? 400,
          maxChars: seed.calib?.maxChars ?? 60000,
          style: seed.calib?.style ?? '',
          thinking: seed.calib?.thinking ?? true,
          webEnabled: seed.calib?.webEnabled ?? true,
          reasoningEffort: seed.calib?.reasoningEffort ?? 'high',
          agentV3: seed.calib?.agentV3 ?? false
        },
        dirs: {
          download: seed.dirs?.downloadConfigured ? seed.dirs?.download ?? '' : '',
          dataRoot: ''
        }
      }
      fs.writeFileSync(path.join(root, 'settings.local.json'), JSON.stringify(store, null, 2), 'utf8')
      invalidateSettingsStore()
    }
    const result = await getSettings()
    return result
  } finally {
    process.chdir(os.tmpdir())
    invalidateSettingsStore()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function patch(patchJson: string): Promise<unknown> {
  const root = useTempStore()
  try {
    const result = await patchSettings(JSON.parse(patchJson) as never)
    return {
      ok: result.ok,
      code: result.ok ? null : result.code ?? null,
      issue: result.ok ? null : (result as { issue?: string }).issue ?? null,
      field: result.ok ? null : (result as { field?: string }).field ?? null
    }
  } finally {
    process.chdir(os.tmpdir())
    invalidateSettingsStore()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const [mode, ...rest] = process.argv.slice(2)
const seedIndex = rest.indexOf('--seed')
const seedFile = seedIndex >= 0 ? rest[seedIndex + 1] : undefined

const output =
  mode === 'protocol'
    ? await protocol()
    : mode === 'get'
      ? await get(seedFile)
      : mode === 'patch'
        ? await patch(rest[0] ?? '{}')
        : { error: `未知模式：${mode}` }
process.stdout.write(JSON.stringify(output, null, 2))
