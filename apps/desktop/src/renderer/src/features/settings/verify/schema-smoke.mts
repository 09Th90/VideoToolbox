
/**
 * settings schema 冒烟验证（开发用，不参与打包）。
 *
 * 运行：npx tsx src/renderer/src/features/settings/verify/schema-smoke.mts
 *
 * 覆盖：
 *   1. 六个真实分片能解析并合并成 6 组 / 41 个字段，且没有校验问题；
 *   2. 只往分片 + feature.json 的 settings 里加一条声明式设置项，模型里立刻多一条
 *      （渲染层是按模型循环的，不需要改 page.tsx / SchemaField.tsx）；
 *   3. secret 字段默认掩码、日志脱敏函数把密钥换成 ***；
 *   4. 故意写坏一条（apply=always / 重复 key）时，问题被记录且坏字段被跳过；
 *   5. 写回补丁按路由分流：AI/ASR/目录/校准只进 SettingsPatch，翻译只进 ConfigPatch。
 */
import { assembleSettingsModel } from '../schema/assemble'
import { parseSettingsFragment } from '../schema/parse'
import {
  buildConfigPatch,
  buildSettingsPatch,
  isFieldVisible,
  partitionsOfPatch,
  validateConfigFields,
  validateSettingsFields
} from '../runtime/config'
import { readCalibSnapshotValue, toCalibDraftValue } from '../runtime/calib'
import { maskedDisplay, redactSettings, SECRET_MASK } from '../runtime/secret'
import { routeOfKey } from '../runtime/routes'
import type { SettingsFragment } from '../schema/types'
import featureManifest from '../feature.json'
import dirsFragmentJson from '../groups/dirs.json'
import aiFragmentJson from '../groups/ai.json'
import asrFragmentJson from '../groups/asr.json'
import calibFragmentJson from '../groups/calib.json'
import translateFragmentJson from '../groups/translate.json'
import uiFragmentJson from '../groups/ui.json'

const manifest = featureManifest as { id: string; settings: string[] }
const declaredKeys = [...manifest.settings]

const fragmentSources = [
  [dirsFragmentJson, '../groups/dirs.json'],
  [aiFragmentJson, '../groups/ai.json'],
  [asrFragmentJson, '../groups/asr.json'],
  [calibFragmentJson, '../groups/calib.json'],
  [translateFragmentJson, '../groups/translate.json'],
  [uiFragmentJson, '../groups/ui.json']
] as const

const parsed = fragmentSources.map(([json, source]) => parseSettingsFragment(json, source))
const fragments: SettingsFragment[] = []
for (const result of parsed) {
  if (!result.ok) {
    throw new Error(`分片解析失败：${result.issues.map((issue) => issue.message).join('；')}`)
  }
  if (result.issues.length > 0) {
    throw new Error(`真实分片不应有问题：${result.issues.map((issue) => issue.message).join('；')}`)
  }
  fragments.push(result.fragment)
}

const owners = [{ id: manifest.id, settings: declaredKeys }]
const model = assembleSettingsModel(fragments, owners)

if (model.issues.length > 0) {
  throw new Error(`真实分片合并后仍有问题：${model.issues.map((issue) => issue.message).join('；')}`)
}
if (model.groups.length !== 6) throw new Error(`期望 6 组，实际 ${model.groups.length}`)
if (model.keys.length !== 41) throw new Error(`期望 41 个字段，实际 ${model.keys.length}`)

const groupIds = model.groups.map((group) => group.id).join(',')
console.log(`[1] 真实分片：groups=${groupIds} fields=${model.keys.length}`)

// ---- 2. 新增一条声明式设置项，不改渲染代码 ----
const probe = parseSettingsFragment(
  {
    feature: manifest.id,
    groups: [
      {
        id: 'probe',
        title: '冒烟测试组',
        caption: '只用于验证声明式扩展',
        order: 50,
        fields: [
          {
            key: 'translate.deeplxEndpoint',
            label: '探针端点',
            type: 'string',
            default: 'http://127.0.0.1:1188',
            apply: 'hot',
            group: 'probe'
          }
        ]
      }
    ]
  },
  'probe.json'
)
if (!probe.ok) throw new Error('探针分片解析失败')

const extended = assembleSettingsModel(
  [...fragments, probe.fragment],
  [{ id: manifest.id, settings: [...declaredKeys, 'translate.deeplxEndpoint'] }]
)
const probeGroup = extended.groups.find((group) => group.id === 'probe')
if (!probeGroup) throw new Error('新增分片没有出现在模型里')
if (probeGroup.fields[0]?.key !== 'translate.deeplxEndpoint') throw new Error('探针字段没有出现在模型里')
console.log(
  `[2] 新增声明式项：组 ${probeGroup.id} / 字段 ${probeGroup.fields[0].key} 已自动进入模型（共 ${extended.keys.length} 字段）`
)

// ---- 3. secret 掩码与日志脱敏 ----
const aiGroup = model.groups.find((group) => group.id === 'ai')
const secretField = aiGroup?.fields.find((field) => field.type === 'secret')
if (!secretField) throw new Error('AI 组缺少 secret 字段')
if (maskedDisplay('sk-live-value', false) !== SECRET_MASK) throw new Error('secret 未默认掩码')
if (maskedDisplay('', false) !== '') throw new Error('空密钥不应显示圆点')
const redacted = redactSettings({ ai: { key: 'sk-live-value', baseUrl: 'https://example.com' } })
const redactedKey = (redacted as { ai: { key: string } }).ai.key
if (redactedKey !== '***') throw new Error('日志脱敏没有盖住密钥')
console.log(`[3] secret 掩码=${SECRET_MASK}，日志脱敏 key=${redactedKey}`)

// ---- 4. 坏分片被记录而不是拖垮整页 ----
const broken = parseSettingsFragment(
  {
    feature: manifest.id,
    groups: [
      {
        id: 'broken',
        title: '坏分片',
        order: 50,
        fields: [
          {
            key: 'ai.enabled',
            label: '坏 apply',
            type: 'boolean',
            default: true,
            apply: 'always',
            group: 'broken'
          },
          {
            key: 'ai.key',
            label: '坏 group',
            type: 'secret',
            default: '',
            apply: 'hot',
            group: 'other'
          }
        ]
      }
    ]
  },
  'broken.json'
)
if (broken.ok) throw new Error('整组字段都非法时不应通过校验')
const brokenMessages = broken.issues.map((issue) => issue.message).join('；')
if (!brokenMessages.includes('apply')) throw new Error('没有记录 apply 非法')
if (!brokenMessages.includes('group')) throw new Error('没有记录 group 不一致')
console.log(`[4] 坏分片被拦下：${broken.issues.length} 条问题（${brokenMessages}）`)

// ---- 5. 跨分组重复 key 在合并阶段被剔除 ----
const duplicate = parseSettingsFragment(
  {
    feature: manifest.id,
    groups: [
      {
        id: 'dup-a',
        title: '重复 A',
        order: 60,
        fields: [
          {
            key: 'translate.target',
            label: 'A',
            type: 'string',
            default: '简体中文',
            apply: 'hot',
            group: 'dup-a'
          }
        ]
      },
      {
        id: 'dup-b',
        title: '重复 B',
        order: 70,
        fields: [
          {
            key: 'translate.target',
            label: 'B',
            type: 'string',
            default: '简体中文',
            apply: 'hot',
            group: 'dup-b'
          }
        ]
      }
    ]
  },
  'duplicate.json'
)
if (!duplicate.ok) throw new Error('重复分片本身的形状是合法的')
const duplicateModel = assembleSettingsModel([duplicate.fragment], [
  { id: manifest.id, settings: ['translate.target'] }
])
if (!duplicateModel.issues.some((issue) => issue.message.includes('重复'))) {
  throw new Error('重复 key 没有被记录')
}
if (duplicateModel.keys.length !== 1) throw new Error('重复 key 应只保留一条')
console.log(`[5] 重复 key 被剔除：保留 ${duplicateModel.keys.length} 条，问题 ${duplicateModel.issues.length} 条`)

// ---- 6. 写回补丁只覆盖本组分区；条件显示按控制字段求值 ----
const asrGroup = model.groups.find((group) => group.id === 'asr')
if (!asrGroup) throw new Error('缺少 ASR 组')
const aiDraft = Object.fromEntries(aiGroup.fields.map((field) => [field.key, field.defaultValue]))
aiDraft['ai.key'] = 'sk-live-value'
const aiPatch = buildSettingsPatch(aiGroup.fields, aiDraft)
const aiSections = Object.keys(aiPatch ?? {})
if (aiSections.length !== 1 || aiSections[0] !== 'ai') throw new Error('AI 补丁不应触碰其他分区')
if ((aiPatch as Record<string, Record<string, unknown>>).ai.secret !== 'sk-live-value') {
  throw new Error('AI 补丁没有把密钥写入 canonical secret 字段')
}
const asrPatch = buildSettingsPatch(asrGroup.fields, {
  ...Object.fromEntries(asrGroup.fields.map((field) => [field.key, field.defaultValue]))
})
const asrSections = Object.keys(asrPatch ?? {})
if (asrSections.length !== 1 || asrSections[0] !== 'asr') throw new Error('ASR 补丁不应触碰其他分区')

const serviceFields = asrGroup.fields.filter((field) => isFieldVisible(field, { 'asr.mode': 'service' }))
const localFields = asrGroup.fields.filter((field) => isFieldVisible(field, { 'asr.mode': 'local' }))
if (!serviceFields.some((field) => field.key === 'asr.baseUrl')) throw new Error('服务模式应显示接口地址')
if (localFields.some((field) => field.key === 'asr.baseUrl')) throw new Error('本地模式不应显示接口地址')
if (!localFields.some((field) => field.key === 'asr.localModel')) throw new Error('本地模式应显示本地模型名')
console.log(
  `[6] 写回补丁：ai 组只写 ${aiSections[0]}；asr 组只写 ${asrSections[0]}；条件显示 service=${serviceFields.length} 项 / local=${localFields.length} 项`
)

// ---- 7. 路由表：AI/ASR/目录/校准只进 SettingsPatch，未迁分区只进 ConfigPatch ----
const dirsGroup = model.groups.find((group) => group.id === 'dirs')
const calibGroup = model.groups.find((group) => group.id === 'calib')
if (!dirsGroup) throw new Error('缺少目录组')
if (!calibGroup) throw new Error('缺少 AI 校准组')
if (routeOfKey('ai.key') !== 'settings') throw new Error('ai.key 应路由到 Python 设置服务')
if (routeOfKey('dirs.dataRoot') !== 'settings') throw new Error('dirs.dataRoot 应路由到 Python 设置服务')
if (routeOfKey('asr.mode') !== 'settings') throw new Error('asr.mode 应路由到 Python 设置服务')
if (routeOfKey('calib.chunkCues') !== 'settings') throw new Error('calib.chunkCues 应路由到 Python 设置服务')
if (model.keys.includes('calib.blockSize')) throw new Error('旧 calib.blockSize 不应出现在声明式模型里')
if (routeOfKey('translate.threads') !== 'config') throw new Error('translate.threads 应继续走 config.save')

const mixedDraft = {
  'ai.enabled': true,
  'ai.key': 'sk-live-value',
  'dirs.download': 'D:\\downloads',
  'translate.target': '英语'
}
const pythonPatch = buildSettingsPatch(
  [...aiGroup.fields, ...dirsGroup.fields],
  mixedDraft
)
if (partitionsOfPatch(pythonPatch).join(',') !== 'ai,dirs') {
  throw new Error(`Python 补丁分区应为 ai,dirs，实际 ${partitionsOfPatch(pythonPatch).join(',')}`)
}
const translateField = {
  key: 'translate.target',
  label: '目标语言',
  type: 'enum' as const,
  defaultValue: '简体中文',
  options: [{ value: '简体中文', label: '简体中文' }],
  apply: 'hot' as const,
  group: 'translate',
  browse: false
}
const configPatch = buildConfigPatch([translateField], mixedDraft)
if (partitionsOfPatch(configPatch).join(',') !== 'translate') {
  throw new Error(`Config 补丁分区应为 translate，实际 ${partitionsOfPatch(configPatch).join(',')}`)
}
console.log('[7] 路由表：dirs/ai/asr/calib → settings；translate 仍 → config；旧 calib 六键不在声明式模型里')

// ---- 7.1 传 effective 时只提交改动：未改的数据根不跟着下载目录一起下发 ----
const dirsBase = Object.fromEntries(dirsGroup.fields.map((field) => [field.key, field.defaultValue]))
const dirsChanged = { ...dirsBase, 'dirs.download': 'E:\\downloads' }
const dirsOnlyPatch = buildSettingsPatch(dirsGroup.fields, dirsChanged, dirsBase)
if (!dirsOnlyPatch) throw new Error('下载目录有改动时应生成补丁')
if (Object.keys(dirsOnlyPatch.dirs ?? {}).join(',') !== 'download') {
  throw new Error(`未改的数据根不应进入补丁，实际 ${Object.keys(dirsOnlyPatch.dirs ?? {}).join(',')}`)
}
const aiBase = Object.fromEntries(aiGroup.fields.map((field) => [field.key, field.defaultValue]))
const noChangePatch = buildSettingsPatch(aiGroup.fields, aiBase, aiBase)
if (noChangePatch !== null) throw new Error('完全无改动时应返回 null 补丁')
console.log('[7.1] 只提交改动：未改的数据根被省略；完全无改动返回 null')

// ---- 7.2 calib 组：Python 字段只进 settings 补丁，calibAdvanced 字段走 config 补丁 ----
const calibBase = Object.fromEntries(calibGroup.fields.map((field) => [field.key, field.defaultValue]))
const calibDraft = {
  ...calibBase,
  'calib.chunkCues': '450',
  'calib.maxChars': '80000',
  'calib.style': 'rewrite',
  'calib.thinking': false,
  'calib.reasoningEffort': 'xhigh'
}
const calibPatch = buildSettingsPatch(calibGroup.fields, calibDraft)
if (!calibPatch) throw new Error('calib 有改动时应生成补丁')
if (partitionsOfPatch(calibPatch).join(',') !== 'calib') {
  throw new Error(`calib 补丁不应触碰其他分区，实际 ${partitionsOfPatch(calibPatch).join(',')}`)
}
const calibSection = (calibPatch as unknown as { calib?: Record<string, unknown> }).calib ?? {}
if (calibSection.chunkCues !== 450 || typeof calibSection.chunkCues !== 'number') {
  throw new Error('calib.chunkCues 应以整数写入补丁')
}
if (calibSection.maxChars !== 80000) throw new Error('calib.maxChars 应以整数写入补丁')
if (calibSection.style !== 'rewrite') throw new Error('calib.style = rewrite 应原样写入')
if (calibSection.thinking !== false) throw new Error('calib.thinking 应保持布尔值')
if (calibSection.reasoningEffort !== 'xhigh') throw new Error('calib.reasoningEffort 应写英文键值')
if ('blockSize' in calibSection || 'deeplKey' in calibSection) {
  throw new Error('calib 补丁不应带旧键或密钥字段')
}
// calibAdvanced 字段（maxTokens / thinkRounds / mediaEnabled / clusterEnabled / clusterSubModel / clusterMaxConcurrency）属于 TS config 路由：
// 仅改 Python 字段时 config 补丁必须为 null；改 calibAdvanced 字段时才进 config 补丁。
const calibConfigPatch = buildConfigPatch(calibGroup.fields, calibDraft, calibBase)
if (calibConfigPatch !== null) throw new Error('仅改 calib Python 字段时不应生成 config 补丁')
const advancedDraft = {
  ...calibBase,
  'calibAdvanced.maxTokens': 16384,
  'calibAdvanced.clusterEnabled': true,
  'calibAdvanced.clusterSubModel': 'deepseek-v4.1-flash-1214$high',
  'calibAdvanced.clusterMaxConcurrency': 6,
  'calibAdvanced.customReasoningEffort': 'ultra'
}
const advancedConfigPatch = buildConfigPatch(calibGroup.fields, advancedDraft, calibBase) as unknown as {
  calibAdvanced?: Record<string, unknown>
} | null
if (advancedConfigPatch?.calibAdvanced?.maxTokens !== 16384) {
  throw new Error('calibAdvanced.maxTokens 改动应进入 config 补丁')
}
if (advancedConfigPatch?.calibAdvanced?.clusterEnabled !== true) {
  throw new Error('calibAdvanced.clusterEnabled 改动应进入 config 补丁')
}
if (advancedConfigPatch?.calibAdvanced?.clusterSubModel !== 'deepseek-v4.1-flash-1214$high') {
  throw new Error('calibAdvanced.clusterSubModel 改动应进入 config 补丁')
}
if (advancedConfigPatch?.calibAdvanced?.clusterMaxConcurrency !== 6) {
  throw new Error('calibAdvanced.clusterMaxConcurrency 改动应进入 config 补丁')
}
if (advancedConfigPatch?.calibAdvanced?.customReasoningEffort !== 'ultra') {
  throw new Error('calibAdvanced.customReasoningEffort 改动应进入 config 补丁')
}
if (buildSettingsPatch(calibGroup.fields, advancedDraft, calibBase) !== null) {
  throw new Error('仅改 calibAdvanced 字段时不应生成 settings 补丁')
}

const autoStyle = buildSettingsPatch(calibGroup.fields, { ...calibBase, 'calib.style': 'auto' })
const autoStyleSection = (autoStyle as unknown as { calib?: Record<string, unknown> } | null)?.calib
if (autoStyleSection?.style !== '') throw new Error('界面 auto 哨兵应写回 canonical 空字符串')
const badRangeIssue = validateSettingsFields(calibGroup.fields, { ...calibBase, 'calib.chunkCues': '5' })
if (!badRangeIssue || !badRangeIssue.includes('20')) throw new Error('越界 chunkCues 应被本地校验拦下')
const badStyleIssue = validateSettingsFields(calibGroup.fields, { ...calibBase, 'calib.style': 'term' })
if (!badStyleIssue) throw new Error('非 canonical 风格应被本地校验拦下')
if (toCalibDraftValue('calib.style', '') !== 'auto') throw new Error('canonical "" 应显示为 auto')
if (toCalibDraftValue('calib.style', 'term-locked') !== 'term-locked') throw new Error('canonical 风格应原样显示')
if (toCalibDraftValue('calib.reasoningEffort', 'high') !== 'high') throw new Error('canonical 强度应原样显示')
if (toCalibDraftValue('calib.chunkCues', 400) !== '400') throw new Error('快照数字应显示为字符串')
// 快照读回：裸字段名与完整路径都必须读到真实存储值（而不是分片默认值）
const calibSnapshot = {
  calib: {
    chunkCues: 80,
    maxChars: 12000,
    style: 'rewrite',
    thinking: true,
    webEnabled: false,
    reasoningEffort: 'medium',
    agentV3: true
  }
} as unknown as Parameters<typeof readCalibSnapshotValue>[0]
const calibSnapshotValues: Array<[string, unknown]> = [
  ['chunkCues', '80'],
  ['calib.maxChars', '12000'],
  ['style', 'rewrite'],
  ['webEnabled', false],
  ['reasoningEffort', 'medium'],
  ['agentV3', true]
]
for (const [field, expected] of calibSnapshotValues) {
  if (readCalibSnapshotValue(calibSnapshot, field) !== expected) {
    throw new Error(`快照读取 calib.${field} 应得到 ${String(expected)}`)
  }
}
console.log('[7.2] calib：Python 字段进 settings 补丁、calibAdvanced 字段进 config 补丁；快照读回真实值；auto→""；越界与非 canonical 风格被本地拦截')

// ---- 8. 密钥留空不提交；留空保存表示保留服务端旧值 ----
const aiBlank = Object.fromEntries(aiGroup.fields.map((field) => [field.key, field.defaultValue]))
aiBlank['ai.key'] = ''
const blankPatch = buildSettingsPatch(aiGroup.fields, aiBlank)
const blankKeys = (blankPatch?.ai ?? {}) as Record<string, unknown>
if (Object.prototype.hasOwnProperty.call(blankKeys, 'secret')) throw new Error('空白密钥不应写回 secret')
if (Object.prototype.hasOwnProperty.call(blankKeys, 'key')) throw new Error('空白密钥不应写回旧 key 字段')
const asrBlank = Object.fromEntries(asrGroup.fields.map((field) => [field.key, field.defaultValue]))
asrBlank['asr.key'] = '   '
const asrBlankPatch = buildSettingsPatch(asrGroup.fields, asrBlank)
if (asrBlankPatch && ('secret' in (asrBlankPatch.asr ?? {}) || 'key' in (asrBlankPatch.asr ?? {}))) {
  throw new Error('纯空格密钥不应进入补丁')
}
console.log('[8] 密钥留空：ai.key / asr.key 表单项均整键省略，不写 secret / key')

// ---- 9. 测试声明必须有真实 target；数据根目录有默认不勾选的确认文案 ----
for (const groupId of ['ai', 'asr']) {
  const group = model.groups.find((item) => item.id === groupId)
  if (!group?.test?.target) throw new Error(`${groupId} 组缺少真实 test.target`)
}
if (calibGroup.fields.length !== 16) throw new Error(`calib 应有 16 个字段（7 个 Python + 9 个 calibAdvanced），实际 ${calibGroup.fields.length}`)
if (calibGroup.test) throw new Error('calib 组不应有测试按钮')
const dataRoot = dirsGroup.fields.find((field) => field.key === 'dirs.dataRoot')
if (!dataRoot?.confirm) throw new Error('dirs.dataRoot 缺少迁移确认文案')
if (!dataRoot.confirm.includes('迁移')) throw new Error('dirs.dataRoot 确认文案应说明迁移')
if (!dataRoot.migrateLabel) throw new Error('dirs.dataRoot 缺少默认不勾选的迁移开关')
if (!dataRoot.migrateLabel.includes('默认不勾选')) throw new Error('迁移开关必须明示默认不勾选')
if (dataRoot.apply !== 'restart') throw new Error('dirs.dataRoot 应为 restart 生效')

const rootChanged = buildSettingsPatch(
  [dataRoot],
  { ...dirsBase, 'dirs.dataRoot': 'E:/new-root' },
  dirsBase
)
if (rootChanged?.dataRoot?.migrate !== false) throw new Error('未勾选迁移时 migrate 必须为 false')
if (rootChanged?.dataRoot?.path !== 'E:/new-root') throw new Error('数据根路径应进入 dataRoot.path')
const rootMigrated = buildSettingsPatch(
  [dataRoot],
  { ...dirsBase, 'dirs.dataRoot': 'E:/new-root' },
  dirsBase,
  { 'dirs.dataRoot': true }
)
if (rootMigrated?.dataRoot?.migrate !== true) throw new Error('勾选后 migrate 必须为 true')
console.log(
  '[9] 测试目标：ai / asr 均已声明；calib 无测试按钮且固定 16 字段（7 Python + 9 calibAdvanced）；数据根目录确认与迁移开关默认均不勾选，migrate 默认 false'
)

// ---- 10. 翻译组：number 原样写回，联合类型枚举按 options 收窄 ----
const translateGroup = model.groups.find((group) => group.id === 'translate')
if (!translateGroup) throw new Error('缺少翻译组')
const threadsField = translateGroup.fields.find((field) => field.key === 'translate.threads')
if (!threadsField || threadsField.type !== 'number') throw new Error('translate.threads 必须是 number')
if (threadsField.min !== 1 || threadsField.max !== 16) throw new Error('线程数范围应为 1–16')
const translateBase = Object.fromEntries(
  translateGroup.fields.map((field) => [field.key, field.defaultValue])
)
const threadsPatch = buildConfigPatch(translateGroup.fields, { ...translateBase, 'translate.threads': 8 })
const threadsValue = (threadsPatch as unknown as { translate?: Record<string, unknown> } | null)?.translate
  ?.threads
if (threadsValue !== 8 || typeof threadsValue !== 'number') {
  throw new Error('线程数必须以 number 写入 config 补丁')
}
const badServiceIssue = validateConfigFields(translateGroup.fields, {
  ...translateBase,
  'translate.service': 'youdao'
})
if (!badServiceIssue || !badServiceIssue.includes('bing')) {
  throw new Error('非法翻译服务必须被本地校验拦下')
}
const badThreadsIssue = validateConfigFields(translateGroup.fields, {
  ...translateBase,
  'translate.threads': 32
})
if (!badThreadsIssue) throw new Error('越界线程数必须被本地校验拦下')
console.log('[10] 翻译组：threads=8 以 number 写入；越界线程数与未声明服务在本地被拒')

console.log('PASS：settings schema 冒烟验证全部通过')
