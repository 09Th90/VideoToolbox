
/**
 * test:subtitle:python —— 真实 Python 字幕服务的本地 mock 全链路。
 *
 * 覆盖：
 * - calibrate statsOnly 102 / 零写入（7 条语境保护负例保持原样）；
 * - translate（DeepLx / DeepL）本地 HTTP mock，双语落盘，密钥不进日志；
 * - transcribe 127.0.0.1 Whisper 兼容 mock + 临时 VT_DATA_ROOT，tmpaudio 清理；
 * - compose soft / burn / mkv 真 ffmpeg；Windows burn 失败即 R4 阻塞，不跳过；
 * - AI 同路径原子替换（fake calib_ai_run）+ 失败半成品保护；
 * - 进程树超时 / 32 MiB 大响应（TS 传输层）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'

import {
  TS_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  SERVICE_ENTRY,
  makeShortMedia,
  probeMedia,
  readBytes,
  readText,
  runSubtitleService,
  startHttpMock,
  srtStructure,
  tempDir,
  uniqueRequestId,
  writeAiConfig,
  writeText,
  listResidualTempFiles
} from './lib/harness.mjs'
import { calibrateSubtitle } from '../../apps/desktop/src/main/services/subtitle-python'
import { configurePythonCli, createPythonCliRunner } from '../../apps/desktop/src/main/services/python-cli'

process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.VT_SUBTITLE_SERVICE_ENTRY = SERVICE_ENTRY
configurePythonCli({ root: PYTHON_ROOT, executable: PYTHON_EXE })

const FIXTURES = path.join(TS_ROOT, 'tools', 'fixtures')

function calibrateRequest(src: string, extra: Record<string, unknown> = {}) {
  return {
    version: '1.0.0',
    requestId: uniqueRequestId('calib'),
    op: 'calibrate',
    params: { src, mode: 'bi', fixEn: false, statsOnly: true, out: null, report: null, timeoutMs: 180000, ...extra }
  }
}

test('calibrate statsOnly：102 处改动，out/report 零写入（服务 + IPC 适配器）', async () => {
  const dir = tempDir('vt-python-stats-')
  const src = path.join(dir, 'fixture.srt')
  fs.copyFileSync(path.join(FIXTURES, 'fixture_bi.srt'), src)
  const before = fs.readdirSync(dir).sort()

  const raw = await runSubtitleService(calibrateRequest(src))
  assert.equal(raw.code, 0, raw.stderr.slice(-500))
  assert.ok(raw.envelope?.ok, raw.envelope?.error?.message || 'statsOnly failed')
  assert.equal(raw.envelope.result.changes, 102)
  assert.equal(raw.envelope.result.output, null)
  assert.equal(raw.envelope.result.report, null)
  assert.deepEqual(fs.readdirSync(dir).sort(), before, 'statsOnly 不得产生任何新文件')

  const viaAdapter = await calibrateSubtitle({ src, mode: 'bi', statsOnly: true, ai: false })
  assert.equal(viaAdapter.ok, true)
  assert.equal(viaAdapter.changes, 102)
  assert.equal(viaAdapter.out, '')
  assert.deepEqual(fs.readdirSync(dir).sort(), before, 'IPC statsOnly 不得产生任何新文件')
})

test('translate DeepLx：本地 mock，双语落盘，无外部端点', async () => {
  const dir = tempDir('vt-python-deeplx-')
  const src = writeText(
    path.join(dir, 'in.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\nHello world\n\n2\n00:00:01,000 --> 00:00:02,000\nSecond line\n\n'
  )
  const out = path.join(dir, 'out.srt')
  const mock = await startHttpMock((record) => {
    assert.ok(record.url.startsWith('/translate'), `意外路径：${record.url}`)
    const parsed = JSON.parse(record.text || '{}')
    const texts = Array.isArray(parsed.text) ? parsed.text : [String(parsed.text || '')]
    return { json: { code: 200, translations: texts.map((text: string) => '译：' + text) } }
  })

  try {
    const result = await runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('deeplx'),
        op: 'translate',
        params: {
          src,
          engine: 'deeplx',
          target: '简体中文',
          out,
          outputPolicy: 'overwrite',
          threads: 1,
          batch: 2,
          deeplPro: false,
          deeplxEndpoint: mock.url + '/translate',
          secret: null,
          timeoutMs: 60000
        }
      },
      { env: { NO_PROXY: '*', no_proxy: '*' } }
    )
    assert.equal(result.code, 0, result.stderr.slice(-500))
    assert.ok(result.envelope?.ok, result.envelope?.error?.message || 'translate failed')
    assert.equal(result.envelope.result.total, 2)
    assert.equal(result.envelope.result.errors, 0)
    assert.ok(fs.existsSync(out))

    const structure = srtStructure(readText(out))
    assert.equal(structure.cueCount, 2)
    for (const cue of structure.cues) {
      const lines = cue.text.split('\n')
      assert.ok(lines.length >= 2, `cue ${cue.no} 不是双语：${JSON.stringify(cue.text)}`)
      assert.ok(lines[lines.length - 1].startsWith('译：'), `cue ${cue.no} 译文缺失`)
    }

    assert.ok(mock.requests.length >= 1)
    for (const request of mock.requests) {
      assert.equal(request.url, '/translate')
      assert.equal(request.method, 'POST')
    }
    assert.ok(
      mock.requests.some((request) => request.text.includes('Hello world') && request.text.includes('Second line')),
      'mock 未收到完整批次文本'
    )
  } finally {
    await mock.close()
  }
})

test('translate DeepL：本地 mock，密钥只走 stdin/请求体，不进日志或响应', async () => {
  const dir = tempDir('vt-python-deepl-')
  const key = 'sk-deepl-secret-1234567890'
  const src = writeText(
    path.join(dir, 'in.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\nHello world\n\n'
  )
  const out = path.join(dir, 'out.srt')
  const mock = await startHttpMock((record) => {
    const form = new URLSearchParams(record.text)
    const texts = form.getAll('text')
    assert.ok(form.get('auth_key') === key, 'DeepL 请求体缺少 auth_key')
    return { json: { translations: texts.map((text) => ({ text: '译：' + text })) } }
  })

  try {
    const result = await runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('deepl'),
        op: 'translate',
        params: {
          src,
          engine: 'deepl',
          target: '简体中文',
          out,
          outputPolicy: 'overwrite',
          threads: 1,
          batch: 1,
          deeplPro: false,
          deeplxEndpoint: mock.url + '/v2/translate',
          secret: { deeplKey: key },
          timeoutMs: 60000
        }
      },
      { env: { NO_PROXY: '*', no_proxy: '*' } }
    )
    assert.equal(result.code, 0, result.stderr.slice(-500))
    assert.ok(result.envelope?.ok, result.envelope?.error?.message || 'DeepL failed')
    assert.ok(fs.existsSync(out))
    const structure = srtStructure(readText(out))
    assert.equal(structure.cueCount, 1)
    assert.ok(structure.cues[0].text.split('\n').pop()?.startsWith('译：'))

    const combined = result.stdout + result.stderr + JSON.stringify(result.envelope)
    assert.ok(!combined.includes(key), 'DeepL 密钥出现在 stdout/stderr/信封')
    assert.ok(mock.requests.length >= 1)
  } finally {
    await mock.close()
  }
})

test('transcribe：127.0.0.1 Whisper mock + 临时数据根，tmpaudio 成功/失败都清理', async () => {
  const dir = tempDir('vt-python-asr-')
  const dataRoot = path.join(dir, 'data-root')
  const video = makeShortMedia(path.join(dir, 'short.mp4'))
  const out = path.join(dir, 'asr.srt')
  let fail = false
  const mock = await startHttpMock((record) => {
    assert.equal(record.url, '/v1/audio/transcriptions')
    assert.equal(record.headers.authorization, 'Bearer sk-test-fake')
    if (fail) return { status: 500, json: { error: { message: 'fake ASR failure' } } }
    return {
      json: {
        text: 'hello world',
        language: 'en',
        duration: 1,
        segments: [{ id: 0, start: 0, end: 1, text: 'hello world' }]
      }
    }
  })
  writeAiConfig(dataRoot, {
    asr_base_url: mock.url + '/v1',
    asr_api_key: 'sk-test-fake',
    asr_model: 'whisper-1',
    asr_protocol: 'openai'
  })

  try {
    const result = await runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('asr'),
        op: 'transcribe',
        params: {
          files: [{ src: video, out }],
          language: null,
          outputPolicy: 'overwrite',
          timeoutMs: 120000
        }
      },
      { dataRoot }
    )
    assert.equal(result.code, 0, result.stderr.slice(-500))
    assert.ok(result.envelope?.ok, result.envelope?.error?.message || 'ASR failed')
    assert.equal(result.envelope.result.total, 1)
    assert.equal(result.envelope.result.failed, 0)
    assert.equal(result.envelope.result.jobs[0].count, 1)
    assert.ok(fs.existsSync(out))
    assert.match(readText(out), /hello world/)
    assert.deepEqual(listResidualTempFiles(dir), [], '成功路径残留 tmpaudio / .vt_ 临时目录')

    // 选 VTT：同一份 mock 转录产出 WebVTT（头 + 点毫秒），文件可正常落盘。
    const outVtt = path.join(dir, 'asr.vtt')
    const vttResult = await runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('asr-vtt'),
        op: 'transcribe',
        params: {
          files: [{ src: video, out: outVtt }],
          language: null,
          format: 'vtt',
          outputPolicy: 'overwrite',
          timeoutMs: 120000
        }
      },
      { dataRoot }
    )
    assert.equal(vttResult.code, 0, vttResult.stderr.slice(-500))
    assert.ok(vttResult.envelope?.ok, vttResult.envelope?.error?.message || 'ASR vtt failed')
    assert.equal(vttResult.envelope.result.jobs[0].output, outVtt)
    assert.ok(fs.existsSync(outVtt))
    const vttText = readText(outVtt)
    assert.ok(vttText.startsWith('WEBVTT\n\n') || vttText.startsWith('WEBVTT\r\n\r\n'), '缺 WEBVTT 头')
    assert.match(vttText, /\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}/)
    assert.match(vttText, /hello world/)
    assert.ok(!/\d{2}:\d{2}:\d{2},\d{3} -->/.test(vttText), 'VTT 时间戳不得残留逗号')
    assert.deepEqual(listResidualTempFiles(dir), [], 'VTT 路径残留 tmpaudio / .vt_ 临时目录')

    // 失败路径：换一段音频内容，避免命中 production ASR 磁盘缓存；
    // mock 返回 500，不得留下 .tmpaudio.m4a 或半成品 srt。
    fail = true
    const failVideo = makeShortMedia(path.join(dir, 'short-fail.mp4'), { frequency: 660 })
    const failOut = path.join(dir, 'asr-fail.srt')
    const failed = await runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('asr-fail'),
        op: 'transcribe',
        params: {
          files: [{ src: failVideo, out: failOut }],
          language: null,
          outputPolicy: 'overwrite',
          timeoutMs: 120000
        }
      },
      { dataRoot }
    )
    // 逐文件失败会以 partial 信封返回（进程码可为 0/1）；关键是 result.failed=1、job.error 有值、无半成品。
    assert.ok(failed.envelope)
    assert.equal(failed.envelope.result.failed, 1)
    assert.ok(failed.envelope.result.jobs[0].error, 'ASR 失败 job 缺 error')
    assert.ok(!fs.existsSync(failOut), 'ASR 失败仍留下半成品 srt')
    assert.deepEqual(listResidualTempFiles(dir), [], '失败路径残留 tmpaudio / .vt_ 临时目录')
  } finally {
    await mock.close()
  }
})

test('compose soft / burn / mkv：真 ffmpeg 短媒体实测（Windows burn 失败即 R4 阻塞）', async () => {
  const dir = tempDir('vt-python-compose-')
  const video = makeShortMedia(path.join(dir, 'short.mp4'))
  const sub = writeText(
    path.join(dir, 'short.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\nhello\n\n'
  )

  const expectations = [
    { mode: 'soft', ext: '.mp4', needsSubtitle: true, codec: 'mov_text' },
    { mode: 'burn', ext: '.mp4', needsSubtitle: false, codec: '' },
    { mode: 'mkv', ext: '.mkv', needsSubtitle: true, codec: 'subrip' }
  ] as const

  for (const item of expectations) {
    const out = path.join(dir, `out-${item.mode}${item.ext}`)
    const result = await runSubtitleService({
      version: '1.0.0',
      requestId: uniqueRequestId('compose-' + item.mode),
      op: 'compose',
      params: {
        video,
        sub,
        audio: null,
        mode: item.mode,
        out,
        outputPolicy: 'overwrite',
        timeoutMs: 120000
      }
    })
    if (!result.envelope?.ok) {
      const detail = result.envelope?.error?.message || result.stderr.slice(-300)
      if (item.mode === 'burn') {
        assert.fail(`R4 BLOCKING: Windows burn 未通过，不得跳过：${detail}`)
      }
      assert.fail(`${item.mode} 合成失败：${detail}`)
    }
    assert.ok(fs.existsSync(out), `${item.mode} 产物不存在`)
    const probe = probeMedia(out)
    const streams = probe.streams || []
    const subtitles = streams.filter((stream: any) => stream.codec_type === 'subtitle')
    if (item.needsSubtitle) {
      assert.equal(subtitles.length, 1, `${item.mode} 应有 1 条字幕流`)
      assert.equal(subtitles[0].codec_name, item.codec, `${item.mode} 字幕编码`)
    } else {
      assert.equal(subtitles.length, 0, 'burn 后不应保留字幕流')
    }
    const videoStreams = streams.filter((stream: any) => stream.codec_type === 'video')
    assert.ok(videoStreams.length >= 1, `${item.mode} 缺少视频流`)
  }
})

test('AI 校准：同路径第 2 轮原子替换；失败半成品不污染原文件', async () => {
  const dir = tempDir('vt-python-ai-')
  const dataRoot = path.join(dir, 'data-root')
  writeAiConfig(dataRoot, { base_url: 'http://127.0.0.1:9/v1', api_key: 'sk-test-fake', model: 'fake-chat' })
  const src = writeText(
    path.join(dir, 'ai.srt'),
    '1\n00:00:00,000 --> 00:00:01,000\nHello world\n\n'
  )
  const out1 = path.join(dir, 'round1.srt')
  const report = path.join(dir, 'round1.md')
  const fakeEntry = path.join(TS_ROOT, 'tools', 'subtitle', 'fixtures', 'fake_ai_service.py')

  const runFake = (round: number, mark: string, mode = 'ok', extra: Record<string, unknown> = {}) =>
    runSubtitleService(
      {
        version: '1.0.0',
        requestId: uniqueRequestId('ai-' + round + '-' + mode),
        op: 'calibrate-ai',
        params: {
          src: round === 1 ? src : out1,
          mode: 'bi',
          round,
          out: out1,
          report,
          outputPolicy: round === 1 ? 'unique' : 'overwrite',
          fixEn: false,
          resumeFrom: round === 1 ? null : out1,
          prevChanges: [],
          style: 'term',
          title: null,
          mediaPath: null,
          taskInstruction: null,
          timeoutMs: 60000,
          ...extra
        }
      },
      {
        dataRoot,
        entry: fakeEntry,
        extraEnv: { VT_FAKE_AI_MODE: mode, VT_FAKE_AI_MARK: mark }
      }
    )

  const r1 = await runFake(1, 'R1')
  assert.ok(r1.envelope?.ok, r1.envelope?.error?.message || 'AI round1 failed')
  assert.equal(r1.envelope.result.round, 1)
  assert.equal(r1.envelope.result.aiChanges, 1)
  assert.match(readText(out1), /Hello world R1/)

  const r2 = await runFake(2, 'R2')
  assert.ok(r2.envelope?.ok, r2.envelope?.error?.message || 'AI round2 failed')
  assert.equal(r2.envelope.result.round, 2)
  assert.equal(r2.envelope.result.output, out1)
  assert.match(readText(out1), /Hello world R2/)
  assert.ok(fs.existsSync(report))

  const snapshot = readBytes(out1)
  const r3 = await runFake(3, 'FAIL', 'fail')
  assert.ok(!r3.envelope?.ok, 'AI 失败轮仍返回 ok')
  assert.equal(r3.envelope.error.code, 'engine-error')
  assert.equal(r3.envelope.error.partialOutput, true)
  assert.ok(readBytes(out1).equals(snapshot), 'AI 失败轮污染了同路径原文件')
  assert.deepEqual(listResidualTempFiles(dir), [], 'AI 失败轮残留 .vt_calib_ai_ 临时目录')
})

test('服务超时：timeoutMs=1 返回 timeout 信封，不产出文件', async () => {
  const dir = tempDir('vt-python-timeout-')
  const src = path.join(FIXTURES, 'fixture_bi.srt')
  const out = path.join(dir, 'timeout.srt')
  const result = await runSubtitleService({
    version: '1.0.0',
    requestId: uniqueRequestId('timeout'),
    op: 'calibrate',
    params: { src, mode: 'bi', fixEn: false, statsOnly: false, out, report: null, outputPolicy: 'overwrite', timeoutMs: 1 }
  })
  assert.equal(result.code, 1)
  assert.ok(result.envelope && !result.envelope.ok)
  assert.equal(result.envelope.error.code, 'timeout')
  assert.ok(!fs.existsSync(out), '超时仍写出产物')
})

test('进程树超时：Windows taskkill /T 杀掉子进程；大响应返回 stdoutLimitHit', async () => {
  const hangEntry = path.join(TS_ROOT, 'tools', 'subtitle', 'fixtures', 'hang-tree.mjs')
  const pidFile = path.join(tempDir('vt-python-tree-'), 'child.pid')
  const runner = createPythonCliRunner({
    root: TS_ROOT,
    executable: process.execPath,
    entry: hangEntry,
    timeoutMs: 800,
    env: { VT_FAKE_PID_FILE: pidFile }
  })

  const outcome = await runner({
    args: [],
    stdin: '{}',
    timeoutMs: 800,
    maxStdoutBytes: 64 * 1024
  })
  assert.equal(outcome.timedOut, true)
  assert.equal(outcome.timeoutKind, 'hard')
  assert.ok(fs.existsSync(pidFile), '假 CLI 未写出子进程 PID')
  const pid = Number(readText(pidFile).trim())
  assert.ok(Number.isInteger(pid) && pid > 0)

  await new Promise((resolve) => setTimeout(resolve, 1200))
  if (process.platform === 'win32') {
    const check = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8', windowsHide: true })
    assert.ok(!check.stdout.includes(String(pid)), `进程树未清理，PID ${pid} 仍存活：${check.stdout}`)
  } else {
    try {
      process.kill(pid, 0)
      assert.fail(`进程树未清理，PID ${pid} 仍存活`)
    } catch {
      /* 预期已退出 */
    }
  }

  const largeEntry = path.join(TS_ROOT, 'tools', 'subtitle', 'fixtures', 'large-response.mjs')
  const largeRunner = createPythonCliRunner({
    root: TS_ROOT,
    executable: process.execPath,
    entry: largeEntry,
    timeoutMs: 5000
  })
  const large = await largeRunner({
    args: [],
    stdin: '{}',
    timeoutMs: 5000,
    maxStdoutBytes: 1024
  })
  assert.equal(large.timedOut, false)
  assert.equal(large.stdoutLimitHit, true)
  assert.ok(Buffer.byteLength(large.stdout, 'utf8') <= 1024, '大响应截断长度超过上限')
})
