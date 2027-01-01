/**
 * 防死设置回潮（静态检查）：
 * - 设置页 calib 分组里每个字段都必须被 Hermes 链路读取（hermes-settings.ts 有引用）或在显式白名单内；
 * - calib.json 不再包含已删除的死设置 / modeKey / caption / note；
 * - hermes.json 分组与 feature.json 中的 hermes.* 声明已删除。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const SETTINGS_DIR = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features', 'settings')

/** 校准页/后端真正消费的 calib 字段白名单（键为去掉 `calib.` 后的字段名）。 */
const CONSUMED_CALIB_FIELDS = new Set([
  'chunkCues',
  'maxChars',
  'style',
  'webEnabled',
  'reasoningEffort',
  'customReasoningEffort',
  'mediaEnabled',
  'clusterEnabled',
  'clusterModels'
])

const DEAD_KEYS = [
  'calibAdvanced.maxTokens',
  'calibAdvanced.thinkRounds',
  'calibAdvanced.clusterSubModel',
  'calibAdvanced.clusterMaxConcurrency',
  'calibAdvanced.clusterRounds',
  'calib.thinking',
  'calib.agentV3',
  'calib.modeKey',
  'hermes.enabled',
  'hermes.backgroundReview'
]

type Fragment = {
  groups: Array<{
    id: string
    title?: string
    caption?: string
    fields: Array<{ key: string; note?: string }>
  }>
}

function readFragment(name: string): Fragment {
  return JSON.parse(fs.readFileSync(path.join(SETTINGS_DIR, 'groups', name), 'utf8')) as Fragment
}

test('calib.json：字段全部在白名单内且被 Hermes 链路消费，无 caption / note', () => {
  const fragment = readFragment('calib.json')
  const group = fragment.groups.find((item) => item.id === 'calib')
  assert.ok(group, '缺少 calib 分组')
  assert.equal(group.title, 'AI 校准')
  assert.equal(group.caption, undefined, 'calib 分组不应有 caption')

  const hermesSettings = fs.readFileSync(
    path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'hermes-settings.ts'),
    'utf8'
  )
  for (const field of group.fields) {
    assert.equal(field.note, undefined, `${field.key} 不应有 note`)
    const bare = field.key.split('.')[1]
    assert.ok(CONSUMED_CALIB_FIELDS.has(bare), `calib 字段不在白名单：${field.key}`)
    assert.ok(
      hermesSettings.includes(`${bare}:`) || hermesSettings.includes(`.${bare}`) || hermesSettings.includes(bare),
      `calib 字段 ${field.key} 未被 Hermes 链路（hermes-settings.ts）读取`
    )
  }
})

test('calib.json / feature.json：死设置与 hermes.* 声明已清空，hermes.json 分组已删除', () => {
  const calibText = fs.readFileSync(path.join(SETTINGS_DIR, 'groups', 'calib.json'), 'utf8')
  const featureText = fs.readFileSync(path.join(SETTINGS_DIR, 'feature.json'), 'utf8')
  for (const key of DEAD_KEYS) {
    assert.equal(calibText.includes(`"${key}"`), false, `calib.json 不应再声明 ${key}`)
    assert.equal(featureText.includes(`"${key}"`), false, `feature.json 不应再声明 ${key}`)
  }
  assert.equal(fs.existsSync(path.join(SETTINGS_DIR, 'groups', 'hermes.json')), false, 'hermes.json 应已删除')
  assert.equal(
    fs.existsSync(path.join(SETTINGS_DIR, 'components', 'OutputCapRow.tsx')),
    false,
    'OutputCapRow.tsx 应已删除'
  )
})

test('hermes-settings.ts：不读取旧 calibAdvanced 的 media/cluster 字段，hermes.enabled 硬编码 true', () => {
  const text = fs.readFileSync(
    path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'hermes-settings.ts'),
    'utf8'
  )
  assert.equal(text.includes('calibAdvanced.mediaEnabled'), false)
  assert.equal(text.includes('calibAdvanced.clusterEnabled'), false)
  assert.equal(text.includes('calibAdvanced.clusterMembers'), false)
  assert.match(text, /enabled:\s*true/)
  assert.match(text, /customReasoningEffort/)
})

test('calib-job-ipc.ts：启动命令经 validateCalibModeKey 校验，不再引用 calib-cluster-config', () => {
  const text = fs.readFileSync(
    path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'calib-job-ipc.ts'),
    'utf8'
  )
  assert.match(text, /validateCalibModeKey\(/)
  assert.equal(text.includes('parseCalibClusterMembers'), false)
  assert.equal(
    fs.existsSync(path.join(ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'calib-cluster-config.ts')),
    false
  )
})
