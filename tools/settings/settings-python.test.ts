// @version 4.22.5

/**
 * 真实 Python 设置服务集成测试（临时数据根，绝不碰用户真实配置）。
 *
 * 与 mock 测试的区别：
 * - 这里启动真实的 `tools/python/python.exe src/agent_cli.py`；
 * - 通过 `VT_DATA_ROOT` 把读写全部限制在系统临时目录；
 * - 断言真实 `ai_config.json` / `credentials.json` / `config.json` /
 *   `data_dir.txt` 的哈希在测试前后完全一致；
 * - 不调用 settings:test，因此不会发起任何真实 AI / ASR 网络请求。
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
import type { PythonCliConfig } from '../../apps/desktop/src/main/services/python-cli'
import { getSettings, patchSettings } from '../../apps/desktop/src/main/services/settings'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TS_ROOT = path.resolve(HERE, '../..')
const PYTHON_ROOT = path.resolve(
  (process.env.VT_PYTHON_ROOT || '').trim() || path.join(TS_ROOT, '..', '视频工具箱')
)

const REAL_FILES = [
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

function makeConfig(dataRoot: string): PythonCliConfig {
  const bundled = path.join(PYTHON_ROOT, 'tools', 'python', process.platform === 'win32' ? 'python.exe' : 'python3')
  return {
    root: PYTHON_ROOT,
    executable: fs.existsSync(bundled) ? bundled : process.platform === 'win32' ? 'python' : 'python3',
    entry: path.join(PYTHON_ROOT, 'src', 'agent_cli.py'),
    timeoutMs: 45000,
    env: { VT_DATA_ROOT: dataRoot }
  }
}

test('真实 Python：AI / ASR / dirs 写入临时数据根，读取与清除均走单源', async () => {
  assert.equal(
    fs.existsSync(path.join(PYTHON_ROOT, 'src', 'agent_cli.py')),
    true,
    `找不到 Python 工程：${PYTHON_ROOT}（可设置 VT_PYTHON_ROOT）`
  )

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ts-settings-real-'))
  const dataRoot = path.join(tempRoot, 'data-root')
  fs.mkdirSync(dataRoot, { recursive: true })
  const config = makeConfig(dataRoot)
  const beforeReal = realHashes()
  const secret = 'sk-vt-real-integration-9f2c'
  const aiBaseUrl = 'https://settings-real.invalid/v1'
  const aiModel = 'vt-real-integration-model'
  const asrModel = 'vt-real-asr-model'

  try {
    const initial = await getSettings({ config })
    assert.equal(initial.ok, true, initial.error)
    assert.ok(initial.snapshot)
    assert.equal(initial.snapshot?.source, 'python')
    assert.equal(
      path.resolve(initial.snapshot?.dataRoot?.current || '').toLowerCase(),
      path.resolve(dataRoot).toLowerCase(),
      '读取必须命中临时数据根，而不是用户真实数据根'
    )
    assert.equal(initial.snapshot?.ai.key.configured, false)
    assert.equal(initial.snapshot?.asr.key.configured, false)

    const saved = await patchSettings(
      {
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
        dirs: { download: path.join(tempRoot, 'downloads') }
      },
      { config }
    )

    assert.equal(saved.ok, true, saved.error)
    assert.equal(JSON.stringify(saved).includes(secret), false, '返回值不得回显明文密钥')
    assert.ok(saved.changed?.includes('ai.baseUrl'))
    assert.ok(saved.changed?.includes('asr.model'))
    assert.ok(saved.changed?.includes('dirs.download'))
    assert.equal(saved.snapshot?.ai.key.configured, true)
    assert.equal(saved.snapshot?.asr.key.configured, true)
    assert.equal(saved.snapshot?.ai.baseUrl, aiBaseUrl)
    assert.equal(saved.snapshot?.ai.textModel, aiModel)
    assert.equal(saved.snapshot?.asr.model, asrModel)

    const aiFile = path.join(dataRoot, 'data', 'ai_config.json')
    const credentialsFile = path.join(dataRoot, 'data', 'credentials.json')
    const downloadConfig = path.join(dataRoot, 'data', 'config.json')
    assert.equal(fs.existsSync(aiFile), true, '真实 Python 应写出临时 ai_config.json')
    assert.equal(fs.existsSync(credentialsFile), true, '真实 Python 应写出临时 credentials.json')
    assert.equal(fs.existsSync(downloadConfig), true, '真实 Python 应写出临时 config.json')

    const aiJson = readJson(aiFile)
    assert.equal(deepContains(aiJson, aiModel), true)
    assert.equal(deepContains(aiJson, secret), false, 'ai_config.json 不得存明文密钥')
    assert.equal(deepContains(readJson(credentialsFile), secret), true, '密钥应落在临时 credentials.json')
    assert.equal(
      deepContains(readJson(downloadConfig), path.join(tempRoot, 'downloads')),
      true,
      '下载目录应落在临时 config.json'
    )

    const reread = await getSettings({ config })
    assert.equal(reread.ok, true, reread.error)
    assert.equal(reread.snapshot?.ai.baseUrl, aiBaseUrl)
    assert.equal(reread.snapshot?.asr.model, asrModel)
    assert.equal(reread.snapshot?.ai.key.configured, true)
    assert.equal(JSON.stringify(reread).includes(secret), false)

    const cleared = await patchSettings({ ai: { clearSecret: true }, asr: { clearSecret: true } }, { config })
    assert.equal(cleared.ok, true, cleared.error)
    assert.deepEqual(cleared.secretActions, { ai: 'cleared', asr: 'cleared' })
    assert.equal(cleared.snapshot?.ai.key.configured, false)
    assert.equal(cleared.snapshot?.asr.key.configured, false)
    assert.equal(deepContains(readJson(credentialsFile), secret), false, '清除后临时 credentials 不得残留密钥')

    assert.deepEqual(realHashes(), beforeReal, '真实用户配置文件在测试前后必须逐字节不变')
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})
