
/**
 * 第三轮集成：真实 status / info 只读链路（TS 服务层 → 真实 Python CLI）。
 *
 * R3-04 的 status-info.test.ts 直接执行 Python CLI，证明的是 Python 契约；
 * 本文件补上 TS 归一化层与真实 CLI 的接缝：
 *   getStatus({ config })   → status --json → StatusSnapshot
 *   probeMedia(path,{config}) → info <path> --json → MediaInfo
 *
 * 只读边界：
 * - 不追加 --ping，不调用 settings，不发起模型 / ASR 请求；
 * - PYTHONDONTWRITEBYTECODE=1，测试前后校验 fixture 与真实 ai_config 的 SHA256；
 * - 失败路径用计数 runner 证明“未启动 Python”。
 *
 * 运行：npm run test:status-info
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { getStatus } from '../../apps/desktop/src/main/services/status'
import { probeMedia } from '../../apps/desktop/src/main/services/info'
import type { PythonCliConfig, PythonCliRunner } from '../../apps/desktop/src/main/services/python-cli'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')
const EXPECTED_CUES = 142
const WINDOWS_WAV = 'C:\\Windows\\Media\\Windows Navigation Start.wav'

interface PythonProject {
  root: string
  python: string
  cli: string
  config: string
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function discoverPythonProject(): PythonProject | null {
  const candidates: string[] = []
  const envRoot = (process.env.VT_PYTHON_ROOT || '').trim()
  if (envRoot) candidates.push(path.resolve(envRoot))
  // 目标工程与源 Python 工程同级：<父目录>\视频工具箱
  candidates.push(path.resolve(ROOT, 'engine'))
  candidates.push(path.join(ROOT, 'python'))

  for (const root of candidates) {
    const python = path.join(root, 'tools', 'python', 'python.exe')
    const cli = path.join(root, 'src', 'agent_cli.py')
    if (!isFile(python) || !isFile(cli)) continue
    return {
      root,
      python,
      cli,
      config: path.join(root, 'data', 'ai_config.json')
    }
  }
  return null
}

const PROJECT = discoverPythonProject()
const needProject = PROJECT ? false : '需要本地 Python 工程（engine/tools/python/python.exe + engine/src/agent_cli.py）'

function safeHash(file: string): string {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return 'missing'
  }
}

function configOf(project: PythonProject): PythonCliConfig {
  return {
    root: project.root,
    executable: project.python,
    entry: project.cli,
    timeoutMs: 60_000,
    // 只读测试：不落 __pycache__，也不改任何真实配置。
    env: { PYTHONDONTWRITEBYTECODE: '1' }
  }
}

test('TS status 服务 → 真实 Python：20 个注册功能（19 在位），probe=find_spec', { skip: needProject }, async () => {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  const before = safeHash(PROJECT.config)

  const result = await getStatus({ config: configOf(PROJECT) })
  assert.equal(result.ok, true, `status 失败：${result.error || result.code || '未知原因'}`)
  assert.ok(result.status, 'status 成功必须带快照')

  const snapshot = result.status
  assert.equal(snapshot.probe, 'find_spec', 'TS DTO 必须固定标注 find_spec 探针')
  assert.equal(path.resolve(snapshot.appRoot), path.resolve(PROJECT.root), 'app_root')
  assert.equal(path.resolve(snapshot.python), path.resolve(PROJECT.python), 'python')
  assert.equal(snapshot.features.length, 20, '功能清单应为 20 项')
  assert.equal(new Set(snapshot.features.map((item) => item.id)).size, 20, '功能 id 不得重复')
  const workbench = snapshot.features.find((item) => item.id === 'workbench')
  assert.equal(workbench?.available, false, '旧 Qt workbench 后端归档后应为 available=false')
  assert.match(workbench?.detail || '', /缺少模块 vt_engine_ui/, 'workbench 应报告缺失 Qt 后端')
  assert.equal(
    snapshot.features.filter((item) => item.id !== 'workbench').every((item) => item.available === true),
    true,
    '除 workbench 外其余 19 项应 available=true'
  )
  assert.ok(snapshot.features.some((item) => item.id === 'status'), 'status 必须在清单里')
  assert.ok(snapshot.features.some((item) => item.id === 'info'), 'info 必须在清单里')
  assert.equal(snapshot.ai.asr.mode === 'service' || snapshot.ai.asr.mode === 'local', true, 'ASR mode')

  assert.equal(safeHash(PROJECT.config), before, 'status 不得修改真实 ai_config.json')
})

test('TS status 服务：连续两次真实调用归一化结果一致', { skip: needProject }, async () => {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  const config = configOf(PROJECT)
  const first = await getStatus({ config })
  const second = await getStatus({ config })
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.deepEqual(second.status, first.status, 'status 连续两次归一化结果必须一致')
})

test('TS info 服务 → 真实 Python：fixture 仍为 142 cue，文件不变', { skip: needProject }, async () => {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  assert.ok(isFile(FIXTURE), `缺少夹具：${FIXTURE}`)
  const beforeFixture = safeHash(FIXTURE)
  const beforeConfig = safeHash(PROJECT.config)

  const result = await probeMedia(FIXTURE, { config: configOf(PROJECT) })
  assert.equal(result.ok, true, `info 失败：${result.error || result.code || '未知原因'}`)
  assert.ok(result.info, 'info 成功必须带媒体信息')

  const info = result.info
  assert.equal(path.resolve(info.path), FIXTURE, 'info.path 必须指向夹具绝对路径')
  assert.equal(info.kind, 'subtitle', 'kind')
  assert.equal(info.format, 'srt', 'format')
  assert.equal(info.nCues, EXPECTED_CUES, `fixture_bi.srt 必须是 ${EXPECTED_CUES} cue`)
  assert.equal(info.nTranslated, EXPECTED_CUES, '双语夹具第二行识别为译文')
  assert.equal(info.durationSec, 59.5, '字幕数值时长应为 59.5s')
  assert.equal(info.timeSpan, '00:00:00.000 → 00:00:59.500', '字幕时间轴起止')

  assert.equal(safeHash(FIXTURE), beforeFixture, 'info 不得修改夹具文件')
  assert.equal(safeHash(PROJECT.config), beforeConfig, 'info 不得修改真实 ai_config.json')
})

test('TS info 服务 → 真实 ffprobe：音频媒体返回 codec / channels / sample_rate', { skip: needProject }, async (t) => {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  if (!isFile(WINDOWS_WAV)) {
    t.skip('本机缺少 Windows 示例 WAV，跳过真实 ffprobe 断言')
    return
  }

  const result = await probeMedia(WINDOWS_WAV, { config: configOf(PROJECT) })
  assert.equal(result.ok, true, `ffprobe 失败：${result.error || result.code || '未知原因'}`)
  assert.ok(result.info, '媒体探测成功必须带 info')

  const info = result.info
  assert.equal(info.kind, 'audio', 'kind')
  assert.equal(info.format, 'wav', '容器格式')
  assert.equal(info.audio?.codec, 'pcm_s16le', '音频流编码')
  assert.equal(info.audio?.channels, 2, '声道数')
  assert.equal(info.audio?.sampleRate, 44100, '采样率')
  assert.ok((info.sizeBytes ?? 0) > 0, '文件大小')
})

test('TS info 服务：缺失文件在启动 Python 前拒绝（真实 runner 调用次数 0）', { skip: needProject }, async () => {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  const missing = path.join(ROOT, 'tools', 'fixtures', 'round3-integration-missing.srt')
  assert.equal(fs.existsSync(missing), false, '前置：临时缺失文件不应存在')

  let calls = 0
  const inner: PythonCliRunner = async () => {
    calls += 1
    throw new Error('不应被调用')
  }

  const result = await probeMedia(missing, { config: configOf(PROJECT), runner: inner })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'file-not-found', '失败码')
  assert.equal(calls, 0, '文件不存在时不得启动 Python')
  assert.equal(fs.existsSync(missing), false, '失败路径不得创建文件')
})
