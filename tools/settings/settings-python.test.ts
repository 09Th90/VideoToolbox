
/**
 * 设置服务运行期集成测试（历史脚本名 `test:settings:python` 保留）。
 *
 * W1.3 起设置读写已迁到原生 `settings-store`，不再调用 `agent_cli.py`；
 * 本用例继续以临时 cwd / 临时数据根验证真实服务层，不碰用户真实配置：
 * - AI / ASR / 密钥 / dirs / dataRoot 写入临时 `settings.local.json`，回读与清除同源；
 * - get / patch 返回值不回显明文密钥；
 * - 仓库真实 `settings.local.json` 与旧 Python 工程配置哈希在测试前后逐字节一致；
 * - 把 `VT_PYTHON_ROOT` 指向不存在目录，确保 ASR 同步桥不启动真实 Python 进程、不做网络请求。
 *
 * 运行：npm run test:settings:python
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { getSettings, patchSettings } from '../../apps/desktop/src/main/services/settings'
import { invalidateSettingsStore } from '../../apps/desktop/src/main/services/settings-store'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TS_ROOT = path.resolve(HERE, '../..')
const PYTHON_ROOT = path.resolve(
  (process.env.VT_PYTHON_ROOT || '').trim() || path.join(TS_ROOT, '..', '视频工具箱')
)

const REAL_FILES = [
  path.join(TS_ROOT, 'settings.local.json'),
  path.join(PYTHON_ROOT, 'data', 'ai_config.json'),
  path.join(PYTHON_ROOT, 'data', 'credentials.json'),
  path.join(PYTHON_ROOT, 'data', 'config.json'),
  path.join(PYTHON_ROOT, 'data_dir.txt')
]

function fileHash(file: string): string {
  if (!fs.existsSync(file)) return 'missing'
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function realHashes(): Record<string, string> {
  const result: Record<string, string> = {}
  for (const file of REAL_FILES) result[file] = fileHash(file)
  return result
}

function readJson<T = Record<string, unknown>>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

function deepContains(value: unknown, needle: string): boolean {
  if (typeof value === 'string') return value.includes(needle)
  if (Array.isArray(value)) return value.some((item) => deepContains(item, needle))
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) => deepContains(item, needle))
  }
  return false
}

test('真实设置服务：AI / ASR / dirs / dataRoot 写入临时存储，读取与清除均走单源', async () => {
  const repoRoot = process.cwd()
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ts-settings-real-'))
  const dataRoot = path.join(tempRoot, 'data-root')
  const storeDir = path.join(tempRoot, 'store')
  fs.mkdirSync(dataRoot, { recursive: true })
  fs.mkdirSync(storeDir, { recursive: true })

  const beforeReal = realHashes()
  const hadPythonRoot = Object.prototype.hasOwnProperty.call(process.env, 'VT_PYTHON_ROOT')
  const previousPythonRoot = process.env.VT_PYTHON_ROOT
  process.env.VT_PYTHON_ROOT = path.join(tempRoot, 'no-python-engine')
  process.chdir(storeDir)
  invalidateSettingsStore()

  const secret = 'sk-vt-real-integration-9f2c'
  const aiBaseUrl = 'https://settings-real.invalid/v1'
  const aiModel = 'vt-real-integration-model'
  const asrModel = 'vt-real-asr-model'
  const downloads = path.join(tempRoot, 'downloads')

  try {
    const initial = await getSettings()
    assert.equal(initial.ok, true, initial.error ?? '')
    assert.ok(initial.snapshot)
    assert.equal(initial.snapshot?.source, 'python', '快照 source 固定值仅作渲染层旧契约兼容')
    assert.equal(initial.snapshot?.dataRoot?.current || '', '', '默认数据根应为空（走程序默认目录）')
    assert.equal(initial.snapshot?.ai.secret.configured, false)
    assert.equal(initial.snapshot?.asr.secret.configured, false)

    const saved = await patchSettings({
      ai: {
        enabled: true,
        baseUrl: aiBaseUrl,
        textModel: aiModel,
        visionModel: aiModel,
        secret
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://settings-real-asr.invalid/v1',
        model: asrModel,
        protocol: 'openai',
        language: '中文',
        secret
      },
      dirs: { download: downloads },
      dataRoot: { path: dataRoot, migrate: false }
    })

    assert.equal(saved.ok, true, saved.error ?? '')
    assert.equal(JSON.stringify(saved).includes(secret), false, '返回值不得回显明文密钥')
    assert.ok(saved.changed?.includes('ai.baseUrl'))
    assert.ok(saved.changed?.includes('asr.model'))
    assert.ok(saved.changed?.includes('dirs.download'))
    assert.ok(saved.changed?.includes('dirs.dataRoot'))
    assert.equal(saved.snapshot?.ai.secret.configured, true)
    assert.equal(saved.snapshot?.asr.secret.configured, true)
    assert.equal(saved.snapshot?.ai.baseUrl, aiBaseUrl)
    assert.equal(saved.snapshot?.ai.textModel, aiModel)
    assert.equal(saved.snapshot?.asr.model, asrModel)
    assert.equal(path.resolve(saved.snapshot?.dataRoot?.current || ''), path.resolve(dataRoot))

    const storeFile = path.join(storeDir, 'settings.local.json')
    assert.equal(fs.existsSync(storeFile), true, '原生设置服务应写出临时 settings.local.json')
    const stored = readJson(storeFile)
    assert.equal(deepContains(stored, aiBaseUrl), true)
    assert.equal(deepContains(stored, aiModel), true)
    assert.equal(deepContains(stored, asrModel), true)
    assert.equal(deepContains(stored, downloads), true)
    assert.equal(deepContains(stored, dataRoot), true)
    assert.equal(deepContains(stored, secret), true, '原生存储的明文密钥只落在主进程 settings.local.json')

    const reread = await getSettings()
    assert.equal(reread.ok, true, reread.error ?? '')
    assert.equal(reread.snapshot?.ai.baseUrl, aiBaseUrl)
    assert.equal(reread.snapshot?.asr.model, asrModel)
    assert.equal(reread.snapshot?.ai.secret.configured, true)
    assert.equal(JSON.stringify(reread).includes(secret), false)

    const cleared = await patchSettings({ ai: { clearSecret: true }, asr: { clearSecret: true } })
    assert.equal(cleared.ok, true, cleared.error ?? '')
    assert.deepEqual(cleared.secretActions, { ai: 'cleared', asr: 'cleared' })
    assert.equal(cleared.snapshot?.ai.secret.configured, false)
    assert.equal(cleared.snapshot?.asr.secret.configured, false)
    assert.equal(deepContains(readJson(storeFile), secret), false, '清除后临时设置文件不得残留密钥')

    process.chdir(repoRoot)
    assert.deepEqual(realHashes(), beforeReal, '真实用户配置文件在测试前后必须逐字节不变')
  } finally {
    process.chdir(repoRoot)
    invalidateSettingsStore()
    if (hadPythonRoot) process.env.VT_PYTHON_ROOT = previousPythonRoot
    else delete process.env.VT_PYTHON_ROOT
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})