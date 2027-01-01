
/**
 * 第二轮设置契约测试（纯 Node + tsx，不启动 Electron、不发起网络请求）。
 *
 * 覆盖：
 * 1. 真实分片 3 组 / 15 字段可解析、合并无问题；
 * 2. 每个 key 只属于一个分区、只在 settings/feature.json 声明一次；
 * 3. 设置补丁只打包本分区；密钥保留 / 更新 / 清除；
 * 4. 新设置服务：fake runner 验证 stdin-only 密钥、单源路由、返回值脱敏；
 * 5. 非法补丁本地拒绝；不触碰真实 ai_config.json / config.local.json。
 *
 * 运行：npm run test:settings
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_CONFIG } from '../../apps/desktop/src/shared/defaults'
import {
  ASR_PROTOCOLS,
  CALIB_SETTINGS_EFFORTS,
  CALIB_SETTINGS_STYLES
} from '../../apps/desktop/src/shared/settings-schema'
import { parseFeatureManifest } from '../../apps/desktop/src/renderer/src/app/feature-manifest'
import { assembleSettingsModel } from '../../apps/desktop/src/renderer/src/features/settings/schema/assemble'
import { parseSettingsFragment } from '../../apps/desktop/src/renderer/src/features/settings/schema/parse'
import {
  buildConfigPatch,
  buildSettingsPatch,
  defaultsOf,
  isGroupDirty,
  readSnapshotValue,
  validateConfigFields
} from '../../apps/desktop/src/renderer/src/features/settings/runtime/config'
import {
  SETTINGS_PYTHON_ONLY_KEYS,
  routeOfGroup
} from '../../apps/desktop/src/renderer/src/features/settings/runtime/routes'
import {
  maskedDisplay,
  redactSettings,
  SECRET_MASK as RENDERER_SECRET_MASK
} from '../../apps/desktop/src/renderer/src/features/settings/runtime/secret'
import type { SettingsField, SettingsFragment } from '../../apps/desktop/src/renderer/src/features/settings/schema/types'
import {
  SECRET_MASK as SERVICE_SECRET_MASK,
  getSettings,
  patchSettings,
  testSettings
} from '../../apps/desktop/src/main/services/settings'
import { invalidateSettingsStore } from '../../apps/desktop/src/main/services/settings-store'
import type { PythonCliOutcome, PythonCliRunner } from '../../apps/desktop/src/main/services/python-cli'
import {
  CALIB_MIGRATION_MARKER,
  migrateCalibSettings,
  planCalibMigration,
  runCalibSettingsMigration,
  type CalibMigrationSource
} from '../../apps/desktop/src/main/services/calib-migration'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const FEATURES_DIR = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features')
const SETTINGS_DIR = path.join(FEATURES_DIR, 'settings')
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])

type Owner = { id: string; settings: string[] }
type LoadedModel = {
  owners: Owner[]
  fragments: SettingsFragment[]
  model: ReturnType<typeof assembleSettingsModel>
  settingsManifest: Owner
}

type RunnerCall = {
  args: string[]
  stdin?: string
  timeoutMs?: number
}

type RecordingRunner = {
  runner: PythonCliRunner
  calls: RunnerCall[]
}

function readJson<T = unknown>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

function walk(dir: string, exts: Set<string> = SOURCE_EXTS): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'out' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, exts))
    else if (entry.isFile() && exts.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

function isTestFile(file: string): boolean {
  return /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file)
}

function listFeatureOwners(): Owner[] {
  return fs
    .readdirSync(FEATURES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => {
      const manifestPath = path.join(FEATURES_DIR, entry.name, 'feature.json')
      if (!fs.existsSync(manifestPath)) return null
      const manifest = readJson<{ id?: string; settings?: string[] }>(manifestPath)
      return {
        id: String(manifest.id ?? entry.name),
        settings: Array.isArray(manifest.settings) ? manifest.settings : []
      }
    })
    .filter((owner): owner is Owner => owner !== null)
}

function listFragments(): { file: string; raw: unknown }[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(FEATURES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    for (const dirName of ['groups', 'settings']) {
      const dir = path.join(FEATURES_DIR, entry.name, dirName)
      if (!fs.existsSync(dir)) continue
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('.json')) files.push(path.join(dir, file))
      }
    }
  }
  return files.sort().map((file) => ({ file, raw: readJson(file) }))
}

function loadModel(): LoadedModel {
  const owners = listFeatureOwners()
  const settingsManifest = owners.find((owner) => owner.id === 'settings')
  assert.ok(settingsManifest, '缺少 settings/feature.json')

  const fragments: SettingsFragment[] = []
  for (const { file, raw } of listFragments()) {
    const parsed = parseSettingsFragment(raw, file)
    assert.equal(parsed.ok, true, `分片解析失败：${file} ${parsed.issues.map((issue) => issue.message).join('；')}`)
    assert.deepEqual(parsed.issues, [], `真实分片不应有问题：${file}`)
    fragments.push(parsed.fragment)
  }

  const model = assembleSettingsModel(fragments, owners)
  return { owners, fragments, model, settingsManifest }
}

function fieldOf(model: ReturnType<typeof assembleSettingsModel>, key: string): SettingsField {
  for (const group of model.groups) {
    const field = group.fields.find((item) => item.key === key)
    if (field) return field
  }
  throw new Error('模型里没有字段：' + key)
}

function sectionOf(key: string): string {
  return key.split('.')[0]
}

function sentinel(field: SettingsField): string | boolean | number {
  if (field.type === 'boolean') return !(field.defaultValue === true)
  if (field.type === 'number') {
    const min = field.min ?? 1
    const max = field.max ?? min + 1
    return field.defaultValue === min ? Math.min(min + 1, max) : min
  }
  if (field.type === 'enum') {
    const other = field.options.find((option) => option.value !== field.defaultValue)
    if (other) return other.value
  }
  return 'https://settings-test.local/value'
}

function recordingRunner(
  handler: (call: RunnerCall) => PythonCliOutcome | Promise<PythonCliOutcome>
): RecordingRunner {
  const calls: RunnerCall[] = []
  const runner: PythonCliRunner = async (request) => {
    const call: RunnerCall = {
      args: [...request.args],
      stdin: request.stdin,
      timeoutMs: request.timeoutMs
    }
    calls.push(call)
    return handler(call)
  }
  return { runner, calls }
}

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function jsonOutcome(payload: unknown): PythonCliOutcome {
  return outcome({ stdout: JSON.stringify(payload) })
}

/** Python 侧 v1 成功信封：三个分区齐全，且故意夹带明文 key，验证服务会丢弃。 */
function snapshotPayload(secret = 'sk-fixture-secret-1234') {
  return {
    ok: true,
    settings: {
      dirs: { download: 'D:/downloads', dataRoot: 'D:/data' },
      ai: {
        enabled: true,
        key: secret,
        secretConfigured: true,
        configured: true,
        baseUrl: 'https://example.test/v1',
        textModel: 'glm-4.7-flash',
        visionModel: 'glm-4.6v-flash'
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://asr.test/v1',
        key: secret + '-asr',
        secretConfigured: true,
        configured: true,
        model: 'whisper-1',
        prompt: '',
        protocol: 'auto',
        language: 'auto',
        smartSplit: true,
        wordTimestamps: false,
        localModel: '',
        localModelDir: ''
      }
    }
  }
}

function assertNoPlaintext(value: unknown, secret: string, where: string): void {
  assert.equal(JSON.stringify(value).includes(secret), false, `${where} 出现明文密钥`)
}

test('设置 schema：真实分片 6 组 / 29 字段，无解析或归属问题', () => {
  const { model } = loadModel()
  assert.deepEqual(model.issues, [], '真实分片合并不应有 issue')
  assert.ok(model.groups.length >= 6, `分组数 ${model.groups.length} < 6`)
  assert.ok(model.keys.length >= 29, `字段数 ${model.keys.length} < 29`)
  for (const id of ['dirs', 'ai', 'asr', 'calib', 'translate', 'ui']) {
    assert.ok(model.groups.some((group) => group.id === id), `缺少分组 ${id}`)
  }
})

test('设置 schema：每个 key 都在默认配置里，且 settings/feature.json 无遗漏 / 无多余', () => {
  const { model, settingsManifest } = loadModel()
  for (const key of model.keys) {
    // calib / hermes 字段由设置服务（原生 settings-store）持有，不在 TS 旧 AppConfig 里；白名单只放行精确拼写。
    if (SETTINGS_PYTHON_ONLY_KEYS.has(key)) {
      const section = key.split('.')[0]
      assert.ok(section === 'calib' || section === 'hermes', `Python 独占键只允许 calib / hermes：${key}`)
      continue
    }
    const [section, field] = key.split('.')
    const sectionValue = (DEFAULT_CONFIG as unknown as Record<string, Record<string, unknown>>)[section]
    assert.ok(
      sectionValue && Object.prototype.hasOwnProperty.call(sectionValue, field),
      `key 不在 DEFAULT_CONFIG：${key}`
    )
  }
  assert.deepEqual(
    [...settingsManifest.settings].sort(),
    [...model.keys].sort(),
    'settings/feature.json 的 settings 必须与声明式模型一一对应'
  )
})

test('设置 schema：每个分组只写一个配置分区（AI / ASR / dirs 不混写）', () => {
  const { model } = loadModel()
  // calib 与 calibAdvanced 同属校准分区：v4.29 起界面合并为单一 calib 分组。
  const partitionOf = (key: string): string => {
    const section = sectionOf(key)
    return section === 'calibAdvanced' ? 'calib' : section
  }
  for (const group of model.groups) {
    const sections = new Set(group.fields.map((field) => partitionOf(field.key)))
    assert.equal(sections.size, 1, `分组 ${group.id} 跨分区：${[...sections].join(', ')}`)
    assert.ok([...sections][0].length > 0, `分组 ${group.id} 缺少分区`)
  }
})

test('设置密钥契约：所有 key / secret / token 字段必须声明为 secret，且默认值为空', () => {
  const { model } = loadModel()
  const secretKeys = model.keys.filter((key) => /(^|\.)(key|secret|token|password)$/i.test(key))
  assert.ok(secretKeys.includes('ai.key'), '缺少 ai.key')
  assert.ok(secretKeys.includes('asr.key'), '缺少 asr.key')
  for (const key of secretKeys) {
    const field = fieldOf(model, key)
    assert.equal(field.type, 'secret', `${key} 必须是 secret 类型`)
    assert.equal(field.defaultValue, '', `${key} 默认值不得写入真实密钥`)
  }
})

test('设置 canonical schema：渲染层分片选项与 shared/settings-schema 完全一致', () => {
  const { model } = loadModel()
  const fieldOf = (key: string) => {
    const field = model.keys.includes(key)
      ? model.groups.flatMap((group) => group.fields).find((item) => item.key === key)
      : undefined
    assert.ok(field, `缺少字段 ${key}`)
    return field
  }
  const optionValues = (key: string) =>
    (fieldOf(key).options ?? []).map((option) => String(option.value))

  assert.deepEqual(optionValues('asr.protocol'), [...ASR_PROTOCOLS])
  // 渲染层用 auto 字符串作为 '' 的哨兵选项，写回补丁时再映射回 canonical 空串。
  assert.deepEqual(optionValues('calib.style'), ['auto', 'term-locked', 'rewrite'])
  assert.deepEqual(optionValues('calib.reasoningEffort'), [...CALIB_SETTINGS_EFFORTS])

  const contract = readJson<any>(path.join(ROOT, 'contracts', 'settings-service.schema.json'))
  assert.deepEqual(contract.$defs.CalibStyle.enum, [...CALIB_SETTINGS_STYLES])
  assert.deepEqual(contract.$defs.CalibEffort.enum, [...CALIB_SETTINGS_EFFORTS])
  assert.deepEqual(contract.$defs.AsrPatch.properties.protocol.enum, [...ASR_PROTOCOLS])
  assert.equal('key' in contract.$defs.AiPatch.properties, false, 'AiPatch 不得保留旧 key 别名')
  assert.equal('key' in contract.$defs.AsrPatch.properties, false, 'AsrPatch 不得保留旧 key 别名')
})

test('设置 schema：translate 组已经是声明式字段（number + 联合类型枚举）', () => {
  const { model } = loadModel()
  const group = model.groups.find((item) => item.id === 'translate')
  assert.ok(group, '缺少 translate 分组')

  const service = fieldOf(model, 'translate.service')
  assert.equal(service.type, 'enum')
  assert.deepEqual(
    service.options.map((option) => option.value).sort(),
    ['bing', 'deepl', 'deeplx', 'google'],
    'translate.service 的 options 必须与 TranslateService 联合类型一一对应'
  )

  const threads = fieldOf(model, 'translate.threads')
  assert.equal(threads.type, 'number', 'translate.threads 必须是 number 类型')
  assert.equal(typeof threads.defaultValue, 'number')
  assert.equal(threads.min, 1)
  assert.equal(threads.max, 16)
  assert.equal(threads.step, 1)

  const target = fieldOf(model, 'translate.target')
  assert.equal(target.type, 'enum')
  assert.ok(target.options.length >= 2)
})

test('设置写回：number 原样写入 config，越界 / 非法枚举在本地被拦下', () => {
  const { model } = loadModel()
  const group = model.groups.find((item) => item.id === 'translate')
  assert.ok(group)
  const base = defaultsOf(group.fields)

  const ok = buildConfigPatch(group.fields, { ...base, 'translate.threads': 8 }, base)
  assert.deepEqual((ok as any)?.translate?.threads, 8, 'number 必须原样写入，不能转成字符串')
  assert.equal(typeof (ok as any)?.translate?.threads, 'number')

  assert.equal(
    validateConfigFields(group.fields, { ...base, 'translate.service': 'youdao' }),
    '翻译服务：只能取 bing / deepl / deeplx / google 之一，当前是「youdao」。',
    '联合类型枚举必须按 options 收窄'
  )
  assert.ok(
    validateConfigFields(group.fields, { ...base, 'translate.threads': 0 }),
    '小于 min 的线程数必须被拦下'
  )
  assert.ok(
    validateConfigFields(group.fields, { ...base, 'translate.threads': 17 }),
    '大于 max 的线程数必须被拦下'
  )
  assert.equal(validateConfigFields(group.fields, base), null, '默认值必须是合法草稿')
})

test('设置 schema：ui 组的主题色必须是合法色值（走 config 路由）', () => {
  const { model } = loadModel()
  const group = model.groups.find((item) => item.id === 'ui')
  assert.ok(group, '缺少 ui 分组')
  assert.equal(routeOfGroup(group), 'config', 'ui 组应走 config.save')

  const accent = fieldOf(model, 'ui.accent')
  assert.equal(accent.type, 'enum')
  assert.ok(accent.options.length >= 2, '主题色需要至少两个可选值')

  const base = defaultsOf(group.fields)
  const ok = buildConfigPatch(group.fields, { ...base, 'ui.accent': '#3b82f6' }, base)
  assert.deepEqual((ok as any)?.ui?.accent, '#3b82f6', '合法色值应原样写入')

  assert.ok(
    validateConfigFields(group.fields, { ...base, 'ui.accent': '#123456' }),
    '未声明的色值必须被本地校验拦下'
  )
  assert.ok(
    validateConfigFields(group.fields, { ...base, 'ui.scale': '133' }),
    '未声明的缩放档位必须被本地校验拦下'
  )
})

test('设置补丁：每组只打包本分区，不触碰其他分区（数据根走顶层 dataRoot）', () => {
  const { model } = loadModel()
  for (const group of model.groups) {
    const effective = defaultsOf(group.fields)
    const draft = { ...effective }
    const route = routeOfGroup(group)
    const target =
      group.id === 'calib'
        ? (group.fields.find((field) => field.key === 'calib.webEnabled') ?? group.fields[0])
        : group.id === 'translate'
          ? (group.fields.find((field) => field.key === 'translate.service') ?? group.fields[0])
          : (group.fields.find((field) => field.type === 'string' && !field.visibleWhen) ?? group.fields[0])
    draft[target.key] = sentinel(target)

    // 翻译组走 config.save：补丁必须只含 translate 分区，且不生成 SettingsPatch。
    if (route === 'config') {
      const section = target.key.split('.')[0]
      const configPatch = buildConfigPatch(group.fields, draft, effective)
      assert.ok(configPatch, `分组 ${group.id} 应生成 config 补丁`)
      assert.deepEqual(Object.keys(configPatch), [section], `分组 ${group.id} 只允许写 ${section} 分区`)
      assert.equal(
        (configPatch as Record<string, Record<string, unknown>>)[section][target.key.split('.')[1]],
        draft[target.key],
        `分组 ${group.id} 的补丁值必须与草稿一致（含 number 类型）`
      )
      assert.equal(
        buildSettingsPatch(group.fields, draft, effective),
        null,
        `分组 ${group.id} 走 config，不得生成 SettingsPatch`
      )
      continue
    }

    // 传 effective 模拟界面：只提交本组改动，未改的默认数据根不得混入。
    const patch = buildSettingsPatch(group.fields, draft, effective)
    assert.ok(patch, `分组 ${group.id} 应生成补丁`)
    assert.deepEqual(Object.keys(patch), [group.id], `分组 ${group.id} 只允许写 ${group.id} 分区`)
    const expectedKeys =
      target.key === 'dirs.dataRoot' ? [] : [target.key.split('.')[1]]
    assert.deepEqual(
      Object.keys((patch as Record<string, Record<string, unknown>>)[group.id]).sort(),
      expectedKeys,
      `分组 ${group.id} 的补丁字段应为「非空字段 + 非空密钥」`
    )
  }

  const dirsGroup = model.groups.find((group) => group.id === 'dirs')
  assert.ok(dirsGroup, '缺少 dirs 分组')
  const dirsDefaults = defaultsOf(dirsGroup.fields)

  const movedRoot = buildSettingsPatch(
    dirsGroup.fields,
    { ...dirsDefaults, 'dirs.dataRoot': 'D:/new-data-root' },
    dirsDefaults
  )
  assert.deepEqual((movedRoot as any)?.dataRoot, { path: 'D:/new-data-root', migrate: false })

  const activeRoot = { ...dirsDefaults, 'dirs.dataRoot': 'D:/current-root' }
  const resetRoot = buildSettingsPatch(
    dirsGroup.fields,
    { ...activeRoot, 'dirs.dataRoot': '' },
    activeRoot
  )
  assert.deepEqual((resetRoot as any)?.dataRoot, { reset: true, migrate: false })

  const migratedRoot = buildSettingsPatch(
    dirsGroup.fields,
    { ...dirsDefaults, 'dirs.dataRoot': 'D:/migrated-root' },
    dirsDefaults,
    { 'dirs.dataRoot': true }
  )
  assert.deepEqual((migratedRoot as any)?.dataRoot, { path: 'D:/migrated-root', migrate: true })
})

test('设置补丁：密钥留空整键省略（保留），非空才更新；清除由服务层 clearSecret 完成', () => {
  const { model } = loadModel()
  const aiGroup = model.groups.find((group) => group.id === 'ai')
  assert.ok(aiGroup)
  const base = defaultsOf(aiGroup.fields)

  const retained = buildSettingsPatch(aiGroup.fields, { ...base, 'ai.key': '' })
  assert.ok(retained)
  assert.equal(
    Object.prototype.hasOwnProperty.call((retained as Record<string, Record<string, unknown>>).ai, 'secret'),
    false,
    '留空表示保留旧值，必须整键省略，不能把空串写回'
  )

  const updated = buildSettingsPatch(aiGroup.fields, { ...base, 'ai.key': 'sk-updated-value' })
  assert.ok(updated)
  const updatedAi = (updated as Record<string, Record<string, unknown>>).ai
  assert.equal(updatedAi.secret, 'sk-updated-value')
  assert.equal(Object.prototype.hasOwnProperty.call(updatedAi, 'key'), false, '表单 key 不得进入 canonical 补丁')

  const cleared = buildSettingsPatch(
    aiGroup.fields,
    { ...base, 'ai.key': '' },
    base,
    undefined,
    { 'ai.key': true }
  )
  assert.ok(cleared, '显式清除标记即使草稿为空也必须生成补丁')
  const clearedAi = (cleared as Record<string, Record<string, unknown>>).ai
  assert.equal(clearedAi.clearSecret, true)
  assert.equal(Object.prototype.hasOwnProperty.call(clearedAi, 'secret'), false, '清除不能把空串当成新密钥发回')
  assert.equal(Object.prototype.hasOwnProperty.call(clearedAi, 'key'), false, '清除补丁不得使用旧 key 别名')
})

test('AI 上下文窗口手动覆盖（number）不被补丁 / 快照读写丢弃', () => {
  // 只读 ai.json（不走 loadModel 全量合并，避免受其它分片在制状态影响）。
  const aiFragmentPath = path.join(SETTINGS_DIR, 'groups', 'ai.json')
  const parsed = parseSettingsFragment(readJson(aiFragmentPath), aiFragmentPath)
  assert.equal(parsed.ok, true, `ai.json 解析失败：${parsed.issues.map((issue) => issue.message).join('；')}`)
  const aiGroup = parsed.fragment.groups.find((group) => group.id === 'ai')
  assert.ok(aiGroup, '缺少 ai 分组')
  const field = aiGroup.fields.find((item) => item.key === 'ai.contextTokens')
  assert.ok(field, '缺少 ai.contextTokens 字段')
  assert.equal(field.type, 'number')

  const effective = defaultsOf(aiGroup.fields)
  const draft = { ...effective, 'ai.contextTokens': 512000 }
  assert.equal(isGroupDirty(aiGroup.fields, draft, effective), true)
  const patch = buildSettingsPatch(aiGroup.fields, draft, effective)
  assert.ok(patch, '数值型 ai.contextTokens 改动必须生成补丁（此前被 typeof 过滤成空补丁）')
  assert.equal((patch as Record<string, Record<string, unknown>>).ai.contextTokens, 512000)

  // 服务端快照回读：contextTokens 是 number，不得被 readSnapshotValue 当成非法类型丢掉，
  // 否则生效值永远回落到默认 0、保存成功后仍判「有未保存的改动」。
  const snapshot = { ai: { contextTokens: 512000 }, asr: {}, dirs: {}, calib: {} }
  const readBack = readSnapshotValue(
    snapshot as unknown as Parameters<typeof readSnapshotValue>[0],
    'ai.contextTokens'
  )
  assert.equal(readBack, 512000)
  const effectiveFromServer = { ...effective, 'ai.contextTokens': readBack ?? 0 }
  const draftAfterReload = { ...effectiveFromServer }
  assert.equal(isGroupDirty(aiGroup.fields, draftAfterReload, effectiveFromServer), false)
})

test('密钥展示：默认掩码，空值不显示圆点；redactSettings 覆盖嵌套密钥', () => {
  const secret = 'sk-secret-value'
  assert.equal(RENDERER_SECRET_MASK, SERVICE_SECRET_MASK, '渲染层与服务层掩码必须一致')
  assert.equal(maskedDisplay(secret, false), RENDERER_SECRET_MASK)
  assert.equal(maskedDisplay('', false), '')
  assert.equal(maskedDisplay(secret, true), secret)

  const redacted = redactSettings({
    ai: { key: secret, baseUrl: 'https://example.local' },
    asr: { key: secret },
    token: secret,
    nested: [{ password: secret, label: 'x' }]
  }) as Record<string, any>
  assert.equal(redacted.ai.key, '***')
  assert.equal(redacted.ai.baseUrl, 'https://example.local')
  assert.equal(redacted.asr.key, '***')
  assert.equal(redacted.token, '***')
  assert.equal(redacted.nested[0].password, '***')
})

test('单源路由：设置积木不直连 config:set、不直接写文件、不碰裸 IPC', () => {
  const files = walk(SETTINGS_DIR).filter((file) => !file.includes(`${path.sep}verify${path.sep}`))
  for (const file of files) {
    const text = read(file)
    const rel = path.relative(ROOT, file)
    assert.equal(/\.configSet\s*\(/.test(text), false, `${rel} 绕过壳层直连 config:set`)
    assert.equal(/\bipcRenderer\b/.test(text), false, `${rel} 出现 ipcRenderer`)
    assert.equal(
      /\.(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\(/.test(text),
      false,
      `${rel} 直接写文件`
    )
  }
})

test('单源路由：生产源码不出现 Python ai_config.json 第二配置源（一次性迁移除外）', () => {
  // 唯一例外：R5 的 calib 一次性迁移必须读目标原始 JSON 才能区分「已配置」与
  // 「Python 默认值」；该文件只读、只补缺键、且由独立迁移测试覆盖。
  // 例外只允许**只读**桥接：calib 一次性迁移读目标原始 JSON 区分「已配置」与
  // 「Python 默认值」；calib-job-ipc 读同一份 JSON 拿真实模型名与思考开关，
  // 否则日志会报出根本没被调用的模型；harness 仅在原生 settings-store 为空时
  // 回退读取旧版 ai_config.json 供外部联调桥接。三处都不写该文件。
  const MIGRATION_ALLOWLIST = [
    path.join('apps', 'desktop', 'src', 'main', 'services', 'calib-migration.ts'),
    path.join('apps', 'desktop', 'src', 'main', 'services', 'calib-job-ipc.ts'),
    path.join('apps', 'desktop', 'src', 'main', 'harness', 'index.ts')
  ]
  const files = walk(path.join(ROOT, 'apps', 'desktop', 'src')).filter((file) => !isTestFile(file))
  for (const file of files) {
    const rel = path.relative(ROOT, file)
    if (MIGRATION_ALLOWLIST.includes(rel)) continue
    assert.equal(read(file).includes('ai_config.json'), false, `${rel} 引用了 ai_config.json`)
  }

  const migration = read(path.join(ROOT, MIGRATION_ALLOWLIST[0]))
  assert.equal(
    migration.split('ai_config.json').length - 1,
    1,
    'calib 一次性迁移只能有一处 ai_config.json 目标路径常量'
  )
})

test('单源路由：设置服务走原生 settings-store，不引用旧 config 服务、不调用 Python', () => {
  const serviceFile = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'settings.ts')
  const service = read(serviceFile)
  assert.match(service, /from '\.\/settings-store'/, '设置服务必须读写原生 settings-store')
  assert.equal(service.includes('ai_config.json'), false, '设置服务不得直接读写 ai_config.json')
  assert.equal(/\bupdateConfig\b|\bgetConfig\b/.test(service), false, '设置服务不得回落到旧 config 服务')
  assert.equal(/from '\.\/python-cli'/.test(service), false, '设置服务不得再引用 python-cli')
  assert.equal(service.includes('agent_cli'), false, '设置服务不得再调用 agent_cli.py')

  const handlerFile = path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'ipc', 'features', 'settings.ts')
  const handler = read(handlerFile)
  assert.equal(handler.includes('services/config'), false, '设置 IPC 不得引用旧 config 服务')
  assert.match(handler, /IPC_CHANNELS\.settingsGet/)
  assert.match(handler, /IPC_CHANNELS\.settingsPatch/)
  assert.match(handler, /IPC_CHANNELS\.settingsTest/)
  assert.match(handler, /IPC_CHANNELS\.settingsPickDirectory/)
})

test('旧 config 通道仍是 12 通道兼容层，与新设置服务互不替代', () => {
  const configHandler = read(path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'ipc', 'features', 'config.ts'))
  assert.match(configHandler, /IPC_CHANNELS\.configGet/)
  assert.match(configHandler, /IPC_CHANNELS\.configSet/)
  assert.equal(configHandler.includes('settings'), false, '旧 config 功能不得接手 settings 通道')
})

/** 每个用例在独立临时 cwd 下跑，settings.local.json 不会碰到真实配置。 */
async function withStore<T>(fn: () => Promise<T>): Promise<T> {
  const cwd = process.cwd()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-store-'))
  process.chdir(root)
  invalidateSettingsStore()
  try {
    return await fn()
  } finally {
    process.chdir(cwd)
    invalidateSettingsStore()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function storeFile(): string {
  return path.join(process.cwd(), 'settings.local.json')
}

test('设置 get：原生存储读回，明文密钥被丢弃，只回 configured + 固定掩码', async () => {
  await withStore(async () => {
    const secret = 'sk-get-fixture-4321'
    await patchSettings({ ai: { secret }, asr: { secret } })
    const result = await getSettings()

    assert.equal(result.ok, true)
    assert.equal(result.snapshot?.ai.secret.configured, true)
    assert.equal(result.snapshot?.ai.secret.masked, SERVICE_SECRET_MASK)
    assert.equal(result.snapshot?.asr.secret.configured, true)
    assert.equal(result.snapshot?.asr.secret.masked, SERVICE_SECRET_MASK)
    assertNoPlaintext(result, secret, 'settings:get 返回值')
  })
})

test('设置 patch 保留：只改同组其他字段时密钥保持已配置，落盘也不丢密钥', async () => {
  await withStore(async () => {
    const secret = 'sk-retain-secret-5555'
    await patchSettings({ ai: { secret } })
    const result = await patchSettings({ ai: { baseUrl: 'https://retain.settings.local/v1' } })

    assert.equal(result.ok, true)
    assert.deepEqual(result.changed, ['ai.baseUrl'])
    assert.equal(result.snapshot?.ai.secret.configured, true)
    assert.equal(result.snapshot?.ai.secret.masked, SERVICE_SECRET_MASK)
    assertNoPlaintext(result, secret, 'settings:patch 保留返回值')
    assert.equal(JSON.parse(read(storeFile())).ai.baseUrl, 'https://retain.settings.local/v1')
  })
})

test('设置 patch 更新：新密钥写入 secret，返回值与快照都不回显明文', async () => {
  await withStore(async () => {
    const secret = 'sk-update-secret-6666'
    const result = await patchSettings({ ai: { secret, textModel: 'glm-x' } })

    assert.equal(result.ok, true)
    assert.deepEqual([...result.changed].sort(), ['ai.secret', 'ai.textModel'])
    assert.equal(result.snapshot?.ai.secret.configured, true)
    assert.equal(result.snapshot?.ai.secret.masked, SERVICE_SECRET_MASK)
    assertNoPlaintext(result, secret, 'settings:patch 更新返回值')
    assert.equal(JSON.parse(read(storeFile())).ai.textModel, 'glm-x')
  })
})

test('设置 patch 旧 key 别名：运行期写入被拒，不再归一为 secret', async () => {
  await withStore(async () => {
    const secret = 'sk-alias-secret-6666'
    const result = await patchSettings({ ai: { key: secret } } as never)

    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-patch')
    assert.equal(result.issue, 'unknown-field')
    assert.equal(result.field, 'ai.key')
    assert.equal(fs.existsSync(storeFile()), false, '被拒的旧别名不得写盘')
    assertNoPlaintext(result, secret, 'settings:patch key 别名错误')
  })
})

test('设置 patch 清除：clearSecret=true 快照变为未配置，密钥从存储中抹掉', async () => {
  await withStore(async () => {
    await patchSettings({ ai: { secret: 'sk-clear-me' }, asr: { secret: 'sk-clear-me-too' } })
    const result = await patchSettings({ ai: { clearSecret: true }, asr: { clearSecret: true } })

    assert.equal(result.ok, true)
    assert.equal(result.secretActions?.ai, 'cleared')
    assert.equal(result.snapshot?.ai.secret.configured, false)
    assert.equal(result.snapshot?.ai.secret.masked, '')
    assert.equal(result.snapshot?.asr.secret.configured, false)
    assert.equal(result.snapshot?.asr.secret.masked, '')
    assert.equal(JSON.parse(read(storeFile())).ai.secret, '')
  })
})

test('单源写回：AI / ASR / dirs 同一次 patch 原子落盘，changed 覆盖三个分区', async () => {
  await withStore(async () => {
    const result = await patchSettings({
      ai: { textModel: 'glm-combined' },
      asr: { mode: 'local' },
      dirs: { download: 'D:/combined-downloads' }
    })

    assert.equal(result.ok, true)
    assert.deepEqual(result.changed, ['ai.textModel', 'asr.mode', 'dirs.download'])
    const stored = JSON.parse(read(storeFile()))
    assert.equal(stored.ai.textModel, 'glm-combined')
    assert.equal(stored.asr.mode, 'local')
    assert.equal(stored.dirs.download, 'D:/combined-downloads')
  })
})

test('设置 patch：空补丁 / 未知分区 / 未知字段在本地拒绝，不产生任何写入', async () => {
  await withStore(async () => {
    const empty = await patchSettings({})
    assert.equal(empty.ok, false)
    assert.equal(empty.code, 'empty-patch')

    const unknownSection = await patchSettings({ translate: { target: 'x' } } as any)
    assert.equal(unknownSection.ok, false)
    assert.equal(unknownSection.code, 'invalid-patch')

    const unknownField = await patchSettings({ ai: { notAField: 'x' } } as any)
    assert.equal(unknownField.ok, false)
    assert.equal(unknownField.code, 'invalid-patch')

    assert.equal(fs.existsSync(storeFile()), false, '非法补丁不得落盘')
  })
})

test('设置 test：原生 fetch 探测，密钥不进返回值；网络失败如实报 test-failed', async () => {
  await withStore(async () => {
    const secret = 'sk-test-secret-8888'
    const originalFetch = globalThis.fetch
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = (async (url: any, init?: any) => {
      calls.push({ url: String(url), init })
      return new Response('{"ok":true}', { status: 200 })
    }) as typeof fetch
    try {
      const result = await testSettings({
        target: 'ai',
        draft: { ai: { secret, baseUrl: 'https://probe.local/v1' } }
      })
      assert.equal(result.ok, true)
      assert.equal(result.target, 'ai')
      assert.equal(result.secretState, 'provided')
      assert.equal(calls.length, 1)
      assert.match(calls[0].url, /probe\.local\/v1\/chat\/completions$/)
      assert.equal(String((calls[0].init?.headers as any)?.authorization), `Bearer ${secret}`)
      assertNoPlaintext(result, secret, 'settings:test 返回值')

      globalThis.fetch = (async () => new Response('bad key', { status: 401 })) as typeof fetch
      const failed = await testSettings({ target: 'asr', draft: { asr: { baseUrl: 'https://probe.local/v1' } } })
      assert.equal(failed.ok, false)
      assert.equal(failed.code, 'test-failed')
      assert.match(failed.message, /401/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

test('设置服务源码只经 fetch 探测，不 spawn Python、不直接用 http 模块', () => {
  const text = read(path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'settings.ts'))
  assert.match(text, /\bfetch\s*\(/, '连通测试应使用原生 fetch')
  assert.equal(/child_process|spawn\s*\(/.test(text), false, '设置服务不得再拉起子进程')
  assert.equal(/from\s+['"]node:https?['"]/.test(text), false, '设置服务不直接引用 http/https 模块')
  assert.equal(/\bhttps?\.request\s*\(/.test(text), false, '设置服务不直接用 http.request')
})

test('数据根契约：DataRootPatch 用 oneOf 互斥 path 与 reset=true', () => {
  const schema = readJson<any>(path.join(ROOT, 'contracts', 'settings-service.schema.json'))
  const patch = schema.$defs.DataRootPatch
  assert.equal(Array.isArray(patch.oneOf), true, 'DataRootPatch 必须用 oneOf 做互斥')
  assert.equal(patch.oneOf.length, 2, 'DataRootPatch 必须恰好两条互斥分支')

  const pathBranch = patch.oneOf.find((branch: any) => branch.required?.includes('path'))
  const resetBranch = patch.oneOf.find((branch: any) => branch.required?.includes('reset'))
  assert.ok(pathBranch, '缺少 path 分支')
  assert.ok(resetBranch, '缺少 reset 分支')
  assert.equal(pathBranch.properties.reset.const, false, 'path 分支只允许 reset=false / 不写')
  assert.equal(resetBranch.properties.reset.const, true, 'reset 分支只允许 reset=true')
  assert.deepEqual(resetBranch.not, { required: ['path'] }, 'reset 分支必须禁止 path')
})

test('数据根补丁：path + reset=true 在服务层拒绝，合法 path / reset 生效且要求重启', async () => {
  await withStore(async () => {
    const conflict = await patchSettings({ dataRoot: { path: 'D:/conflict-root', reset: true } } as any)
    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, 'invalid-patch')
    assert.equal(fs.existsSync(storeFile()), false, '互斥失败不得写盘')

    const pathOk = await patchSettings({ dataRoot: { path: 'D:/ok-root', migrate: false } })
    assert.equal(pathOk.ok, true)
    assert.equal(pathOk.restartRequired, true)
    assert.equal(pathOk.dataRootOperation?.path, 'D:/ok-root')
    assert.equal(pathOk.snapshot?.dirs.dataRoot, 'D:/ok-root')
    assert.equal(JSON.parse(read(storeFile())).dirs.dataRoot, 'D:/ok-root')

    const resetOk = await patchSettings({ dataRoot: { reset: true } })
    assert.equal(resetOk.ok, true)
    assert.equal(resetOk.dataRootOperation?.reset, true)
    assert.equal(JSON.parse(read(storeFile())).dirs.dataRoot, '')
  })
})

test('settings manifest：服务声明按对象形态通过 feature.schema.json 校验', () => {
  const manifest = readJson<any>(path.join(SETTINGS_DIR, 'feature.json'))
  const schema = readJson<any>(path.join(ROOT, 'contracts', 'feature.schema.json'))
  const servicesSchema = schema.properties.services
  assert.equal(servicesSchema.type, 'array', 'services 字段本身仍是数组')
  assert.ok(Array.isArray(servicesSchema.items.oneOf), 'services 每项必须是 oneOf（字符串或对象）')
  const objectBranch = servicesSchema.items.oneOf.find((branch: any) => branch.type === 'object')
  assert.ok(objectBranch, '缺少服务对象声明分支')
  assert.deepEqual(objectBranch.required, ['id'])

  const entries = manifest.services
  assert.equal(Array.isArray(entries), true)
  // 首版四个宿主服务是冻结契约，后续只允许追加（如对话框选图）。
  const ids = entries.map((entry: any) => entry?.id)
  for (const id of ['settings.get', 'settings.patch', 'settings.test', 'settings.pickDirectory']) {
    assert.ok(ids.includes(id), `settings 服务声明缺少 ${id}`)
  }
  assert.equal(new Set(ids).size, ids.length, 'settings 服务声明重复')
  const idPattern = new RegExp(objectBranch.properties.id.pattern)
  const channelPattern = new RegExp(objectBranch.properties.channel.pattern)
  for (const entry of entries) {
    assert.equal(typeof entry, 'object', 'settings 的服务依赖必须写成对象声明')
    assert.equal(Array.isArray(entry), false)
    assert.match(entry.id, idPattern)
    assert.match(entry.channel, channelPattern)
    const allowed = ['id', 'channel', 'optional', 'purpose']
    assert.equal(
      Object.keys(entry).every((key) => allowed.includes(key)),
      true,
      `服务声明出现未知字段：${Object.keys(entry).join(', ')}`
    )
    if (entry.purpose !== undefined) assert.ok(entry.purpose.length <= 120)
  }

  // 首版四对 id/channel 必须原样保留且保持原顺序，新增依赖只能追加在后面。
  const expectedIds = ['settings.get', 'settings.patch', 'settings.test', 'settings.pickDirectory']
  const expectedChannels = ['settings:get', 'settings:patch', 'settings:test', 'settings:pickDirectory']
  assert.deepEqual(entries.slice(0, 4).map((entry: any) => entry.id), expectedIds)
  assert.deepEqual(entries.slice(0, 4).map((entry: any) => entry.channel), expectedChannels)

  const parsed = parseFeatureManifest(manifest, 'settings')
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.errors.join('；'))
  if (parsed.ok) {
    assert.deepEqual(parsed.manifest.services.slice(0, 4).map((item) => item.id), expectedIds)
    assert.equal(parsed.manifest.services.every((item) => Boolean(item.channel)), true)
  }
})


// ============================================================
// calib 一次性迁移：临时数据根测试，不触碰真实配置
// ============================================================

function tempMigrationRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-migration-'))
}

function writeTarget(root: string, value: Record<string, unknown>): string {
  const file = path.join(root, 'data', 'ai_config.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
  return file
}

function legacySource(overrides: Record<string, unknown> = {}): CalibMigrationSource {
  return {
    blockSize: 400,
    blockChars: 60000,
    style: 'term',
    webEnabled: false,
    thinking: true,
    effort: '高',
    ...overrides
  }
}

test('calib 迁移规划：旧键 → Python 键，中文 effort / term 归一，已存在键跳过', () => {
  const plan = planCalibMigration(legacySource(), { style: 'rewrite' })
  assert.deepEqual(plan.writes, {
    chunkCues: 400,
    maxChars: 60000,
    thinking: true,
    webEnabled: false,
    reasoningEffort: 'high'
  })
  assert.deepEqual(plan.skippedExisting, ['style'])
  assert.equal(plan.invalidSource, false)
  assert.equal(plan.sourcePresent, true)
})

test('calib 迁移规划：越界 / 未知键 / 未知别名整批拒绝，不做部分迁移', () => {
  for (const bad of [
    { blockSize: 19 },
    { blockChars: 999 },
    { style: 'unknown-style' },
    { effort: '超高' },
    { webEnabled: 'yes' },
    { secret: 'sk-should-never-be-here' }
  ]) {
    const plan = planCalibMigration(legacySource(bad), {})
    assert.equal(plan.invalidSource, true, `非法源应整批拒绝：${JSON.stringify(bad)}`)
    assert.deepEqual(plan.writes, {})
  }
})

test('calib 迁移执行：只补缺键、写 marker，绝不覆盖 Python 已配置值', async () => {
  const root = tempMigrationRoot()
  try {
    writeTarget(root, { style: 'rewrite', chunkCues: 500 })
    let written: Record<string, unknown> | null = null
    const result = await migrateCalibSettings({
      source: legacySource(),
      dataRoot: root,
      writePatch: async (patch) => {
        written = patch as Record<string, unknown>
        return { ok: true }
      },
      now: () => new Date('2026-11-27T00:00:00.000Z')
    })

    assert.equal(result.status, 'completed')
    assert.equal(result.markerWritten, true)
    assert.equal(written?.chunkCues, undefined, '目标已有的 chunkCues 不得被覆盖')
    assert.equal(written?.style, undefined, '目标已有的 style 不得被覆盖')
    assert.equal(written?.maxChars, 60000)
    assert.equal(written?.reasoningEffort, 'high')

    const markerFile = path.join(root, 'data', CALIB_MIGRATION_MARKER)
    const marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as Record<string, unknown>
    assert.equal(marker.status, 'completed')
    assert.equal(marker.version, 1)
    assert.deepEqual(marker.written, ['maxChars', 'thinking', 'webEnabled', 'reasoningEffort'])
    assert.deepEqual(marker.skippedExisting, ['chunkCues', 'style'])
    assert.equal(JSON.stringify(marker).includes(root), false, 'marker 不得记录绝对路径')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('calib 迁移执行：marker 已存在时不再读目标 / 不再调用写回', async () => {
  const root = tempMigrationRoot()
  try {
    writeTarget(root, {})
    fs.writeFileSync(
      path.join(root, 'data', CALIB_MIGRATION_MARKER),
      JSON.stringify({ version: 1, status: 'completed', source: 'ts-config' }),
      'utf8'
    )
    let calls = 0
    const result = await migrateCalibSettings({
      source: legacySource(),
      dataRoot: root,
      writePatch: async () => {
        calls += 1
        return { ok: true }
      }
    })
    assert.equal(result.status, 'already-completed')
    assert.equal(calls, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('calib 迁移执行：非法源 / 源缺失时都不写目标、不落 marker', async () => {
  const root = tempMigrationRoot()
  try {
    writeTarget(root, {})
    let calls = 0
    const writer = async () => {
      calls += 1
      return { ok: true }
    }

    const invalid = await migrateCalibSettings({
      source: legacySource({ effort: '超高' }),
      dataRoot: root,
      writePatch: writer
    })
    assert.equal(invalid.status, 'invalid-source')
    assert.equal(calls, 0)
    assert.equal(fs.existsSync(path.join(root, 'data', CALIB_MIGRATION_MARKER)), false)

    const missing = await migrateCalibSettings({ source: null, dataRoot: root, writePatch: writer })
    assert.equal(missing.status, 'nothing-to-migrate')
    assert.equal(calls, 0)
    assert.equal(fs.existsSync(path.join(root, 'data', CALIB_MIGRATION_MARKER)), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('calib 迁移执行：写回失败不落 marker，重试仍幂等', async () => {
  const root = tempMigrationRoot()
  try {
    writeTarget(root, {})
    const failed = await migrateCalibSettings({
      source: legacySource(),
      dataRoot: root,
      writePatch: async () => ({ ok: false, error: 'python-rejected' })
    })
    assert.equal(failed.status, 'target-write-failed')
    assert.equal(fs.existsSync(path.join(root, 'data', CALIB_MIGRATION_MARKER)), false)

    const retry = await migrateCalibSettings({
      source: legacySource(),
      dataRoot: root,
      writePatch: async () => ({ ok: true })
    })
    assert.equal(retry.status, 'completed')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('设置 calib：canonical 写入落盘，get 回填六字段；本机越界拒绝，test 仍只允许 ai/asr', async () => {
  await withStore(async () => {
    const result = await patchSettings({
      calib: {
        chunkCues: 500,
        maxChars: 80000,
        style: 'term-locked',
        thinking: false,
        webEnabled: true,
        reasoningEffort: 'high'
      }
    })

    assert.equal(result.ok, true)
    assert.deepEqual(
      [...result.changed].sort(),
      [
        'calib.chunkCues',
        'calib.maxChars',
        'calib.reasoningEffort',
        'calib.style',
        'calib.thinking',
        'calib.webEnabled'
      ]
    )
    // canonical 值原样落盘。
    const stored = JSON.parse(read(storeFile()))
    assert.equal(stored.calib.style, 'term-locked')
    assert.equal(stored.calib.reasoningEffort, 'high')

    const got = await getSettings()
    assert.equal(got.snapshot?.calib?.maxChars, 80000)
    assert.equal(got.snapshot?.calib?.chunkCues, 500)
    assert.equal(got.snapshot?.calib?.thinking, false)

    const bad = await patchSettings({ calib: { chunkCues: 10 } })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'invalid-patch')

    const testCalib = await testSettings({ target: 'calib' as any })
    assert.equal(testCalib.ok, false)
    assert.equal(testCalib.target, null, 'settings:test 仍只允许 ai / asr')
  })
})

test('设置 calib：运行选项 fixEn/report/statsOnly 可持久化回读，未知 calib 字段仍被拒绝', async () => {
  await withStore(async () => {
    const initial = await getSettings()
    assert.equal(initial.snapshot?.calib?.fixEn, false, 'fixEn 默认关闭')
    assert.equal(initial.snapshot?.calib?.report, true, 'report 默认开启')
    assert.equal(initial.snapshot?.calib?.statsOnly, false, 'statsOnly 默认关闭')

    const saved = await patchSettings({ calib: { fixEn: true, report: false, statsOnly: true } })
    assert.equal(saved.ok, true)
    assert.deepEqual([...saved.changed].sort(), ['calib.fixEn', 'calib.report', 'calib.statsOnly'])

    const stored = JSON.parse(read(storeFile()))
    assert.equal(stored.calib.fixEn, true)
    assert.equal(stored.calib.report, false)
    assert.equal(stored.calib.statsOnly, true)

    const got = await getSettings()
    assert.equal(got.snapshot?.calib?.fixEn, true)
    assert.equal(got.snapshot?.calib?.report, false)
    assert.equal(got.snapshot?.calib?.statsOnly, true)

    const unknown = await patchSettings({ calib: { deadField: true } as never })
    assert.equal(unknown.ok, false)
    assert.equal(unknown.code, 'invalid-patch')
    assert.equal(unknown.field, 'calib.deadField')

    const wrongType = await patchSettings({ calib: { fixEn: 'yes' as never } })
    assert.equal(wrongType.ok, false)
    assert.equal(wrongType.field, 'calib.fixEn')
  })
})


test('设置补丁：canonical 枚举之外的旧别名在写盘前拒绝', async () => {
  await withStore(async () => {
    const cases: Array<[Parameters<typeof patchSettings>[0], string]> = [
      [{ calib: { style: 'auto' as never } }, 'calib.style'],
      [{ calib: { style: 'term' as never } }, 'calib.style'],
      [{ calib: { reasoningEffort: '高' as never } }, 'calib.reasoningEffort'],
      [{ asr: { protocol: 'dashscope' as never } }, 'asr.protocol'],
      [{ asr: { protocol: '自动识别（推荐）' as never } }, 'asr.protocol']
    ]
    for (const [patch, field] of cases) {
      const result = await patchSettings(patch)
      assert.equal(result.ok, false, `${field} 旧别名应被拒绝`)
      assert.equal(result.code, 'invalid-patch')
      assert.equal(result.issue, 'invalid-value')
      assert.equal(result.field, field)
      assert.equal(fs.existsSync(storeFile()), false, '被拒别名不得写盘')
    }

    const conflict = await patchSettings({
      ai: { secret: 'sk-conflict', clearSecret: true }
    } as never)
    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, 'invalid-patch')
    assert.equal(conflict.issue, 'invalid-request')
    assert.equal(conflict.field, 'ai.secret')

    const canonical = await patchSettings({ asr: { protocol: 'chat_audio' } })
    assert.equal(canonical.ok, true)
    assert.equal(JSON.parse(read(storeFile())).asr.protocol, 'chat_audio')
  })
})

test('设置存储迁移：旧盘 key 别名 / 协议 / 校准别名读取时归一为 canonical', async () => {
  await withStore(async () => {
    fs.writeFileSync(
      storeFile(),
      JSON.stringify({
        version: 1,
        ai: { key: 'sk-legacy-ai', textModel: 'old-model' },
        asr: { key: 'sk-legacy-asr', protocol: 'dashscope' },
        calib: { style: 'auto', reasoningEffort: '高', chunkCues: 450, maxChars: 70000 }
      }),
      'utf8'
    )
    const got = await getSettings()
    assert.equal(got.ok, true)
    assert.equal(got.snapshot?.ai.secret.configured, true, '旧盘 ai.key 读取后应视为已配置')
    assert.equal(got.snapshot?.asr.secret.configured, true, '旧盘 asr.key 读取后应视为已配置')
    assert.equal(got.snapshot?.asr.protocol, 'chat_audio', '旧协议 dashscope 应迁移为 chat_audio')
    assert.equal(got.snapshot?.calib?.style, '', '旧风格 auto 应迁移为空串')
    assert.equal(got.snapshot?.calib?.reasoningEffort, 'high', '中文强度应迁移为 high')
    assert.equal(JSON.stringify(got).includes('sk-legacy'), false, '迁移快照不得泄露明文')
  })
})

test('calib 生产入口只读原始 config：没有 calib 段时不得用 DEFAULT_CONFIG 覆盖 Python 默认', async () => {
  const cwd = process.cwd()
  const root = tempMigrationRoot()
  try {
    const dataRoot = path.join(root, 'python-data')
    fs.mkdirSync(path.join(dataRoot, 'data'), { recursive: true })
    process.chdir(root)
    // 旧配置只有 translate：合并后的 AppConfig 会带默认 calib，但原始文件没有。
    fs.writeFileSync(
      path.join(root, 'config.local.json'),
      JSON.stringify({ translate: { service: 'bing' } }, null, 2),
      'utf8'
    )
    const result = await runCalibSettingsMigration({
      VT_DATA_ROOT: dataRoot
    } as NodeJS.ProcessEnv)
    assert.equal(result.status, 'nothing-to-migrate')
    assert.deepEqual(result.writes, {})
    assert.equal(fs.existsSync(path.join(dataRoot, 'data', CALIB_MIGRATION_MARKER)), false)
    assert.equal(fs.existsSync(path.join(dataRoot, 'data', 'ai_config.json')), false)
  } finally {
    process.chdir(cwd)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
