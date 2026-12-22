
/**
 * status / info 真实只读测试（第三轮）。
 *
 * 目标：用真实 Python CLI 验证两条「只读」服务：
 *   1. `status --json`：19 个功能清单、AI/ASR 摘要、路径字段可解析；
 *   2. `info <fixture_bi.srt> --json`：fixture 必须是 142 cue，连续两次输出一致。
 *
 * 边界：
 * - 只允许 `status`（不追加 --ping）与 `info`；不调用 settings / 模型 / ffprobe 之外的重活；
 * - 不写 Python 工程：设置 PYTHONDONTWRITEBYTECODE=1，并在测试前后校验
 *   fixture_bi.srt 与 Python ai_config.json 的 SHA256；
 * - 失败路径（文件不存在 / 不支持的扩展名）连续执行两次，错误信封逐字一致；
 * - 不传 --data-root / VT_DATA_ROOT 覆盖，避免把只读测试引到第二数据根。
 *
 * 运行：npm run test:status-info
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')
const EXPECTED_CUES = 142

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

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function safeHash(file: string): string {
  try {
    return sha256(file)
  } catch {
    return 'missing'
  }
}

interface CliRun {
  status: number | null
  stdout: string
  stderr: string
  json: Record<string, unknown> | null
}

function runCli(args: string[]): CliRun {
  assert.ok(PROJECT, '未找到 Python 工程；请设置 VT_PYTHON_ROOT')
  const result = spawnSync(PROJECT.python, [PROJECT.cli, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8'
    }
  })

  const stdout = String(result.stdout || '').trim()
  let json: Record<string, unknown> | null = null
  if (stdout) {
    try {
      const parsed: unknown = JSON.parse(stdout)
      json = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      json = null
    }
  }

  return {
    status: result.status,
    stdout,
    stderr: String(result.stderr || '').trim(),
    json
  }
}

function assertJsonEnvelope(run: CliRun, expectedOk: boolean, label: string): Record<string, unknown> {
  assert.equal(run.status, expectedOk ? 0 : 1, `${label} 退出码；stderr=${run.stderr}`)
  assert.ok(run.json, `${label} stdout 必须是单个 JSON 对象；实际=${run.stdout.slice(0, 200)}`)
  assert.equal(run.json.ok, expectedOk, `${label} ok 字段`)
  return run.json
}

function featureIds(payload: Record<string, unknown>): string[] {
  const features = payload.features
  assert.ok(Array.isArray(features), 'status.features 必须是数组')
  return features
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => String(item.id || ''))
}

test('Python 工程可发现（只读测试前置）', { skip: needProject }, () => {
  assert.ok(PROJECT, '未找到 <root>/tools/python/python.exe + src/agent_cli.py')
  assert.ok(isFile(FIXTURE), `缺少夹具：${FIXTURE}`)
  assert.ok(isFile(PROJECT.cli), `缺少 CLI：${PROJECT.cli}`)
})

test('status --json 返回 20 个注册功能（19 可用）且连续两次一致', { skip: needProject }, () => {
  const first = runCli(['status', '--json'])
  const payload = assertJsonEnvelope(first, true, 'status 第一次')

  assert.equal(typeof payload.version, 'string', 'status.version')
  assert.equal(path.resolve(String(payload.app_root || '')), path.resolve(PROJECT!.root), 'app_root')
  assert.equal(path.resolve(String(payload.python || '')), path.resolve(PROJECT!.python), 'python')
  assert.ok(typeof payload.data_root === 'string' && path.isAbsolute(payload.data_root), 'data_root 绝对路径')

  const ids = featureIds(payload)
  assert.equal(ids.length, 20, '功能清单应为 20 项')
  assert.equal(new Set(ids).size, ids.length, '功能 id 不得重复')
  assert.ok(ids.includes('status') && ids.includes('info'), 'status / info 必须在清单里')

  const features = payload.features as Array<Record<string, unknown>>
  for (const feature of features) {
    if (String(feature.id) === 'workbench') {
      assert.equal(feature.available, false, '旧 Qt workbench 后端归档后应为 available=false')
      assert.match(String(feature.detail || ''), /缺少模块 vt_engine_ui/, 'workbench 应报告缺失 Qt 后端')
    } else {
      assert.equal(feature.available, true, `功能 ${String(feature.id)} 应为 available=true`)
    }
  }

  const ai = payload.ai as Record<string, unknown> | undefined
  assert.ok(ai && typeof ai === 'object', 'status.ai 必须是对象')
  assert.equal(typeof ai.configured, 'boolean', 'status.ai.configured')
  const asr = ai.asr as Record<string, unknown> | undefined
  assert.ok(asr && typeof asr === 'object', 'status.ai.asr 必须是对象')
  assert.ok(['service', 'local'].includes(String(asr.mode)), 'status.ai.asr.mode')
  assert.equal(typeof asr.ready, 'boolean', 'status.ai.asr.ready')

  const second = runCli(['status', '--json'])
  const again = assertJsonEnvelope(second, true, 'status 第二次')
  assert.deepEqual(again, payload, 'status 连续两次输出必须一致')
})

test('info fixture_bi.srt = 142 cue，且文件哈希前后不变', { skip: needProject }, () => {
  const before = sha256(FIXTURE)
  const configBefore = safeHash(PROJECT!.config)

  const first = runCli(['info', FIXTURE, '--json'])
  const payload = assertJsonEnvelope(first, true, 'info 第一次')
  assert.equal(path.resolve(String(payload.file || '')), FIXTURE, 'info.file 必须指向夹具绝对路径')
  assert.equal(payload.kind, 'subtitle', 'info.kind')
  assert.equal(payload.format, 'srt', 'info.format')
  assert.equal(payload.n_cues, EXPECTED_CUES, `fixture_bi.srt 必须是 ${EXPECTED_CUES} cue`)
  assert.equal(payload.n_translated, EXPECTED_CUES, 'fixture_bi.srt 双语第二行识别为译文')

  const second = runCli(['info', FIXTURE, '--json'])
  const again = assertJsonEnvelope(second, true, 'info 第二次')
  assert.deepEqual(again, payload, 'info 连续两次输出必须一致')

  assert.equal(sha256(FIXTURE), before, 'info 不得修改夹具文件')
  assert.equal(safeHash(PROJECT!.config), configBefore, 'info 不得修改 Python ai_config.json')
})

test('info 失败路径：文件不存在，连续两次错误一致', { skip: needProject }, () => {
  const missing = path.join(os.tmpdir(), `vt-round3-missing-${process.pid}.srt`)
  assert.equal(fs.existsSync(missing), false, '测试前置：临时文件不应存在')

  const first = runCli(['info', missing, '--json'])
  const payload = assertJsonEnvelope(first, false, 'info 缺失文件第一次')
  assert.match(String(payload.error || ''), /文件不存在/, '错误文案应说明文件不存在')
  assert.equal(String(payload.error).includes(missing), true, '错误应包含规范化后的绝对路径')
  assert.equal(fs.existsSync(missing), false, '失败路径不得创建文件')

  const second = runCli(['info', missing, '--json'])
  const again = assertJsonEnvelope(second, false, 'info 缺失文件第二次')
  assert.deepEqual(again, payload, '失败信封连续两次必须一致')
})

test('info 失败路径：不支持的扩展名，连续两次错误一致', { skip: needProject }, () => {
  const readme = path.join(ROOT, 'README.md')
  assert.ok(isFile(readme), '测试前置：README.md 必须存在')
  const before = sha256(readme)

  const first = runCli(['info', readme, '--json'])
  const payload = assertJsonEnvelope(first, false, 'info 不支持扩展名第一次')
  assert.match(String(payload.error || ''), /无法识别的文件类型：md/, '错误文案应说明扩展名不支持')

  const second = runCli(['info', readme, '--json'])
  const again = assertJsonEnvelope(second, false, 'info 不支持扩展名第二次')
  assert.deepEqual(again, payload, '失败信封连续两次必须一致')
  assert.equal(sha256(readme), before, '失败路径不得修改输入文件')
})
