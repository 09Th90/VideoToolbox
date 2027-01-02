/**
 * CL-4 Hermes 内核桥接协议 / 脱敏 / 路径边界单测（纯 Node，不启动内核 worker）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NdjsonLineDecoder, redactSecrets } from '../../apps/desktop/src/main/services/hermes-kernel/client'
import {
  briefInput,
  buildCalibPrompt,
  buildKernelInitParams,
  findCompanionMedia,
  parseToolOutput,
  pruneFinishedJobs,
  retryKernelRunJob,
  shortToolName
} from '../../apps/desktop/src/main/services/hermes-runner'
import {
  assertKernelComponents,
  probeHermes,
  resolveHermesPaths,
  resolveKernelPythonExe
} from '../../apps/desktop/src/main/services/hermes-probe'
import type { HermesSettingsSnapshot } from '../../apps/desktop/src/main/services/hermes-types'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const baseSettings: HermesSettingsSnapshot = {
  ai: { enabled: true, baseUrl: 'https://example.invalid/v1', key: 'sk-test-1234567890abcdef', textModel: 'm-test' },
  calib: {
    chunkCues: 100,
    maxChars: 20000,
    style: '',
    webEnabled: true,
    reasoningEffort: 'medium',
    modeKey: 'auto',
    mediaEnabled: false,
    clusterEnabled: false,
    clusterModels: [],
    fixEn: false,
    report: true,
    statsOnly: false
  },
  hermes: { enabled: true, backgroundReview: true }
}

test('NdjsonLineDecoder 处理跨 chunk 半行与 UTF-8 多字节截断', () => {
  const dec = new NdjsonLineDecoder()
  const payload = JSON.stringify({ type: 'event', text: '中文校准：小调与方舟骑士' }) + '\n' + JSON.stringify({ id: 2, ok: true }) + '\n'
  const bytes = Buffer.from(payload, 'utf8')
  const all: Record<string, unknown>[] = []
  for (let i = 0; i < bytes.length; i += 7) {
    all.push(...dec.push(bytes.subarray(i, i + 7)))
  }
  all.push(...dec.flush())
  assert.equal(all.length, 2)
  assert.equal(all[0].text, '中文校准：小调与方舟骑士')
  assert.equal(all[1].id, 2)
})

test('NdjsonLineDecoder 跳过非协议破损行且不崩溃', () => {
  const dec = new NdjsonLineDecoder()
  const out = dec.push(Buffer.from('not json\n{"ok":true}\n{bad\n', 'utf8'))
  assert.equal(out.length, 1)
  assert.equal(out[0].ok, true)
})

test('redactSecrets 同时脱敏明文与 JSON 转义形态（长度 >= 8）', () => {
  const secret = 'sk-abcdef1234567890"xyz'
  const text = `Authorization: Bearer ${secret} raw; escaped=${JSON.stringify(secret).slice(1, -1)}`
  const red = redactSecrets(text, [secret, 'short'])
  assert.ok(!red.includes(secret))
  assert.ok(!red.includes('abcdef1234567890'))
  assert.ok(red.includes('***REDACTED***'))
})

test('parseToolOutput 解包 structuredContent / content[0].text / {result}', () => {
  const sc = parseToolOutput(JSON.stringify({
    content: [{ type: 'text', text: '{"cueCount": 80}' }],
    structuredContent: { ok: true, data: { cueCount: 80 } },
    isError: false
  }))
  assert.equal(sc.structured.cueCount, 80)

  const contentText = parseToolOutput({ content: [{ type: 'text', text: '{"outputPath":"D:\\\\x.srt","ok":true}' }] })
  assert.equal(contentText.structured.outputPath, 'D:\\x.srt')

  const legacy = parseToolOutput(JSON.stringify({ result: '{"ok":true,"changedCues":12}' }))
  assert.equal(legacy.structured.changedCues, 12)
})

test('shortToolName 与 briefInput 省略敏感/冗长字段', () => {
  assert.equal(shortToolName('mcp__vt_calib__calib_plan'), 'calib_plan')
  const b = briefInput({ sessionId: 's-1', changes: [{ cueIndex: 1, text: 'long' }], validationToken: 'secret-token' })
  assert.ok(!b.includes('long'))
  assert.ok(!b.includes('secret-token'))
  assert.ok(b.includes('sessionId=s-1'))
})

test('主仓路径派生：vendor/hermes-agent、.runtime/hermes-venv、userData/hermes-home、hermes-preset、tools/python 与 engine', () => {
  const p = resolveHermesPaths(ROOT)
  assert.equal(path.resolve(p.vendorDir), path.resolve(ROOT, 'vendor', 'hermes-agent'))
  assert.equal(path.resolve(p.hermesHome), path.resolve(ROOT, 'userData', 'hermes-home'))
  assert.equal(path.resolve(p.presetDir), path.resolve(ROOT, 'hermes-preset', 'vt-calib'))
  assert.equal(path.resolve(p.serverPath), path.resolve(ROOT, 'tools', 'python', 'calib_mcp_server.py'))
  assert.equal(path.resolve(p.engineDir), path.resolve(ROOT, 'engine'))
  assert.equal(path.resolve(p.bridgeScript), path.resolve(ROOT, 'bridge', 'kernel_host.py'))
  const expectedPy =
    process.platform === 'win32'
      ? path.resolve(ROOT, '.runtime', 'hermes-venv', 'Scripts', 'python.exe')
      : path.resolve(ROOT, '.runtime', 'hermes-venv', 'bin', 'python3')
  assert.equal(path.resolve(resolveKernelPythonExe(ROOT)), expectedPy)
})

test('路径只从 root 派生（不读环境变量/外部目录）：夹具 root 内 vendor 与 .runtime 全部落在 root 内', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-hermes-root-'))
  const oldVendor = process.env.VT_HERMES_VENDOR_DIR
  const oldKpy = process.env.VT_KERNEL_PYTHON_EXE
  const oldHpy = process.env.VT_HERMES_PYTHON_EXE
  // 故意设置指向他处的环境变量：新实现必须完全忽略它们
  process.env.VT_HERMES_VENDOR_DIR = path.join(os.tmpdir(), 'vt-should-be-ignored-vendor')
  process.env.VT_KERNEL_PYTHON_EXE = path.join(os.tmpdir(), 'vt-should-be-ignored-kernel-python.exe')
  process.env.VT_HERMES_PYTHON_EXE = path.join(os.tmpdir(), 'vt-should-be-ignored-hermes-python.exe')
  try {
    const vendor = path.join(tmp, 'vendor', 'hermes-agent')
    fs.mkdirSync(path.join(vendor, 'agent'), { recursive: true })
    fs.writeFileSync(path.join(vendor, 'run_agent.py'), '# fixture\n', 'utf8')
    fs.writeFileSync(path.join(vendor, 'agent', 'conversation_loop.py'), '# fixture\n', 'utf8')
    const py = path.join(tmp, '.runtime', 'hermes-venv', 'Scripts', 'python.exe')
    fs.mkdirSync(path.dirname(py), { recursive: true })
    fs.writeFileSync(py, 'fixture', 'utf8')

    const p = resolveHermesPaths(tmp)
    assert.equal(path.resolve(p.vendorDir), path.resolve(vendor))
    assert.equal(p.hermesHome.startsWith(path.resolve(tmp) + path.sep), true)
    assert.equal(p.presetDir.startsWith(path.resolve(tmp) + path.sep), true)
    assert.equal(p.bridgeScript.startsWith(path.resolve(tmp) + path.sep), true)
    const pyExe = resolveKernelPythonExe(tmp)
    if (process.platform === 'win32') {
      assert.equal(path.resolve(pyExe), path.resolve(py))
    }
    assert.equal(path.resolve(pyExe).startsWith(path.resolve(tmp) + path.sep), true, '内核 Python 必须位于 root 内')
    assert.ok(!path.resolve(pyExe).includes('vt-should-be-ignored'))
  } finally {
    if (oldVendor !== undefined) process.env.VT_HERMES_VENDOR_DIR = oldVendor
    else delete process.env.VT_HERMES_VENDOR_DIR
    if (oldKpy !== undefined) process.env.VT_KERNEL_PYTHON_EXE = oldKpy
    else delete process.env.VT_KERNEL_PYTHON_EXE
    if (oldHpy !== undefined) process.env.VT_HERMES_PYTHON_EXE = oldHpy
    else delete process.env.VT_HERMES_PYTHON_EXE
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('内置组件缺失时返回明确中文原因（仅说明程序根内置路径，不提示环境变量或外部盘符）且不崩溃', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-hermes-empty-'))
  try {
    const r = await probeHermes(tmp, baseSettings)
    assert.equal(r.ok, false)
    assert.match(String(r.reason), /未找到内置 Hermes 内核/)
    assert.ok(!/VT_HERMES_VENDOR_DIR|VT_KERNEL_PYTHON_EXE|VT_HERMES_PYTHON_EXE/.test(String(r.reason)))
    assert.ok(!String(r.reason).includes('G:\\'))
    assert.throws(() => assertKernelComponents(tmp, baseSettings), /未找到内置 Hermes 内核/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('buildCalibPrompt 将主仓 canonical 风格映射为 Hermes 枚举（空串 → smart）', () => {
  const prompt = buildCalibPrompt(
    path.join(os.tmpdir(), 'job-1'),
    path.join(os.tmpdir(), 'a.srt'),
    path.join(os.tmpdir(), 'a.calib.srt'),
    { src: path.join(os.tmpdir(), 'a.srt'), modeKey: 'auto', fixEn: true, report: true, statsOnly: false },
    baseSettings,
    null
  )
  assert.match(prompt, /校准风格（style）：smart/)
  assert.ok(!prompt.includes('sk-test-1234567890abcdef'))
})

test('findCompanionMedia 识别同名字幕旁侧媒体文件', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-companion-media-'))
  try {
    const srt = path.join(tmp, 'sample.srt')
    const mp4 = path.join(tmp, 'sample.mp4')
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\n你好\n', 'utf8')
    fs.writeFileSync(mp4, 'fake')
    fs.writeFileSync(path.join(tmp, 'other.mkv'), 'fake')
    assert.equal(findCompanionMedia(srt), mp4)
    assert.equal(findCompanionMedia(path.join(tmp, 'none.srt')), null)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('buildKernelInitParams：reasoningEffort（自定义生效值）/ webEnabled / 集群字段真实写入 init 参数', () => {
  const settings: HermesSettingsSnapshot = {
    ...baseSettings,
    calib: {
      ...baseSettings.calib,
      reasoningEffort: 'ultra',
      webEnabled: false,
      clusterEnabled: true,
      clusterModels: [' ref-a ', 'ref-b', '']
    }
  }
  const params = buildKernelInitParams(settings, ROOT) as {
    ai: Record<string, unknown>
    calib: Record<string, unknown>
    hermes: Record<string, unknown>
    mcp: Record<string, unknown>
  }
  assert.equal(params.calib.reasoningEffort, 'ultra')
  assert.equal(params.calib.webEnabled, false)
  assert.equal(params.calib.clusterEnabled, true)
  assert.deepEqual(params.calib.clusterModels, ['ref-a', 'ref-b'])
  assert.equal(params.ai.textModel, 'm-test')
  assert.equal(params.hermes.backgroundReview, true)
  assert.equal(typeof params.mcp.serverPath, 'string')

  const noModels = buildKernelInitParams(
    { ...settings, calib: { ...settings.calib, clusterEnabled: true, clusterModels: [] } },
    ROOT
  ) as { calib: Record<string, unknown> }
  assert.equal(noModels.calib.clusterEnabled, false, '成员为空时集群模式不启用')
})

test('pruneFinishedJobs：仅淘汰超出上限的已完成旧作业，保留 running 与最近一条', () => {
  const jobs = new Map<string, { jobId: string; status: string }>()
  for (let i = 0; i < 23; i += 1) {
    jobs.set(`done-${i}`, { jobId: `done-${i}`, status: i % 3 === 0 ? 'failed' : i % 3 === 1 ? 'cancelled' : 'done' })
  }
  jobs.set('running-a', { jobId: 'running-a', status: 'running' })
  jobs.set('done-last', { jobId: 'done-last', status: 'done' })
  jobs.set('running-b', { jobId: 'running-b', status: 'running' })

  pruneFinishedJobs(jobs, 20)
  const statuses = [...jobs.values()].map((job) => job.status)
  assert.equal(statuses.filter((s) => s === 'running').length, 2, 'running 作业永不淘汰')
  assert.ok(jobs.has('running-a') && jobs.has('running-b'))
  assert.ok(jobs.has('done-last'), '最新一条已完成记录保留')
  const finished = [...jobs.values()].filter((job) => job.status !== 'running')
  assert.equal(finished.length, 20, '已完成记录只保留最近 20 条')
  assert.equal(jobs.has('done-0'), false, '最旧的已完成记录应被淘汰')
  assert.equal(jobs.has('done-1'), false)
  assert.equal(jobs.has('done-2'), false)
  assert.equal(jobs.has('done-3'), false)
  assert.ok(jobs.has('done-4'))
})

test('retryKernelRunJob：内核 busy 瞬时冲突自动重试，非 busy/取消/重试耗尽按原错误失败', async () => {
  const busyMessage = '已有校准作业正在运行，请等待其完成或先取消当前作业'
  let attempts = 0
  let busyHooks = 0
  const result = await retryKernelRunJob(
    async () => {
      attempts += 1
      if (attempts < 3) throw new Error(busyMessage)
      return { ok: true }
    },
    { delayMs: 1, onBusy: () => { busyHooks += 1 } }
  )
  assert.deepEqual(result, { ok: true })
  assert.equal(attempts, 3)
  assert.equal(busyHooks, 1, 'busy 提示只上报一次')

  let otherAttempts = 0
  await assert.rejects(
    () =>
      retryKernelRunJob(async () => {
        otherAttempts += 1
        throw new Error('模型限流')
      }, { delayMs: 1 }),
    /模型限流/
  )
  assert.equal(otherAttempts, 1, '非 busy 错误不重试')

  let cancelledAttempts = 0
  const cancelled = { value: false }
  await assert.rejects(
    () =>
      retryKernelRunJob(async () => {
        cancelledAttempts += 1
        cancelled.value = true
        throw new Error(busyMessage)
      }, { delayMs: 1, maxRetries: 5, cancelled: () => cancelled.value }),
    /作业已取消/
  )
  assert.equal(cancelledAttempts, 1, '取消后不再继续重试')

  let exhaustedAttempts = 0
  await assert.rejects(
    () =>
      retryKernelRunJob(async () => {
        exhaustedAttempts += 1
        throw new Error(busyMessage)
      }, { delayMs: 1, maxRetries: 2 }),
    new RegExp(busyMessage)
  )
  assert.equal(exhaustedAttempts, 3, '重试次数耗尽后抛出原始 busy 错误')
})
