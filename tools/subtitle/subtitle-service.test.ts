// @version 4.26.1

/**
 * Python subtitle-service 适配层测试（纯 Node / fake runner，不请求真实模型）。
 *
 * 覆盖：
 * 1. translate partial → 旧 ok=true；transcribe partial → 旧 ok=false；
 * 2. 旧 CueDto 只从 segments 生成（不拆双语 SRT）；
 * 3. 大响应 >128 KiB 仍可解析；32 MiB 超限（stdoutLimitHit）不解析截断 JSON；
 * 4. stderr NDJSON 的 requestId / seq 校验；非 JSON 行只作脱敏日志；
 * 5. timeout / canceled 永不返回旧 ok=true；partialOutput 如实标记；
 * 6. 旧 ASR 非 language 覆盖只记 override-ignored；
 * 7. 真实子进程：心跳防误杀、无心跳杀整棵进程树、硬超时。
 *
 * 运行：node --import tsx --test tools/subtitle/subtitle-service.test.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG } from '../../apps/desktop/src/shared/defaults'
import {
  SUBTITLE_MAX_STDOUT_BYTES,
  SUBTITLE_SERVICE_ENTRY_ENV,
  calibrateSubtitle,
  composeSubtitles,
  createSubtitleServiceRunner,
  redactSecrets,
  resolveSubtitleServiceConfig,
  transcribeSubtitles,
  translateSubtitle,
  type SubtitleServiceCall
} from '../../apps/desktop/src/main/services/subtitle-python'
import {
  PythonCliError,
  configurePythonCli,
  resetPythonCliConfig,
  type PythonCliOutcome
} from '../../apps/desktop/src/main/services/python-cli'

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function envelope(call: SubtitleServiceCall, body: Record<string, unknown>): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: true,
      status: 'ok',
      error: null,
      result: body
    })
  })
}

function partialEnvelope(
  call: SubtitleServiceCall,
  body: Record<string, unknown>,
  message = '部分失败'
): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: false,
      status: 'partial',
      error: { code: 'partial', message, detail: null, retryable: false },
      result: body
    })
  })
}

function failureEnvelope(
  call: SubtitleServiceCall,
  code: string,
  message: string,
  partialOutput = false
): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: false,
      status: 'failed',
      error: { code, message, detail: null, retryable: false, partialOutput },
      result: null
    })
  })
}

function tempSrt(name = 'ep01.srt'): { dir: string; srt: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-subtitle-python-'))
  const srt = path.join(dir, name)
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\n你好\n', 'utf8')
  return { dir, srt }
}

function cleanup(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 上子进程可能短暂占用目录 */
  }
}

function translateConfig() {
  return {
    ...DEFAULT_CONFIG.translate,
    service: 'deepl' as const,
    target: '简体中文',
    threads: 4,
    deeplPro: false
  }
}

function segments(count: number, long = 0) {
  return Array.from({ length: count }, (_, index) => ({
    no: index + 1,
    startMs: index * 1000,
    endMs: index * 1000 + 800,
    source: '原文' + index + 'x'.repeat(long),
    translated: index % 2 === 0 ? '译文' + index : null
  }))
}

test('translate partial：旧 ok=true，errors/total 保留，cues 只由 segments 生成', async () => {
  const { dir, srt } = tempSrt()
  try {
    const logs: Array<{ text: string; level: string }> = []
    const runner = async (call: SubtitleServiceCall) => {
      const params = call.request.params
      assert.equal(params.engine, 'deepl')
      assert.equal(path.isAbsolute(String(params.out)), true)
      assert.deepEqual((params.secret as Record<string, string>)?.deeplKey, 'sk-deepl-draft-123')
      return partialEnvelope(call, {
        output: params.out,
        target: '简体中文',
        engine: 'deepl',
        total: 3,
        errors: 1,
        failedChunks: 1,
        segments: segments(3)
      })
    }
    const result = await translateSubtitle(
      { src: srt },
      {
        runner,
        getConfig: () => ({
          ...DEFAULT_CONFIG,
          translate: { ...translateConfig(), deeplKey: 'sk-deepl-draft-123' }
        }),
        onLog: (_scope, text, level) => logs.push({ text, level })
      }
    )

    assert.equal(result.ok, true, 'translate partial 必须映射为旧 ok=true')
    assert.equal(result.total, 3)
    assert.equal(result.errors, 1)
    assert.equal(result.cues?.length, 3)
    assert.equal(result.cues?.[1].translated, undefined, 'translated=null 必须映射为 undefined')
    assert.equal(result.cues?.[0].translated, '译文0')
    assert.equal(result.cues?.[0].start, '00:00:00,000')
    assert.match(logs.map((line) => line.text).join('\n'), /完成·部分/)
    assert.equal(JSON.stringify(logs).includes('sk-deepl-draft-123'), false, '密钥不得进日志')
  } finally {
    cleanup(dir)
  }
})

test('transcribe partial → 旧 ok=false；active 取服务给出的最后一个成功 job', async () => {
  const first = tempSrt('a.mp4')
  const second = tempSrt('b.mp4')
  try {
    const out = path.join(second.dir, 'b.srt')
    fs.writeFileSync(out, '1\n00:00:00,000 --> 00:00:01,000\n末条\n', 'utf8')
    const logs: string[] = []
    const runner = async (call: SubtitleServiceCall) => {
      const params = call.request.params
      return partialEnvelope(call, {
        total: 2,
        failed: 1,
        jobs: [
          {
            name: 'a.mp4',
            source: first.srt,
            output: null,
            count: null,
            language: null,
            durationSec: null,
            error: '解码失败'
          },
          {
            name: 'b.mp4',
            source: second.srt,
            output: out,
            count: 1,
            language: 'zh',
            durationSec: 12,
            error: null
          }
        ],
        active: { name: 'b.mp4', source: second.srt, output: out }
      })
    }
    const result = await transcribeSubtitles(
      { files: [first.srt, second.srt] },
      { runner, onLog: (_scope, text) => logs.push(text) }
    )

    assert.equal(result.ok, false, 'transcribe partial 必须映射为旧 ok=false')
    assert.equal(result.failed, 1)
    assert.equal(result.total, 2)
    assert.equal(result.activeName, 'b.mp4')
    assert.equal(result.activeCues?.[0].text, '末条')
    assert.match(logs.join('\n'), /完成·部分/)
  } finally {
    cleanup(first.dir)
    cleanup(second.dir)
  }
})

test('transcribe：旧 ASR 非 language 覆盖只记 override-ignored，不透传 params', async () => {
  const { dir, srt } = tempSrt('voice.mp4')
  try {
    const logs: string[] = []
    let seen: Record<string, unknown> | null = null
    const runner = async (call: SubtitleServiceCall) => {
      seen = call.request.params
      return envelope(call, {
        total: 1,
        failed: 0,
        jobs: [
          {
            name: 'voice.mp4',
            source: srt,
            output: path.join(dir, 'voice.srt'),
            count: 1,
            language: 'zh',
            durationSec: 1,
            error: null
          }
        ],
        active: null
      })
    }
    await transcribeSubtitles(
      {
        files: [srt],
        options: { model: 'whisper-x', prompt: '提示', protocol: 'openai', language: '中文' }
      },
      { runner, onLog: (_scope, text) => logs.push(text) }
    )

    assert.match(logs.join('\n'), /override-ignored/)
    assert.match(logs.join('\n'), /model/)
    assert.equal(seen?.language, 'zh', 'language 仍应归一后透传')
    assert.equal('model' in (seen || {}), false, '非 language 覆盖不得进入请求')
    assert.equal('prompt' in (seen || {}), false)
    assert.equal('protocol' in (seen || {}), false)
  } finally {
    cleanup(dir)
  }
})

test('大响应：超过 128 KiB 仍按 32 MiB 上限解析，不出现在旧服务的截断错误', async () => {
  const { dir, srt } = tempSrt()
  try {
    const big = segments(700, 300) // 约 300 KB JSON
    assert.ok(Buffer.byteLength(JSON.stringify(big)) > 128 * 1024)
    const runner = async (call: SubtitleServiceCall) =>
      partialEnvelope(call, {
        output: path.join(dir, 'x.zh.srt'),
        target: '简体中文',
        engine: 'bing',
        total: big.length,
        errors: 0,
        failedChunks: 0,
        segments: big
      })
    const result = await translateSubtitle(
      { src: srt },
      {
        runner,
        getConfig: () => ({ ...DEFAULT_CONFIG, translate: { ...DEFAULT_CONFIG.translate, service: 'bing' } })
      }
    )
    assert.equal(result.ok, true)
    assert.equal(result.cues?.length, 700)
  } finally {
    cleanup(dir)
  }
})

test('响应超限：stdoutLimitHit 时不解析截断 JSON，返回 response-too-large', async () => {
  const { dir, srt } = tempSrt()
  try {
    const truncated = '{"version":"1.0.0","requestId":"'
    const runner = async () =>
      outcome({ stdout: truncated, stdoutLimitHit: true })
    const result = await translateSubtitle(
      { src: srt },
      {
        runner,
        getConfig: () => ({ ...DEFAULT_CONFIG, translate: { ...DEFAULT_CONFIG.translate, service: 'bing' } })
      }
    )
    assert.equal(result.ok, false)
    assert.match(result.error || '', /32 MiB/)
    assert.equal(SUBTITLE_MAX_STDOUT_BYTES, 32 * 1024 * 1024)
  } finally {
    cleanup(dir)
  }
})

test('stderr NDJSON：requestId / seq 校验通过才进日志/进度；非 JSON 行脱敏后只作日志', async () => {
  const { dir, srt } = tempSrt()
  try {
    const secret = 'sk-stderr-secret-8899'
    const logs: Array<{ text: string; level: string }> = []
    const progress: Array<{ label: string; pct: number }> = []
    const runner = async (call: SubtitleServiceCall) => {
      const requestId = call.request.requestId
      const emit = (payload: unknown) => call.onStderrLine?.(JSON.stringify(payload))
      emit({ type: 'log', requestId, seq: 1, ts: 'x', level: 'info', scope: 'translate', message: '开始 ' + secret })
      emit({ type: 'progress', requestId, seq: 2, ts: 'x', scope: 'translate', label: '翻译中 1/2', pct: 50, current: 1, total: 2 })
      // 错 requestId：不得进入类型化日志
      emit({ type: 'log', requestId: 'other', seq: 3, ts: 'x', level: 'err', scope: 'translate', message: '伪造' })
      // seq 回退：不得重复消费
      emit({ type: 'log', requestId, seq: 2, ts: 'x', level: 'ok', scope: 'translate', message: '重复' })
      call.onStderrLine?.('plain line with ' + secret)
      return partialEnvelope(call, {
        output: path.join(dir, 'x.zh.srt'),
        target: '简体中文',
        engine: 'deepl',
        total: 1,
        errors: 0,
        failedChunks: 0,
        segments: segments(1)
      })
    }
    const result = await translateSubtitle(
      { src: srt },
      {
        runner,
        getConfig: () => ({
          ...DEFAULT_CONFIG,
          translate: { ...translateConfig(), deeplKey: secret }
        }),
        onLog: (_scope, text, level) => logs.push({ text, level }),
        onProgress: (_scope, label, pct) => progress.push({ label, pct })
      }
    )

    assert.equal(result.ok, true)
    assert.deepEqual(progress, [{ label: '翻译中 1/2', pct: 50 }])
    assert.equal(logs.filter((line) => line.level === 'info').length, 1)
    assert.equal(logs.filter((line) => line.level === 'err').length, 0, '错 requestId 不得冒充错误日志')
    assert.equal(logs.some((line) => line.text === '重复'), false, '重复 seq 不得进入类型化日志')
    assert.equal(JSON.stringify(logs).includes(secret), false, '所有 stderr 日志必须脱敏')
  } finally {
    cleanup(dir)
  }
})

test('timeout / canceled：永不返回旧 ok=true，partialOutput 如实记录', async () => {
  const { dir, srt } = tempSrt()
  try {
    const out = path.join(dir, 'ep01.zh.srt')
    fs.writeFileSync(out, 'partial', 'utf8')
    const logs: string[] = []
    const runner = async () => outcome({ code: null, timedOut: true, timeoutKind: 'idle' })
    const timeout = await translateSubtitle(
      { src: srt, out },
      {
        runner,
        getConfig: () => ({ ...DEFAULT_CONFIG, translate: { ...DEFAULT_CONFIG.translate, service: 'bing' } }),
        onLog: (_scope, text) => logs.push(text)
      }
    )
    assert.equal(timeout.ok, false)
    assert.match(timeout.error || '', /180s|超时/)

    const canceled = await translateSubtitle(
      { src: srt, out },
      {
        runner: async () => outcome({ code: null, canceled: true }),
        getConfig: () => ({ ...DEFAULT_CONFIG, translate: { ...DEFAULT_CONFIG.translate, service: 'bing' } })
      }
    )
    assert.equal(canceled.ok, false)
    assert.match(canceled.error || '', /取消/)
  } finally {
    cleanup(dir)
  }
})

test('calibrate：绝对 out unique + report，rows/hits/seconds 回填；not-found 映射 userError', async () => {
  const { dir, srt } = tempSrt()
  try {
    const existing = path.join(dir, 'ep01.calib.srt')
    fs.writeFileSync(existing, 'existing', 'utf8')
    const runner = async (call: SubtitleServiceCall) => {
      const params = call.request.params
      assert.match(String(params.out), /ep01\.calib\(2\)\.srt$/)
      assert.equal(params.statsOnly, false)
      return envelope(call, {
        modeInput: 'bi',
        modeKey: 'bi',
        statsOnly: false,
        output: params.out,
        report: params.report,
        changes: 2,
        hits: { Endfield: 2 },
        rows: [
          { no: 3, old: '恩德菲尔德', new: '终末地', ref: 'term' },
          { no: 5, old: 'A', new: 'B', ref: 'term' }
        ],
        seconds: 1.234
      })
    }
    const result = await calibrateSubtitle({ src: srt }, { runner })

    assert.equal(result.ok, true)
    assert.equal(result.changes, 2)
    assert.equal(result.hits?.Endfield, 2)
    assert.equal(result.rows?.length, 2)
    assert.equal(result.seconds, '1.23')
    assert.match(result.out || '', /ep01\.calib\(2\)\.srt$/)
    assert.match(result.report || '', /ep01\.calib\(2\)\.md$/)
  } finally {
    cleanup(dir)
  }

  const missing = await calibrateSubtitle({ src: path.join(os.tmpdir(), 'nope-xyz.srt') })
  assert.equal(missing.ok, false)
  assert.equal(missing.userError, true)
})

test('redactSecrets：最长优先，避免短串破坏长串', () => {
  assert.equal(redactSecrets('key=abcdef / short=abc', ['abc', 'abcdef']), 'key=*** / short=***')
})


// ============================================================
// 真实子进程 supervisor：心跳 / idle / 硬超时 / 进程树
// ============================================================

function writeScript(dir: string, name: string, body: string): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, body, 'utf8')
  return file
}

function serviceConfig(dir: string, entry: string) {
  return { root: dir, executable: process.execPath, entry }
}

test('supervisor：stderr 心跳持续到达时，长任务不会被 idle 误杀', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-heartbeat-'))
  try {
    const entry = writeScript(
      dir,
      'heartbeat.cjs',
      [
        "process.stdin.resume()",
        "process.stdin.on('data', () => {})",
        "const timer = setInterval(() => process.stderr.write('{\"type\":\"log\",\"seq\":1}\\n'), 80)",
        "setTimeout(() => {",
        "  clearInterval(timer)",
        "  process.stdout.write(JSON.stringify({ ok: true, beat: 8 }))",
        "}, 1200)"
      ].join('\n')
    )
    const runner = createSubtitleServiceRunner(serviceConfig(dir, entry))
    const result = await runner({
      request: { version: '1.0.0', requestId: 'beat-1', op: 'compose', params: {} },
      timeoutMs: 0,
      idleTimeoutMs: 700,
      maxStdoutBytes: 32 * 1024 * 1024,
      secrets: []
    })

    assert.equal(result.timedOut, false, '持续心跳不得被 idle 误杀')
    assert.equal(result.timeoutKind, undefined)
    assert.match(result.stdout, /"beat":8/)
  } finally {
    cleanup(dir)
  }
})

test('supervisor：无心跳 → idle 终止，并杀掉整棵进程树（含孙进程）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-idle-tree-'))
  try {
    const pidFile = path.join(dir, 'grandchild.pid')
    const tickFile = path.join(dir, 'grandchild.tick')
    const grandchild = writeScript(
      dir,
      'grandchild.cjs',
      [
        "const fs = require('fs')",
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
        `setInterval(() => fs.appendFileSync(${JSON.stringify(tickFile)}, 'x'), 100)`
      ].join('\n')
    )
    const parent = writeScript(
      dir,
      'idle-parent.cjs',
      [
        "const { spawn } = require('child_process')",
        "process.stdin.resume()",
        "process.stdin.on('data', () => {})",
        `process.stdin.on('end', () => { spawn(process.execPath, [${JSON.stringify(grandchild)}], { stdio: 'ignore' }) })`,
        "setInterval(() => {}, 1000)"
      ].join('\n')
    )
    const runner = createSubtitleServiceRunner(serviceConfig(dir, parent))
    const started = Date.now()
    const result = await runner({
      request: { version: '1.0.0', requestId: 'idle-1', op: 'transcribe', params: {} },
      timeoutMs: 0,
      idleTimeoutMs: 400,
      maxStdoutBytes: 32 * 1024 * 1024,
      secrets: []
    })
    const elapsed = Date.now() - started

    assert.equal(result.timedOut, true)
    assert.equal(result.timeoutKind, 'idle')
    assert.ok(elapsed < 4000, `idle 应在 400ms 左右返回，实际 ${elapsed}ms`)

    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    assert.ok(Number.isInteger(pid) && pid > 0, '孙进程应写出数值 PID')
    const sizeAtKill = fs.statSync(tickFile).size
    await new Promise((resolve) => setTimeout(resolve, 350))
    assert.equal(fs.statSync(tickFile).size, sizeAtKill, '孙进程被杀后不得继续写文件')
    assert.throws(() => process.kill(pid, 0), '孙进程应已不存在')
  } finally {
    cleanup(dir)
  }
})

test('supervisor：硬超时会终止进程并返回 timedOut（timeoutKind=hard）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-hard-timeout-'))
  try {
    const entry = writeScript(
      dir,
      'sleep.cjs',
      ["process.stdin.resume()", "setTimeout(() => process.stdout.write('{}'), 5000)"].join('\n')
    )
    const runner = createSubtitleServiceRunner(serviceConfig(dir, entry))
    const started = Date.now()
    const result = await runner({
      request: { version: '1.0.0', requestId: 'hard-1', op: 'compose', params: {} },
      timeoutMs: 250,
      idleTimeoutMs: 0,
      maxStdoutBytes: 32 * 1024 * 1024,
      secrets: []
    })
    const elapsed = Date.now() - started

    assert.equal(result.timedOut, true)
    assert.equal(result.timeoutKind, 'hard')
    assert.ok(elapsed < 3000, `硬超时应立即终止，实际 ${elapsed}ms`)
  } finally {
    cleanup(dir)
  }
})


test("大响应端到端：真实子进程输出 200 KiB，越过旧 128 KiB 上限仍能解析", async () => {
  const { dir, srt } = tempSrt()
  try {
    const service = path.join(dir, 'large.cjs')
    fs.writeFileSync(
      service,
      [
        "let input = ''",
        "process.stdin.on('data', (d) => { input += d })",
        "process.stdin.on('end', () => {",
        "  const req = JSON.parse(input)",
        "  const segments = Array.from({ length: 600 }, (_, i) => ({",
        "    no: i + 1, startMs: i * 1000, endMs: i * 1000 + 800,",
        "    source: '原文' + i + 'y'.repeat(260), translated: '译文' + i",
        "  }))",
        "  process.stdout.write(JSON.stringify({",
        "    version: '1.0.0', requestId: req.requestId, op: req.op,",
        "    ok: true, status: 'ok', error: null,",
        "    result: { output: req.params.out, target: '简体中文', engine: 'bing',",
        "      total: segments.length, errors: 0, failedChunks: 0, segments }",
        "  }))",
        "})"
      ].join('\n'),
      'utf8'
    )
    const runner = createSubtitleServiceRunner({ root: dir, executable: process.execPath, entry: service })
    const result = await translateSubtitle(
      { src: srt },
      {
        runner,
        getConfig: () => ({ ...DEFAULT_CONFIG, translate: { ...DEFAULT_CONFIG.translate, service: 'bing' } })
      }
    )
    assert.equal(result.ok, true)
    assert.equal(result.cues?.length, 600)
    assert.ok(Buffer.byteLength(JSON.stringify(result.cues)) > 128 * 1024)
  } finally {
    cleanup(dir)
  }
})


// ============================================================
// 生产入口解析：默认 _subtitle_cli.py / env 覆盖 / missing-entry
// ============================================================

function entryRootWith(relative: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-subtitle-entry-'))
  if (relative) {
    const file = path.join(dir, ...relative.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '# fake entry', 'utf8')
  }
  return dir
}

test('入口解析：仅给 VT_PYTHON_ROOT 时默认解析到实际存在的 src/features/_subtitle_cli.py', () => {
  const root = entryRootWith('src/features/_subtitle_cli.py')
  try {
    resetPythonCliConfig()
    const resolved = resolveSubtitleServiceConfig({
      VT_PYTHON_ROOT: root
    })
    assert.equal(
      resolved.entry,
      path.join(root, 'src', 'features', '_subtitle_cli.py'),
      '默认入口不得再指向 src/subtitle_service.py'
    )
    assert.equal(resolved.root, path.resolve(root))
  } finally {
    resetPythonCliConfig()
    cleanup(root)
  }
})

test('入口解析：VT_SUBTITLE_SERVICE_ENTRY 覆盖优先于默认入口', () => {
  const root = entryRootWith('src/features/_subtitle_cli.py')
  try {
    const custom = path.join(root, 'src', 'features', '_subtitle_service.py')
    fs.writeFileSync(custom, '# fake custom entry', 'utf8')
    resetPythonCliConfig()
    configurePythonCli({ root, executable: process.execPath })
    const resolved = resolveSubtitleServiceConfig({
      [SUBTITLE_SERVICE_ENTRY_ENV]: custom
    })
    assert.equal(resolved.entry, custom)
  } finally {
    resetPythonCliConfig()
    cleanup(root)
  }
})

test('入口解析：默认和 env 候选都不存在时抛 missing-entry，错误消息列出全部候选路径', () => {
  const root = entryRootWith(null)
  try {
    const custom = path.join(root, 'missing', 'custom-entry.py')
    resetPythonCliConfig()
    configurePythonCli({ root, executable: process.execPath })
    assert.throws(
      () => resolveSubtitleServiceConfig({ [SUBTITLE_SERVICE_ENTRY_ENV]: custom }),
      (error: unknown) => {
        assert.ok(error instanceof PythonCliError)
        assert.equal(error.kind, 'missing-entry')
        assert.match(error.message, /src[\\/]features[\\/]_subtitle_cli\.py/)
        assert.match(error.message, /custom-entry\.py/)
        return true
      }
    )
  } finally {
    resetPythonCliConfig()
    cleanup(root)
  }
})

test('composeSubtitles：removeSubAfter 只清理临时 .ass（含校验失败路径），不碰用户的 srt / 普通 ass', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-compose-cleanup-'))
  try {
    const missingVideo = path.join(root, 'missing.mp4')
    // 1) 带 removeSubAfter 的临时 .ass：即使参数校验提前失败（视频不存在）也要被删除。
    const tempAss = path.join(root, '.vt_edit_burn_test.ass')
    fs.writeFileSync(tempAss, '[Script Info]\n')
    const r1 = await composeSubtitles({ video: missingVideo, sub: tempAss, mode: 'burn', removeSubAfter: true })
    assert.equal(r1.ok, false)
    assert.equal(fs.existsSync(tempAss), false, '临时 .ass 应被清理')
    // 2) 同 flag 但 sub 是 .srt：不得删除用户字幕。
    const srt = path.join(root, 'user.srt')
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nhi\n')
    const r2 = await composeSubtitles({ video: missingVideo, sub: srt, mode: 'burn', removeSubAfter: true })
    assert.equal(r2.ok, false)
    assert.equal(fs.existsSync(srt), true, '不得删除 .srt')
    // 3) 未带 flag 的普通 .ass：按用户文件保留。
    const keepAss = path.join(root, 'user.ass')
    fs.writeFileSync(keepAss, '[Script Info]\n')
    const r3 = await composeSubtitles({ video: missingVideo, sub: keepAss, mode: 'burn' })
    assert.equal(r3.ok, false)
    assert.equal(fs.existsSync(keepAss), true, '未带 removeSubAfter 时 .ass 应保留')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
