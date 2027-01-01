
/**
 * settings 服务路由冒烟（无 Electron、无网络、无 Python）。
 *
 * 用假桥证明：
 *   1. AI / ASR / 目录 / AI 校准保存只走 settingsPatch，绝不调用 config.save；
 *   2. 未迁分组只走 config.save，绝不调用 settingsPatch；
 *   3. 密钥留空整键省略，输入新值才提交；旧密钥状态只读；
 *   4. 测试 / 目录选择透传到真实服务方法，失败与取消原样返回，不包装成成功；
 *   5. 桥缺失时 get / patch 都返回失败，页面不会显示「已保存」。
 */
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  AppConfig,
  ConfigPatch,
  PickDirectoryOptions,
  SettingsPatch,
  SettingsSnapshot,
  SettingsTestOptions
} from '../../../../../shared/contracts/settings'
import type { FeatureConfigApi } from '../../../app/feature-types'
import { createSettingsApi, saveSettingsGroup } from '../api'
import { buildTestDraft } from '../api'
import { buildEffectiveValues, readConfigValue, readSnapshotValue } from '../runtime/config'
import { routeOfGroup, routeOfKey } from '../runtime/routes'
import { assembleSettingsModel } from '../schema/assemble'
import { parseSettingsFragment } from '../schema/parse'
import type { SettingsFragment, SettingsGroup } from '../schema/types'
import featureManifest from '../feature.json'
import dirsFragmentJson from '../groups/dirs.json'
import aiFragmentJson from '../groups/ai.json'
import asrFragmentJson from '../groups/asr.json'
import calibFragmentJson from '../groups/calib.json'
import translateFragmentJson from '../groups/translate.json'
import uiFragmentJson from '../groups/ui.json'

const manifest = featureManifest as { id: string; settings: string[] }
const fragmentSources = [
  [dirsFragmentJson, '../groups/dirs.json'],
  [aiFragmentJson, '../groups/ai.json'],
  [asrFragmentJson, '../groups/asr.json'],
  [calibFragmentJson, '../groups/calib.json'],
  [translateFragmentJson, '../groups/translate.json'],
  [uiFragmentJson, '../groups/ui.json']
] as const
const fragments: SettingsFragment[] = fragmentSources.map(([json, source]) => {
  const result = parseSettingsFragment(json, source)
  if (!result.ok || result.issues.length > 0) {
    throw new Error(
      `分片解析失败：${result.ok ? result.issues.map((issue) => issue.message).join('；') : '结构错误'}`
    )
  }
  return result.fragment
})
const groups = assembleSettingsModel(fragments, [
  { id: manifest.id, settings: [...manifest.settings] }
]).groups

const CONFIG: AppConfig = {
  dirs: { download: 'D:/downloads', dataRoot: '' },
  ai: {
    enabled: true,
    key: '',
    baseUrl: 'https://api.example.com/v1',
    textModel: 'text-model',
    visionModel: 'vision-model'
  },
  asr: {
    mode: 'service',
    baseUrl: 'https://asr.example.com/v1',
    key: '',
    model: 'asr-model',
    prompt: 'prompt',
    protocol: 'openai',
    language: 'zh',
    smartSplit: true,
    wordTimestamps: false,
    localModel: 'small',
    localModelDir: 'D:/models'
  },
  translate: {
    service: 'bing',
    enabled: true,
    target: '简体中文',
    threads: 4,
    deeplxEndpoint: '',
    deeplKey: '',
    deeplPro: false
  },
  calib: {
    blockSize: 20,
    blockChars: 6000,
    style: 'term',
    webEnabled: true,
    thinking: true,
    effort: 'high'
  }
}

function makeSnapshot(): SettingsSnapshot {
  const base = {
    dirs: { ...CONFIG.dirs, dataRoot: 'D:/data-root' },
    ai: {
      ...CONFIG.ai,
      secret: { configured: true, masked: '****abcd' }
    },
    asr: {
      ...CONFIG.asr,
      secret: { configured: false, masked: '' }
    },
    calib: {
      chunkCues: 400,
      maxChars: 60000,
      style: '',
      thinking: true,
      webEnabled: true,
      reasoningEffort: 'high',
      modeKey: 'bi',
      mediaEnabled: false,
      clusterEnabled: false,
      clusterModels: [],
      fixEn: false,
      report: true,
      statsOnly: false
    },
    source: 'python',
    fetchedAt: '2026-11-27T08:00:00.000Z'
  }
  // R4-02 未落地前 shared 的 SettingsSnapshot 还没有 calib 段；这里用假快照证明
  // 渲染层已能读取，而不是把它当成成功。
  return base as unknown as SettingsSnapshot
}

const calls: string[] = []
const patchCalls: SettingsPatch[] = []
const testCalls: SettingsTestOptions[] = []
const pickCalls: PickDirectoryOptions[] = []
let nextPatchResult: 'ok' | 'fail' = 'ok'

const snapshot = makeSnapshot()

const bridge = {
  async settingsGet() {
    calls.push('settingsGet')
    return { ok: true, snapshot }
  },
  async settingsPatch(patch: SettingsPatch) {
    calls.push('settingsPatch')
    patchCalls.push(patch)
    if (nextPatchResult === 'fail') {
      return { ok: false, code: 'store-corrupt' as const, error: '设置存储缺少必要分区' }
    }
    return {
      ok: true,
      snapshot,
      changed: Object.entries(patch).flatMap(([section, values]) =>
        Object.keys(values ?? {}).map((field) => `${section}.${field}`)
      )
    }
  },
  async settingsTest(options: SettingsTestOptions) {
    calls.push('settingsTest')
    testCalls.push(options)
    return {
      ok: false,
      target: options.target,
      message: '连接被拒绝',
      detail: 'ECONNREFUSED 127.0.0.1:9',
      latencyMs: 12,
      code: 'test-failed' as const
    }
  },
  async pickDirectory(options?: PickDirectoryOptions) {
    calls.push('pickDirectory')
    pickCalls.push(options ?? {})
    return { ok: false, canceled: true }
  }
} as unknown as SubtitleApi

const configPatches: ConfigPatch[] = []
const config: FeatureConfigApi = {
  values: CONFIG,
  ready: true,
  error: null,
  async save(patch: ConfigPatch) {
    calls.push('configSave')
    configPatches.push(patch)
    return CONFIG
  }
}

const service = createSettingsApi(bridge)

const aiGroup = groups.find((group) => group.id === 'ai')
const asrGroup = groups.find((group) => group.id === 'asr')
const dirsGroup = groups.find((group) => group.id === 'dirs')
const calibGroup = groups.find((group) => group.id === 'calib')
if (!aiGroup || !asrGroup || !dirsGroup || !calibGroup) {
  throw new Error('缺少 ai / asr / dirs / calib 分组')
}

// ---- 1. 读快照：密钥只返回空串，状态单独读；AI/ASR/目录路由到 settings ----
const read = await service.get()
if (!read.ok || !read.snapshot) throw new Error('settingsGet 应成功')
const effective = buildEffectiveValues(groups, CONFIG, read.snapshot)
if (effective['ai.key'] !== '') throw new Error('ai.key 显示值必须为空串（不回显旧密钥）')
if (effective['ai.textModel'] !== 'text-model') throw new Error('ai.textModel 应来自 Python 快照')
if (readSnapshotValue(read.snapshot, 'ai.key') !== '') throw new Error('快照密钥必须是空串')
// 唯一真源保护：即使 TS config 里有值，AI / ASR / 目录也不得回落到 config。
if (readConfigValue(CONFIG, 'ai.textModel') !== undefined) throw new Error('ai.textModel 不得回落到 TS config')
if (readConfigValue(CONFIG, 'dirs.download') !== undefined) throw new Error('dirs.download 不得回落到 TS config')
if (readConfigValue(CONFIG, 'calib.chunkCues') !== undefined) throw new Error('calib.chunkCues 不得回落到 TS config')
if (readConfigValue(CONFIG, 'translate.target') !== '简体中文') throw new Error('未迁分区应仍可读 TS config')
if (effective['calib.chunkCues'] !== '400') throw new Error('calib.chunkCues 应来自 Python 快照并显示为字符串')
if (effective['calib.style'] !== 'auto') throw new Error('calib.style 空字符串应显示为 auto')
if (effective['calib.reasoningEffort'] !== 'high') throw new Error('calib.reasoningEffort 应来自快照')
if (routeOfKey('ai.key') !== 'settings') throw new Error('ai.key 路由错误')
if (routeOfKey('dirs.dataRoot') !== 'settings') throw new Error('dirs.dataRoot 路由错误')
if (routeOfKey('calib.chunkCues') !== 'settings') throw new Error('calib.chunkCues 路由错误')
if (routeOfKey('translate.threads') !== 'config') throw new Error('translate.threads 路由错误')

// ---- 2. AI 保存：只走 settingsPatch，密钥新值进入补丁，config.save 零调用 ----
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const aiDraft = { ...effective, 'ai.key': 'sk-new-secret' }
const aiSave = await saveSettingsGroup(service, config, aiGroup, aiDraft)
if (!aiSave.ok) throw new Error('AI 保存应成功：' + aiSave.error)
if (calls.includes('configSave')) throw new Error('AI 保存不得调用 config.save')
if (!calls.includes('settingsPatch')) throw new Error('AI 保存必须调用 settingsPatch')
if (patchCalls[0]?.ai?.secret !== 'sk-new-secret') throw new Error('新密钥应随补丁提交')
if (patchCalls[0]?.ai?.enabled !== true) throw new Error('同组草稿字段应一并提交')

// ---- 2.1 无改动：即使调用保存也不得提交空补丁 / 空密钥 ----
calls.length = 0
patchCalls.length = 0
const noChangeSave = await saveSettingsGroup(service, config, aiGroup, effective, effective)
if (noChangeSave.ok) throw new Error('无改动时不应返回保存成功')
if (calls.includes('settingsPatch')) throw new Error('无改动时不得调用 settingsPatch')
if (calls.includes('configSave')) throw new Error('AI 组无改动时不得调用 config.save')

// ---- 3. ASR 保存：密钥留空整键省略，绝不下发空串 ----
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const asrDraft = { ...effective, 'asr.key': '   ', 'asr.model': 'asr-model-2' }
const asrSave = await saveSettingsGroup(service, config, asrGroup, asrDraft)
if (!asrSave.ok) throw new Error('ASR 保存应成功：' + asrSave.error)
if (patchCalls[0]?.asr?.secret !== undefined) throw new Error('空白 ASR 密钥不得进入补丁')
if (patchCalls[0]?.asr?.model !== 'asr-model-2') throw new Error('ASR 其它字段应提交')
if (calls.includes('configSave')) throw new Error('ASR 保存不得调用 config.save')

// ---- 4. 目录保存：数据根走 dataRoot 补丁，migrate 默认 false ----
calls.length = 0
patchCalls.length = 0
const dirsDraft = { ...effective, 'dirs.dataRoot': 'E:/new-root' }
const dirsSave = await saveSettingsGroup(service, config, dirsGroup, dirsDraft, effective)
if (!dirsSave.ok) throw new Error('目录保存应成功：' + dirsSave.error)
if (patchCalls[0]?.dataRoot?.path !== 'E:/new-root') throw new Error('数据根应进入 dataRoot.path')
if (patchCalls[0]?.dataRoot?.migrate !== false) throw new Error('迁移开关默认必须是 false')
if (patchCalls[0]?.dirs?.dataRoot !== undefined) throw new Error('数据根不得重复塞进 dirs.dataRoot')
if (calls.includes('configSave')) throw new Error('目录保存不得调用 config.save')

// 显式勾选迁移才带 migrate=true
calls.length = 0
patchCalls.length = 0
const migrateSave = await saveSettingsGroup(
  service,
  config,
  dirsGroup,
  dirsDraft,
  effective,
  { 'dirs.dataRoot': true }
)
if (!migrateSave.ok) throw new Error('勾选迁移后目录保存应成功')
if (patchCalls[0]?.dataRoot?.migrate !== true) throw new Error('勾选迁移时必须带 migrate=true')

// 清空数据根 → reset=true，而不是下发空路径
calls.length = 0
patchCalls.length = 0
const resetSave = await saveSettingsGroup(
  service,
  config,
  dirsGroup,
  { ...effective, 'dirs.dataRoot': '' },
  { ...effective, 'dirs.dataRoot': 'E:/old-root' },
  { 'dirs.dataRoot': false }
)
if (!resetSave.ok) throw new Error('清空数据根应成功')
if (patchCalls[0]?.dataRoot?.reset !== true) throw new Error('清空数据根应发 reset=true')
if (patchCalls[0]?.dataRoot?.path !== undefined) throw new Error('reset 时不得同时发 path')

// ---- 4.1 AI 校准保存：字段只进 settingsPatch 的 calib 段，config.save 0 次 ----
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const calibDraft = {
  ...effective,
  'calib.chunkCues': '500',
  'calib.maxChars': '120000',
  'calib.style': 'term-locked',
  'calib.webEnabled': false,
  'calib.reasoningEffort': 'xhigh'
}
const calibSave = await saveSettingsGroup(service, config, calibGroup, calibDraft, effective)
if (!calibSave.ok) throw new Error('calib 保存应成功：' + calibSave.error)
if (calls.includes('configSave')) throw new Error('calib 保存不得调用 config.save')
if (!calls.includes('settingsPatch')) throw new Error('calib 保存必须调用 settingsPatch')
if (calibSave.changed.join(',') !== [
  'calib.chunkCues',
  'calib.maxChars',
  'calib.style',
  'calib.reasoningEffort',
  'calib.webEnabled'
].join(',')) {
  throw new Error('calib changed 只应包含改动的五个字段：' + calibSave.changed.join(','))
}
const calibPatchSection = (patchCalls[0] as unknown as { calib?: Record<string, unknown> }).calib ?? {}
if (calibPatchSection.chunkCues !== 500) throw new Error('calib.chunkCues 应以数字写入')
if (calibPatchSection.maxChars !== 120000) throw new Error('calib.maxChars 应以数字写入')
if (calibPatchSection.style !== 'term-locked') throw new Error('calib.style 写入值错误')
if (calibPatchSection.webEnabled !== false) throw new Error('calib.webEnabled 写入值错误')
if (calibPatchSection.reasoningEffort !== 'xhigh') throw new Error('calib.reasoningEffort 写入值错误')
if ('blockSize' in calibPatchSection || 'deeplKey' in calibPatchSection) {
  throw new Error('calib 补丁不得携带旧键或密钥')
}

// 越界值：本地直接拒绝，settingsPatch / config.save 都必须是 0 次
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const invalidCalib = await saveSettingsGroup(
  service,
  config,
  calibGroup,
  { ...effective, 'calib.chunkCues': '9999' },
  effective
)
if (invalidCalib.ok) throw new Error('越界 chunkCues 不得保存成功')
if (invalidCalib.code !== 'invalid-value') throw new Error('越界值错误码应为 invalid-value')
if (calls.includes('settingsPatch')) throw new Error('本地校验失败时不得调用 settingsPatch')
if (calls.includes('configSave')) throw new Error('calib 校验失败时也不得调用 config.save')

// ---- 5. config 路由分组（真实 translate 分片）：只走 config.save，settingsPatch 零调用 ----
const translateGroup: SettingsGroup | undefined = groups.find((group) => group.id === 'translate')
if (!translateGroup) throw new Error('缺少 translate 分组')
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const translateDraft = { ...effective, 'translate.target': '英语', 'translate.threads': 8 }
const translateSave = await saveSettingsGroup(service, config, translateGroup, translateDraft, effective)
if (!translateSave.ok) throw new Error('未迁分组保存应成功：' + translateSave.error)
if (calls.includes('settingsPatch')) throw new Error('未迁分组不得调用 settingsPatch')
if (!calls.includes('configSave')) throw new Error('未迁分组必须调用 config.save')
if (configPatches[0]?.translate?.target !== '英语') throw new Error('未迁分组补丁内容错误')
if (configPatches[0]?.translate?.threads !== 8) throw new Error('线程数必须以 number 写入 config 补丁')
if (typeof configPatches[0]?.translate?.threads !== 'number') throw new Error('线程数不得被转成字符串')
if (routeOfGroup(translateGroup) !== 'config') throw new Error('未迁分组路由错误')

// 非法枚举 / 越界数字：本地拒绝，config.save 也是 0 次
calls.length = 0
configPatches.length = 0
const badServiceSave = await saveSettingsGroup(
  service,
  config,
  translateGroup,
  { ...effective, 'translate.service': 'youdao' },
  effective
)
if (badServiceSave.ok) throw new Error('未声明的翻译服务不得保存成功')
if (badServiceSave.code !== 'invalid-value') throw new Error('非法枚举错误码应为 invalid-value')
if (calls.includes('configSave')) throw new Error('非法枚举不得写入 config.save')

const badThreadsSave = await saveSettingsGroup(
  service,
  config,
  translateGroup,
  { ...effective, 'translate.threads': 32 },
  effective
)
if (badThreadsSave.ok) throw new Error('越界线程数不得保存成功')
if (calls.includes('configSave')) throw new Error('越界线程数不得写入 config.save')

// ---- 5.1 混合分组：只有 config 分区有改动时，不能误报 empty-patch，也不能碰 settingsPatch ----
const translateTargetField = translateGroup.fields.find((field) => field.key === 'translate.target')
if (!translateTargetField) throw new Error('translate 组缺少目标语言字段')
const mixedGroup: SettingsGroup = {
  id: 'mixed',
  title: '混合路由',
  order: 99,
  owner: 'settings',
  source: 'test',
  fields: [aiGroup.fields[0], translateTargetField]
}
if (routeOfGroup(mixedGroup) !== 'mixed') throw new Error('混合分组路由应为 mixed')

calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const configOnlySave = await saveSettingsGroup(
  service,
  config,
  mixedGroup,
  { ...effective, 'translate.target': '英语' },
  effective
)
if (!configOnlySave.ok) throw new Error('混合分组只改 config 时应成功：' + configOnlySave.error)
if (calls.includes('settingsPatch')) throw new Error('settings 分区无改动时不得调用 settingsPatch')
if (!calls.includes('configSave')) throw new Error('混合分组只改 config 时必须调用 config.save')
if (configOnlySave.changed.join(',') !== 'translate.target') {
  throw new Error('changed 不应包含未改动的 ai 字段：' + configOnlySave.changed.join(','))
}

// ---- 5.2 混合分组：两个分区都有改动时分别提交，changed 精确列出两边的键 ----
calls.length = 0
patchCalls.length = 0
configPatches.length = 0
const bothSave = await saveSettingsGroup(
  service,
  config,
  mixedGroup,
  { ...effective, 'ai.enabled': false, 'translate.target': '英语' },
  effective
)
if (!bothSave.ok) throw new Error('混合分组两边都改时应成功：' + bothSave.error)
if (!calls.includes('settingsPatch') || !calls.includes('configSave')) {
  throw new Error('混合分组两边都改时必须分别调用两套写入')
}
if (!bothSave.changed.includes('ai.enabled') || !bothSave.changed.includes('translate.target')) {
  throw new Error('混合分组的 changed 应同时包含两边字段：' + bothSave.changed.join(','))
}

// ---- 6. 测试 / 目录选择：透传真实方法，失败与取消原样返回 ----
calls.length = 0
const testResult = await service.test('ai', buildTestDraft(aiGroup, aiDraft))
if (!calls.includes('settingsTest')) throw new Error('测试必须调用 settingsTest')
if (testResult.ok) throw new Error('假桥返回失败时不得包装成成功')
if (testCalls[0]?.target !== 'ai') throw new Error('测试 target 错误')
if (testCalls[0]?.draft?.ai?.secret !== 'sk-new-secret') throw new Error('测试草稿应带未保存密钥')

const pickResult = await service.pickDirectory({ title: '选择目录' })
if (!calls.includes('pickDirectory')) throw new Error('目录选择必须调用 pickDirectory')
if (!pickResult.canceled) throw new Error('取消状态必须原样返回')
if (pickCalls[0]?.title !== '选择目录') throw new Error('目录选择参数错误')

// ---- 7. 失败传播：patch 失败时 saveSettingsGroup 必须 ok=false ----
nextPatchResult = 'fail'
calls.length = 0
const failedSave = await saveSettingsGroup(service, config, aiGroup, aiDraft)
if (failedSave.ok) throw new Error('patch 失败时不得返回保存成功')
if (failedSave.code !== 'store-corrupt') throw new Error('失败码应原样返回')
if (calls.includes('configSave')) throw new Error('AI 失败时也不得误写 config.save')

// ---- 8. 桥缺失：四个方法都没有时，任何动作都不得显示成功 ----
const missing = createSettingsApi(undefined)
if (missing.available) throw new Error('未注入桥时 available 必须为 false')
const missingGet = await missing.get()
if (missingGet.ok) throw new Error('桥缺失时 settingsGet 不得成功')
const missingSave = await saveSettingsGroup(missing, config, aiGroup, aiDraft)
if (missingSave.ok) throw new Error('桥缺失时保存不得成功')

console.log('PASS：settings 服务路由冒烟通过')
console.log('  · settingsPatch 调用路径：AI / ASR / 目录 / AI 校准，config.save 0 次')
console.log('  · config.save 调用路径：未迁分组，settingsPatch 0 次')
console.log('  · calib：数字 500 / 120000、auto→""、越界本地拒绝；密钥不随补丁')
console.log('  · 测试失败与目录取消：原样返回')
