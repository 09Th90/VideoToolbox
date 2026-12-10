// @version 4.22.5

/**
 * test media-service（R5/P5a 前半）—— 真实 Python 端到端，不经 src/main 适配层。
 *
 * 覆盖（ADR-0002 §4/§5/§9 + P5a 任务书）：
 * - probe：本地 HLS mock 成功（>=720p 降序）、直链 no-quality、404 probe-failed、
 *   挂起 mock + timeoutMs 小值 → timeout 信封；
 * - download-run：直链成功（任务文件夹/video/nFiles/job.json=completed）、
 *   format-not-found、跨进程取消（写 cancel.request 到
 *   <临时数据根>/data/media_jobs/<sha256(jobId)[:24]>/，canceled 信封 + 临时文件清理）；
 * - download-cancel：not-running / cancelling / 终态幂等 / 轮询收敛；
 * - merge：auto 无字幕、SRT 软字幕（durationSec=ffprobe 实测 + 截短>3s warning）、
 *   manual VP8 重编码重试、partial 一成一败、全失败 merge-failed；
 * - split：copy 两段 verified（-g 30）、durations 语法、单关键帧 partial+failed[]、
 *   points/durations 混用 invalid-request；
 * - 协议：stdout 恰好一个 JSON 信封、stderr 每行 NDJSON（seq/scope/ts 校验）、
 *   未知字段 invalid-request、超时信封；
 * - schema：每个输出对照 contracts/media-service.schema.json（Python jsonschema
 *   子进程，根 oneOf + 定向 $def 双口径），26 条 examples 全过；
 * - 隔离负例：全程真实学习库 SHA256/size 前后一致（mtime 同字节重写只记录不判失败）。
 *
 * 运行：node --import tsx --test tools/media/python.test.ts
 * （与 test:subtitle:python 同款运行器；不改 package.json）
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test, { after, before } from 'node:test'

import {
  FFMPEG,
  HARNESS_DATA_ROOT,
  PYTHON_EXE,
  REAL_KB,
  TS_ROOT,
  mediaEntry,
  mediaJobDir,
  probeMedia,
  runMediaService,
  startHangingHttpMock,
  startLocalForwardProxyMock,
  startMediaHttpMock,
  startMediaService,
  uniqueRequestId,
  verifyMedia
} from './lib/harness.mjs'

const SCHEMA_PATH = path.join(TS_ROOT, 'contracts', 'media-service.schema.json')

verifyMedia()
if (!fs.existsSync(SCHEMA_PATH)) throw new Error(`缺少契约 schema：${SCHEMA_PATH}`)

// ---------------------------------------------------------------------------
// 隔离基线：任何服务启动前先给真实学习库留指纹。
// ---------------------------------------------------------------------------
interface KbFingerprint { sha256: string; size: number; mtimeNs: bigint }

function kbFingerprint(): KbFingerprint {
  // 安装态引擎是只读随包目录，学习库可能尚未生成：把「不存在」也当作一种稳定基线，
  // 这样断言仍然能发现运行期新建/改写（不存在 → 存在 会直接判不等）。
  if (!fs.existsSync(REAL_KB)) return { sha256: 'ABSENT', size: 0, mtimeNs: 0n }
  const st = fs.statSync(REAL_KB, { bigint: true })
  const hash = crypto.createHash('sha256').update(fs.readFileSync(REAL_KB)).digest('hex')
  return { sha256: hash.toUpperCase(), size: Number(st.size), mtimeNs: st.mtimeNs }
}

let KB_BEFORE: KbFingerprint
before(() => {
  assert.ok(fs.existsSync(mediaEntry()), `media-service 入口不存在：${mediaEntry()}`)
  KB_BEFORE = kbFingerprint()
})

after(() => {
  const kbAfter = kbFingerprint()
  assert.equal(kbAfter.sha256, KB_BEFORE.sha256,
    `真实学习库 SHA256 被改写：${KB_BEFORE.sha256} -> ${kbAfter.sha256}`)
  assert.equal(kbAfter.size, KB_BEFORE.size,
    `真实学习库 size 被改写：${KB_BEFORE.size} -> ${kbAfter.size}`)
  if (kbAfter.mtimeNs !== KB_BEFORE.mtimeNs) {
    // 基线已观察到既有链路同字节重写 mtime 的现象：记录但不判失败。
    console.warn(`[p5a] 真实学习库 mtime 变化但内容一致（记录不判失败）：` +
      `${KB_BEFORE.mtimeNs} -> ${kbAfter.mtimeNs}`)
  }
})

// ---------------------------------------------------------------------------
// schema 校验：Python jsonschema 子进程（代码经 -c 传入，JSON 走 stdin）。
// ---------------------------------------------------------------------------
const VALIDATOR_CODE = [
  'import json, sys',
  'from jsonschema import Draft202012Validator',
  'payload = json.loads(sys.stdin.read())',
  'schema = json.load(open(payload["schemaPath"], encoding="utf-8"))',
  'defs = schema["$defs"]',
  'def collect(obj, target):',
  '    v = Draft202012Validator(target)',
  '    return [{"path": list(e.absolute_path), "message": e.message} for e in v.iter_errors(obj)]',
  'mode = payload.get("mode", "run")',
  'if mode == "examples":',
  '    failures, total = [], 0',
  '    for name, defn in defs.items():',
  '        for i, example in enumerate(defn.get("examples", [])):',
  '            total += 1',
  '            es = collect(example, {"$ref": "#/$defs/%s" % name, "$defs": defs})',
  '            if es:',
  '                failures.append({"def": name, "index": i, "errors": es[:3]})',
  '    print(json.dumps({"total": total, "failures": failures}))',
  'else:',
  '    envelope = payload["envelope"]',
  '    report = {"envelopeRoot": collect(envelope, schema), "envelopeDef": [], "events": []}',
  '    dn = payload.get("defName")',
  '    if dn:',
  '        report["envelopeDef"] = collect(envelope, {"$ref": "#/$defs/%s" % dn, "$defs": defs})',
  '    for idx, ev in enumerate(payload.get("events", [])):',
  '        if ev.get("type") not in ("log", "progress"):',
  '            report["events"].append({"index": idx, "path": [], "message": "type must be log|progress"})',
  '            continue',
  '        name = "LogEvent" if ev["type"] == "log" else "ProgressEvent"',
  '        for e in collect(ev, {"$ref": "#/$defs/%s" % name, "$defs": defs}):',
  '            report["events"].append({"index": idx, "path": list(e.absolute_path), "message": e.message})',
  '    print(json.dumps(report))'
].join('\n')

function runSchemaValidator(payload: Record<string, unknown>): any {
  const result = spawnSync(PYTHON_EXE, ['-c', VALIDATOR_CODE], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`jsonschema 校验子进程失败 rc=${result.status}：${(result.stderr || '').slice(-500)}`)
  }
  return JSON.parse(result.stdout)
}

/** 每类 op 的成功信封定向 $def（partial 走 MergePartial/SplitPartial，其余失败走 ErrorEnvelope）。 */
function envelopeDefFor(op: string, envelope: any): string {
  if (envelope.status === 'partial') {
    return op === 'merge-run' ? 'MergePartial' : 'SplitPartial'
  }
  if (!envelope.ok) return 'ErrorEnvelope'
  switch (op) {
    case 'download-probe': return 'ProbeSuccess'
    case 'download-run': return 'DownloadRunSuccess'
    case 'download-cancel': return 'DownloadCancelSuccess'
    case 'merge-run': return 'MergeSuccess'
    case 'split-run': return 'SplitSuccess'
    default: throw new Error(`未知 op：${op}`)
  }
}

interface ServiceResult {
  code: number | null
  stdout: string
  stderr: string
  envelope: any
  events: any[]
  timedOut: boolean
}

/**
 * 端到端协议断言：stdout 恰好一个 JSON 信封、rc 与 ok 一致、stderr 全 NDJSON、
 * seq/scope/requestId/ts 合法、信封过根 schema + 定向 $def、事件逐条过契约。
 */
function assertServiceProtocol(result: ServiceResult, request: any, options: { strictSeq?: boolean } = {}) {
  const strictSeq = options.strictSeq !== false
  const lines = result.stdout.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim())
  assert.equal(lines.length, 1, `stdout 必须恰好一个 JSON 信封：${JSON.stringify(result.stdout.slice(0, 300))}`)
  const envelope = JSON.parse(lines[0])
  assert.deepEqual(envelope, result.envelope, 'harness envelope 与 stdout 信封不一致')
  assert.equal(envelope.version, '1.0.0')
  assert.equal(envelope.requestId, request.requestId)
  assert.equal(envelope.op, request.op)
  assert.equal(result.code, envelope.ok ? 0 : 1, '退出码必须与信封 ok 一致（0=ok，1=failed/partial）')
  assert.equal(result.timedOut, false, '服务进程被 harness 看门狗杀死（超出 timeoutMs）')

  // stderr：每行 NDJSON，禁止裸文本
  for (const event of result.events) {
    assert.ok(event.type !== 'raw', `stderr 出现非 NDJSON 行：${JSON.stringify(event.line || event)}`)
    assert.ok(event.type === 'log' || event.type === 'progress', `非法事件类型：${event.type}`)
    assert.equal(event.scope, 'download', `事件 scope 恒为 download：${JSON.stringify(event)}`)
    assert.equal(event.requestId, request.requestId, '事件 requestId 与请求不一致')
    assert.ok(!Number.isNaN(Date.parse(event.ts)), `事件 ts 不是 ISO-8601：${event.ts}`)
    if (event.type === 'log') {
      assert.ok(typeof event.message === 'string' && event.message.length >= 1, 'log 事件 message 不能为空')
    } else {
      assert.ok(Number.isInteger(event.current) && Number.isInteger(event.total) && Number.isInteger(event.pct),
        `progress 事件字段必须是整数：${JSON.stringify(event)}`)
    }
  }

  // seq：全局唯一且从 1 开始；顺序敏感场景要求严格递增（线程并发场景放宽为排列）。
  const seqs = result.events.map((event) => event.seq)
  for (const seq of seqs) {
    assert.ok(Number.isInteger(seq) && seq >= 1, `seq 必须是 >=1 的整数：${seq}`)
  }
  assert.equal(new Set(seqs).size, seqs.length, 'seq 不得重复')
  if (seqs.length) {
    assert.deepEqual([...seqs].sort((a, b) => a - b), seqs.map((_, i) => i + 1), 'seq 必须覆盖 1..N 无空洞')
    if (strictSeq) {
      assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'seq 必须严格递增')
    }
  }

  // schema：根 oneOf + 定向 $def 双口径
  const report = runSchemaValidator({
    schemaPath: SCHEMA_PATH,
    envelope,
    events: result.events,
    defName: envelopeDefFor(request.op, envelope)
  })
  assert.equal(report.envelopeRoot.length, 0,
    `信封不符合契约根 schema：${JSON.stringify(report.envelopeRoot.slice(0, 3))}`)
  assert.equal(report.envelopeDef.length, 0,
    `信封不符合 ${envelopeDefFor(request.op, envelope)}：${JSON.stringify(report.envelopeDef.slice(0, 3))}`)
  assert.equal(report.events.length, 0, `stderr 事件不符合契约：${JSON.stringify(report.events.slice(0, 3))}`)
  return envelope
}

// ---------------------------------------------------------------------------
// 媒体生成夹具（与 Python tests/test_media_service.py 同口径，ffmpeg lavfi）。
// ---------------------------------------------------------------------------
function makeVideo(dir: string, name: string, opts: { dur?: number; size?: string; gop?: number | null; withAudio?: boolean } = {}) {
  const { dur = 3.0, size = '320x240', gop = null, withAudio = true } = opts
  const target = path.join(dir, name)
  fs.mkdirSync(dir, { recursive: true })
  const cmd = [FFMPEG, '-y', '-f', 'lavfi', '-i', `color=c=blue:s=${size}:r=30:d=${dur}`]
  if (withAudio) cmd.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`)
  cmd.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
  if (gop) cmd.push('-g', String(gop))
  if (withAudio) cmd.push('-c:a', 'aac')
  cmd.push('-shortest', target)
  const result = spawnSync(cmd[0] as string, cmd.slice(1), { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg 生成短片失败：${(result.stderr || '').slice(-400)}`)
  }
  return target
}

function makeM4a(dir: string, name: string, dur = 3.0) {
  const target = path.join(dir, name)
  fs.mkdirSync(dir, { recursive: true })
  const result = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`, '-c:a', 'aac', target],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg 生成 m4a 失败：${(result.stderr || '').slice(-400)}`)
  }
  return target
}

function makeWebmVp8(dir: string, name: string, dur = 3.0) {
  const target = path.join(dir, name)
  fs.mkdirSync(dir, { recursive: true })
  const result = spawnSync(FFMPEG, ['-y', '-f', 'lavfi', '-i', `color=c=red:s=160x120:r=10:d=${dur}`,
    '-c:v', 'libvpx', '-b:v', '100k', '-an', target],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg 生成 VP8 webm 失败（libvpx 不可用？）：${(result.stderr || '').slice(-400)}`)
  }
  return target
}

function writeSrt(file: string, cues: Array<[number, number, string]>) {
  const stamp = (sec: number) => {
    const ms = Math.round(sec * 1000)
    const hh = String(Math.floor(ms / 3600000)).padStart(2, '0')
    const mm = String(Math.floor((ms / 60000) % 60)).padStart(2, '0')
    const ss = String(Math.floor((ms / 1000) % 60)).padStart(2, '0')
    const mmm = String(ms % 1000).padStart(3, '0')
    return `${hh}:${mm}:${ss},${mmm}`
  }
  let text = ''
  cues.forEach(([a, b, line], i) => {
    text += `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${line}\n\n`
  })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  return file
}

/** 本地 HLS mock 素材：1280x720 短片 → index.m3u8 + master.m3u8（720p）。 */
function makeHls(work: string, dur = 2.0) {
  const src = makeVideo(work, 'hls_src.mp4', { dur, size: '1280x720' })
  const hlsDir = path.join(work, 'hls')
  fs.mkdirSync(hlsDir, { recursive: true })
  const result = spawnSync(FFMPEG, ['-y', '-i', src, '-c', 'copy', '-f', 'hls',
    '-hls_time', '1', '-hls_list_size', '0',
    '-hls_segment_filename', path.join(hlsDir, 'seg%02d.ts'),
    path.join(hlsDir, 'index.m3u8')],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成 HLS 失败：${(result.stderr || '').slice(-400)}`)
  fs.writeFileSync(path.join(hlsDir, 'master.m3u8'), [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.42c01f,mp4a.40.2"',
    'index.m3u8',
    ''
  ].join('\n'), 'utf8')
  return hlsDir
}

/** 把 hls 目录里所有文件映射成 mock 路由（index.m3u8 引用的分片是相对路径）。 */
function hlsRoutes(hlsDir: string): Record<string, { file: string; contentType: string }> {
  const routes: Record<string, { file: string; contentType: string }> = {}
  for (const name of fs.readdirSync(hlsDir)) {
    const contentType = name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t'
    routes[`/hls/${name}`] = { file: path.join(hlsDir, name), contentType }
  }
  return routes
}

/** 跨进程取消用的下载源：360s 160x120 ultrafast（约 3.3MB；窗口靠代理节流拉长）。 */
function makeBigSource(work: string) {
  fs.mkdirSync(work, { recursive: true })
  const target = path.join(work, 'big_src.mp4')
  const result = spawnSync(FFMPEG, ['-y',
    '-f', 'lavfi', '-i', 'color=c=green:s=160x120:r=10:d=360',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=360',
    '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-shortest', target],
    { encoding: 'utf8', windowsHide: true, timeout: 300000 })
  if (result.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg 生成大文件失败：${(result.stderr || '').slice(-400)}`)
  }
  return target
}

/**
 * download-run 的封闭网络环境：
 * · VT_YTDLP_PROXY=<本地正向代理> —— 生产 ytdlp_proxy_args 的 ① 显式覆盖通道，
 *   原样返回、完全跳过系统代理探测（真实出网校验）与内置 mihomo 引导；
 * · VT_PROXY_LOCK=0 —— 生产文档开关，跳过出口节点锁定（避免触碰真实代理控制口）。
 * 两者都只是测试进程 env，不改任何生产配置。
 */
function downloadTestEnv(proxyUrl: string) {
  return { VT_PROXY_LOCK: '0', VT_YTDLP_PROXY: proxyUrl }
}

function writeJobJson(jobId: string, state: string) {
  const dir = mediaJobDir(HARNESS_DATA_ROOT, jobId)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'job.json')
  fs.writeFileSync(file, JSON.stringify({
    version: '1.0.0', jobId, state, pid: 0, startedAt: '', updatedAt: '', dir: null
  }), 'utf8')
  return dir
}

function readJobState(jobId: string): string {
  const file = path.join(mediaJobDir(HARNESS_DATA_ROOT, jobId), 'job.json')
  if (!fs.existsSync(file)) return ''
  return String(JSON.parse(fs.readFileSync(file, 'utf8')).state || '')
}

function requestOf(op: string, params: Record<string, unknown>, requestIdPrefix: string) {
  return { version: '1.0.0', requestId: uniqueRequestId(requestIdPrefix), op, params }
}

function listTempPartFiles(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(part|ytdl)$/i.test(entry.name)) found.push(full)
    }
  }
  walk(root)
  return found
}

// ---------------------------------------------------------------------------
// probe
// ---------------------------------------------------------------------------
test('probe：本地 HLS mock 成功，formats 仅 >=720p 且按 height 降序', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-hls'))
  const hlsDir = makeHls(work)
  const mock = await startMediaHttpMock(hlsRoutes(hlsDir))
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-probe', { url: `${mock.url}/hls/master.m3u8`, timeoutMs: 120000 }, 'p5a-probe')
    // 探测走 fetch_info_json → cookie/代理构建链：同样用封闭代理 env，
    // 系统代理探测与游客 cookie 抓取（youtube.com）都被钉在 127.0.0.1。
    const result = await runMediaService(request, { extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })

    assert.equal(envelope.status, 'ok')
    const probe = envelope.result
    assert.ok(probe.title && probe.title.length >= 1, `title 不能为空：${probe.title}`)
    assert.ok((probe.durationSec ?? 0) >= 1.0, `durationSec 应反映片长：${probe.durationSec}`)
    assert.ok(String(probe.webpageUrl).startsWith('http://127.0.0.1'), 'webpageUrl 应回显 mock 地址')
    assert.ok(probe.formats.length >= 1, '至少一档 >=720p')
    const heights = probe.formats.map((f: any) => f.height)
    assert.ok(heights.every((h: number) => h >= 720), `所有档位必须 >=720：${heights}`)
    assert.deepEqual(heights, [...heights].sort((a, b) => b - a), 'formats 必须按 height 降序')
    assert.equal(new Set(heights).size, heights.length, '每个高度只保留一档')
    assert.equal(probe.recommendedFormatId, probe.formats[0].formatId, 'recommended = 第一档')
    for (const format of probe.formats) {
      assert.deepEqual(Object.keys(format).sort(),
        ['acodec', 'ext', 'filesize', 'filesizeApprox', 'formatId', 'fps', 'height', 'vcodec'])
    }
    assert.ok(result.events.some((e) => e.type === 'log' && e.level === 'ok' && e.message.includes('探测完成')),
      'stderr 应有 探测完成 ok 日志')
  } finally {
    await mock.close()
    await proxy.close()
  }
})

test('probe：直链单文件（240p）→ no-quality，result=null', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-noq'))
  const clip = makeVideo(work, 'clip.mp4', { dur: 2.0 })
  const mock = await startMediaHttpMock({ '/clip.mp4': { file: clip, contentType: 'video/mp4' } })
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-probe', { url: `${mock.url}/clip.mp4` }, 'p5a-noq')
    const result = await runMediaService(request, { extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })
    assert.equal(envelope.status, 'failed')
    assert.equal(envelope.error.code, 'no-quality')
    assert.equal(envelope.error.retryable, false)
    assert.equal(envelope.result, null)
  } finally {
    await mock.close()
    await proxy.close()
  }
})

test('probe：404 → probe-failed（吃满引擎重试，retryable=true）', async () => {
  const mock = await startMediaHttpMock({})
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-probe', { url: `${mock.url}/missing.m3u8` }, 'p5a-probe-fail')
    const result = await runMediaService(request, { timeoutMs: 180000, extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })
    assert.equal(envelope.status, 'failed')
    assert.equal(envelope.error.code, 'probe-failed')
    assert.equal(envelope.error.retryable, true)
    assert.equal(envelope.result, null)
  } finally {
    await mock.close()
    await proxy.close()
  }
})

test('probe：挂起 mock + timeoutMs=1000 → timeout 信封（服务自查杀提取进程）', async () => {
  const mock = await startHangingHttpMock()
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-probe', { url: `${mock.url}/hang.m3u8`, timeoutMs: 1000 }, 'p5a-probe-tmo')
    const result = await runMediaService(request, { timeoutMs: 60000, extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })
    assert.equal(envelope.ok, false)
    assert.equal(envelope.status, 'timeout')
    assert.equal(envelope.error.code, 'timeout')
    assert.equal(envelope.error.retryable, true)
    assert.equal(envelope.result, null)
    assert.ok(result.events.some((e) => e.type === 'log' && (e.level === 'warn' || e.level === 'err')),
      '超时应至少留一条 warn/err 日志')
  } finally {
    await mock.close()
    await proxy.close()
  }
})

// ---------------------------------------------------------------------------
// download-run
// ---------------------------------------------------------------------------
test('download-run：直链 mock 成功——任务文件夹/video/nFiles/job.json=completed', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-dl'))
  const clip = makeVideo(work, 'clip.mp4', { dur: 2.0 })
  const parent = path.join(work, 'downloads')
  const mock = await startMediaHttpMock({ '/clip.mp4': { file: clip, contentType: 'video/mp4' } })
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-run', {
      jobId: 'p5a-dl-ok-1', url: `${mock.url}/clip.mp4`, formatId: null,
      height: null, dir: parent, withSubs: false, timeoutMs: 0
    }, 'p5a-dl')
    const result = await runMediaService(request, { extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })

    assert.equal(envelope.status, 'ok')
    const run = envelope.result
    assert.equal(run.jobId, 'p5a-dl-ok-1')
    assert.ok(run.title && run.title.length >= 1)
    // 直链 generic 提取器无 duration（契约允许 null）；有值时必须为正数
    assert.ok(run.durationSec === null || run.durationSec > 0, `durationSec=${run.durationSec}`)
    assert.notEqual(path.normalize(run.dir).toLowerCase(), path.normalize(parent).toLowerCase(),
      'result.dir 必须是任务文件夹而不是父目录')
    assert.ok(fs.existsSync(run.video), `成品视频不存在：${run.video}`)
    assert.ok(run.video.toLowerCase().startsWith(run.dir.toLowerCase()), 'video 必须在任务文件夹内')
    assert.ok(run.nFiles >= 1, `nFiles=${run.nFiles}`)
    const onDisk = fs.readdirSync(run.dir).filter((n) => fs.statSync(path.join(run.dir, n)).isFile())
    assert.equal(onDisk.length, run.nFiles, 'nFiles 必须等于任务文件夹内实际文件数')

    const jobFile = path.join(mediaJobDir(HARNESS_DATA_ROOT, 'p5a-dl-ok-1'), 'job.json')
    assert.equal(readJobState('p5a-dl-ok-1'), 'completed', 'job.json 终态必须为 completed')
    const jobRecord = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
    assert.equal(jobRecord.jobId, 'p5a-dl-ok-1')
    assert.equal(jobRecord.requestId, request.requestId)

    assert.ok(result.events.some((e) => e.type === 'log' && e.message.includes('下载完成')),
      'stderr 应有 下载完成 日志')
    assert.ok(result.events.some((e) => e.type === 'progress' && e.label.includes('下载')),
      'stderr 应有 下载 N% progress 事件')
  } finally {
    await mock.close()
    await proxy.close()
  }
})

test('download-run：formatId 不存在 → format-not-found + job.json=failed', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-dl-fmt'))
  const clip = makeVideo(work, 'clip.mp4', { dur: 2.0 })
  const mock = await startMediaHttpMock({ '/clip.mp4': { file: clip, contentType: 'video/mp4' } })
  // _JobRunner 构造即调 ytdlp_proxy_args()：同样走封闭代理 env，避免系统代理探测
  const proxy = await startLocalForwardProxyMock()
  try {
    const request = requestOf('download-run', {
      jobId: 'p5a-dl-fmt-1', url: `${mock.url}/clip.mp4`, formatId: '999',
      height: null, dir: work, withSubs: false, timeoutMs: 0
    }, 'p5a-dlf')
    const result = await runMediaService(request, { extraEnv: downloadTestEnv(proxy.url) })
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })
    assert.equal(envelope.status, 'failed')
    assert.equal(envelope.error.code, 'format-not-found')
    assert.equal(envelope.error.retryable, false)
    assert.equal(envelope.result, null)
    assert.equal(readJobState('p5a-dl-fmt-1'), 'failed', 'job.json 终态必须为 failed')
  } finally {
    await mock.close()
    await proxy.close()
  }
})

test('download-run：跨进程取消——写 cancel.request 后 canceled 信封 + 临时文件清理', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-dl-cxl'))
  const big = makeBigSource(work)
  const parent = path.join(work, 'downloads')
  const mock = await startMediaHttpMock({ '/clip.mp4': { file: big, contentType: 'video/mp4' } })
  // 32KB/0.4s（约 80KB/s）：3.3MB 约 40s 才能传完，取消窗口足够大
  const proxy = await startLocalForwardProxyMock({ throttle: 0.4 })
  const jobId = 'p5a-dl-cancel-1'
  const jobDir = mediaJobDir(HARNESS_DATA_ROOT, jobId)
  const jobJson = path.join(jobDir, 'job.json')
  try {
    const request = requestOf('download-run', {
      jobId, url: `${mock.url}/clip.mp4`, formatId: null,
      height: null, dir: parent, withSubs: false, timeoutMs: 0
    }, 'p5a-dlc')
    const { promise } = startMediaService(request, { extraEnv: downloadTestEnv(proxy.url) })

    // 1. 等 job.json（state=running）出现
    const jobDeadline = Date.now() + 30000
    while (Date.now() < jobDeadline && !fs.existsSync(jobJson)) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    assert.ok(fs.existsSync(jobJson), 'download-run 启动必须写 job.json')

    // 2. 等任务文件夹里出现 .part/.ytdl（下载进行中）
    const partDeadline = Date.now() + 40000
    let partSeen = false
    while (Date.now() < partDeadline) {
      if (listTempPartFiles(parent).length > 0) { partSeen = true; break }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    assert.ok(partSeen, '取消前必须看到 .part/.ytdl 下载中临时文件')

    // 3. 写跨进程取消请求（与 Python 服务同一路径与结构）
    fs.writeFileSync(path.join(jobDir, 'cancel.request'), JSON.stringify({
      requestedAt: new Date().toISOString(), requestId: 'p5a-dlc-cancel'
    }), 'utf8')

    const result = await promise
    const envelope = assertServiceProtocol(result, request, { strictSeq: false })
    assert.equal(envelope.status, 'canceled')
    assert.equal(envelope.error.code, 'canceled')
    assert.equal(envelope.error.retryable, false)
    assert.equal(envelope.result, null)
    assert.equal(readJobState(jobId), 'cancelled', 'job.json 终态必须为 cancelled')

    // 4. 清理语义（ADR §5.3 契约不变量，两种形态均合法）：
    //    A) 引擎 _cleanup_cancelled 清理成功 → 无 .part/.ytdl 残留、
    //       partialOutput 不为 true、任务文件夹清空或删除；
    //    B) Windows 句柄释放竞态（TerminateProcess 后内核/AV 释放 .part 写句柄
    //       晚于引擎的一次性 os.remove，引擎不改）→ 残留仅限临时后缀文件且
    //       partialOutput 必须为 true（UI 显示「已取消，存在残留」）。
    //    任何形态下都不得残留成品视频。
    const leftovers = listTempPartFiles(parent)
    const completed = []
    const walkAll = (dir: string) => {
      if (!fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkAll(full)
        else if (!/\.(part|ytdl)$/i.test(entry.name)) completed.push(full)
      }
    }
    walkAll(parent)
    assert.deepEqual(completed, [], `取消后不得残留成品：${JSON.stringify(completed)}`)
    if (leftovers.length === 0) {
      assert.notEqual(envelope.error.partialOutput, true,
        '无残留时不得标记 partialOutput')
      const leftoverDirs = fs.existsSync(parent)
        ? fs.readdirSync(parent).map((n) => path.join(parent, n)).filter((p) => fs.statSync(p).isDirectory())
        : []
      for (const dir of leftoverDirs) {
        assert.equal(fs.readdirSync(dir).length, 0, `任务文件夹应已清空或删除：${dir}`)
      }
    } else {
      assert.equal(envelope.error.partialOutput, true,
        `残留临时文件时必须标记 partialOutput=true（ADR §5.3）：${JSON.stringify(leftovers)}`)
      console.warn(`[p5a] 取消清理竞态（引擎行为，记录不判失败）：残留 ${leftovers.length} 个临时文件，partialOutput=true`)
    }
  } finally {
    await mock.close()
    await proxy.close()
  }
})

// ---------------------------------------------------------------------------
// download-cancel
// ---------------------------------------------------------------------------
test('download-cancel：无任务目录 → not-running 幂等（accepted=false，不报错）', async () => {
  const request = requestOf('download-cancel', { jobId: 'p5a-no-such-job', waitMs: 0 }, 'p5a-cxl')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'ok')
  assert.equal(envelope.result.accepted, false)
  assert.equal(envelope.result.state, 'not-running')
  assert.equal(envelope.result.jobId, 'p5a-no-such-job')
})

test('download-cancel：running → cancelling + cancel.request 内容正确', async () => {
  const jobId = 'p5a-cancel-running-1'
  writeJobJson(jobId, 'running')
  const request = requestOf('download-cancel', { jobId, waitMs: 0 }, 'p5a-cxlw')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.result.accepted, true)
  assert.equal(envelope.result.state, 'cancelling')
  const cancelRequest = JSON.parse(
    fs.readFileSync(path.join(mediaJobDir(HARNESS_DATA_ROOT, jobId), 'cancel.request'), 'utf8'))
  assert.equal(cancelRequest.requestId, request.requestId, 'cancel.request 必须记录取消方 requestId')
  assert.ok(cancelRequest.requestedAt, 'cancel.request 必须带 requestedAt')
})

test('download-cancel：终态幂等——completed/cancelled 重复取消 accepted=false 且不再写 cancel.request', async () => {
  for (const state of ['completed', 'cancelled'] as const) {
    const jobId = `p5a-cancel-idem-${state}-1`
    const dir = writeJobJson(jobId, state)
    const request = requestOf('download-cancel', { jobId, waitMs: 1000 }, 'p5a-cxli')
    const result = await runMediaService(request)
    const envelope = assertServiceProtocol(result, request)
    assert.equal(envelope.result.accepted, false, `${state} 重复取消 accepted 必须 false`)
    assert.equal(envelope.result.state, state)
    assert.equal(fs.existsSync(path.join(dir, 'cancel.request')), false,
      '已终态重复取消不得再写 cancel.request')
  }
})

test('download-cancel：waitMs 内任务落终态 → accepted=true state=cancelled（轮询收敛）', async () => {
  const jobId = 'p5a-cancel-wait-1'
  const dir = writeJobJson(jobId, 'running')
  const request = requestOf('download-cancel', { jobId, waitMs: 8000 }, 'p5a-cxlg')
  const { promise, child } = startMediaService(request)
  // 服务首读 job.json 并确认非终态之后才会写 cancel.request：它一出现即代表服务
  // 真正起跑、已见过 state=running（原来固定 800ms 后翻终态，Python 冷启动超 800ms
  // 时首读已见 cancelled，走幂等分支返回 accepted=false，负载敏感）。10s 上限防挂死。
  const cancelRequest = path.join(dir, 'cancel.request')
  const pollDeadline = Date.now() + 10_000
  while (!fs.existsSync(cancelRequest)) {
    if (Date.now() > pollDeadline) {
      promise.catch(() => { /* 超时强杀后的 rejection 不参与用例判定 */ })
      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore' })
        } else {
          child.kill('SIGKILL')
        }
      } catch { /* 尽力清理孤儿进程 */ }
      throw new Error('服务 10s 内未消费 running 任务（cancel.request 未出现），疑似冷启动卡死')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  // 此刻服务已在 waitMs 轮询窗口内，外部把 job.json 翻到 cancelled（模拟 download-run
  // 进程写终态），下一次 0.25s 轮询即收敛。
  const file = path.join(dir, 'job.json')
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  record.state = 'cancelled'
  fs.writeFileSync(file, JSON.stringify(record), 'utf8')
  const result = await promise
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.result.accepted, true)
  assert.equal(envelope.result.state, 'cancelled')
})

// ---------------------------------------------------------------------------
// merge-run
// ---------------------------------------------------------------------------
test('merge：auto 无字幕成功——copy 模式、产物与实测时长', async () => {
  const inputDir = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-m-auto'), 'in')
  makeVideo(inputDir, 'ep01.mp4', { dur: 3.0 })
  makeM4a(inputDir, 'ep01.m4a', 3.0)
  const request = requestOf('merge-run', {
    mode: 'auto', inputDir, pairs: [], selection: [],
    outDir: null, assMode: 'burn', force: false, timeoutMs: 0
  }, 'p5a-m')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'ok')
  const merge = envelope.result
  assert.equal(merge.mode, 'auto')
  assert.equal(path.normalize(merge.outDir), path.normalize(path.join(inputDir, '合成结果')))
  assert.equal(merge.okCount, 1)
  assert.equal(merge.failCount, 0)
  assert.deepEqual(merge.warnings, [])
  const item = merge.items[0]
  assert.equal(item.mode, 'copy')
  assert.equal(item.subtitle, null)
  assert.equal(item.subtitleType, null)
  assert.equal(item.error, null)
  assert.ok(fs.existsSync(item.output), `产物不存在：${item.output}`)
  assert.ok(item.output.endsWith('ep01_merged.mp4'), `输出名口径：${item.output}`)
  assert.ok(item.size > 0)
  assert.ok(item.durationSec > 2.5 && item.durationSec < 3.6, `实测时长：${item.durationSec}`)
})

test('merge：SRT 软字幕——durationSec 为 ffprobe 实测、截短 >3s 追加 D8 warning', async () => {
  const inputDir = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-m-srt'), 'in')
  makeVideo(inputDir, 'clip.mp4', { dur: 5.0 })
  makeM4a(inputDir, 'clip.m4a', 5.0)
  // 字幕流只有 1.5s → -shortest 把产物截到 ~1.5s（引擎行为，不修）
  writeSrt(path.join(inputDir, 'clip.srt'), [[0.0, 1.0, 'hello'], [1.0, 1.5, 'world']])
  const request = requestOf('merge-run', {
    mode: 'auto', inputDir, pairs: [], selection: [],
    outDir: null, assMode: 'burn', force: false, timeoutMs: 0
  }, 'p5a-ms')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'ok')
  const item = envelope.result.items[0]
  assert.equal(item.subtitleType, 'srt')
  assert.ok(item.subtitle, 'subtitle 路径应回传')
  assert.ok(item.durationSec < 3.5, `SRT 受 -shortest 影响应被截短：${item.durationSec}`)
  assert.ok(envelope.result.warnings.some((w: string) => w.includes('截短')),
    `产物比源短 >3s 必须记 D8 warning：${JSON.stringify(envelope.result.warnings)}`)
  // durationSec 必须是 ffprobe 实测产物时长（±0.35s）
  const probe = probeMedia(item.output)
  const actual = Number(probe.format?.duration)
  assert.ok(Math.abs(actual - item.durationSec) < 0.35,
    `durationSec(${item.durationSec}) 与 ffprobe(${actual}) 偏差过大`)
})

test('merge：manual VP8/webm 首败 → H.264 重编码重试一次成功', async () => {
  const inputDir = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-m-vp8'), 'in')
  const webm = makeWebmVp8(inputDir, 'vp8.webm', 3.0)
  makeM4a(inputDir, 'audio.m4a', 3.0)
  const request = requestOf('merge-run', {
    mode: 'manual', inputDir: null,
    pairs: [{ video: webm, audio: path.join(inputDir, 'audio.m4a'), subtitle: null, subtitleType: null, audioType: 'auto' }],
    selection: [], outDir: null, assMode: 'burn', force: false, timeoutMs: 0
  }, 'p5a-mv')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request, { strictSeq: false })
  assert.equal(envelope.status, 'ok')
  const item = envelope.result.items[0]
  assert.equal(item.mode, 'reencode', 'VP8 copy 必败 → 手动路径重编码重试后 mode=reencode')
  assert.equal(item.ok, true)
  assert.ok(fs.existsSync(item.output))
  assert.ok(item.durationSec > 2.5, `重编码产物时长：${item.durationSec}`)
})

test('merge：partial——一成一败保留已成功产物', async () => {
  const inputDir = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-m-part'), 'in')
  const good = makeVideo(inputDir, 'good.mp4', { dur: 3.0 })
  makeM4a(inputDir, 'good.m4a', 3.0)
  const outDir = path.resolve(inputDir, '..', 'merge_out')
  const request = requestOf('merge-run', {
    mode: 'manual', inputDir: null,
    pairs: [
      { video: path.join(inputDir, 'lost.mp4'), audio: path.join(inputDir, 'lost.m4a'), subtitle: null, subtitleType: null, audioType: 'auto' },
      { video: good, audio: path.join(inputDir, 'good.m4a'), subtitle: null, subtitleType: null, audioType: 'auto' }
    ],
    selection: [], outDir, assMode: 'burn', force: false, timeoutMs: 0
  }, 'p5a-mp')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'partial')
  assert.equal(envelope.ok, false)
  assert.equal(envelope.error.code, 'partial')
  assert.equal(envelope.error.partialOutput, true)
  const merge = envelope.result
  assert.equal(merge.okCount, 1)
  assert.equal(merge.failCount, 1)
  assert.equal(merge.items.length, 2)
  assert.deepEqual(merge.items.map((i: any) => i.ok), [false, true])
  assert.equal(merge.items[0].mode, 'none')
  assert.equal(merge.items[0].output, null)
  assert.ok(merge.items[0].error, '失败项必须带 error')
  assert.ok(fs.existsSync(merge.items[1].output), '成功项产物必须保留')
})

test('merge：全失败 → merge-failed、result=null', async () => {
  const inputDir = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-m-empty'), 'in_empty')
  fs.mkdirSync(inputDir, { recursive: true })
  const request = requestOf('merge-run', {
    mode: 'auto', inputDir, pairs: [], selection: [],
    outDir: null, assMode: 'burn', force: false, timeoutMs: 0
  }, 'p5a-me')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'failed')
  assert.equal(envelope.error.code, 'merge-failed')
  assert.equal(envelope.error.retryable, false)
  assert.equal(envelope.result, null)
})

// ---------------------------------------------------------------------------
// split-run
// ---------------------------------------------------------------------------
test('split：copy 两段 verified（-g 30 控制 GOP）+ 切片 progress 事件', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-s-copy'))
  const src = makeVideo(work, 'ep.mp4', { dur: 4.0, gop: 30 })
  const out = path.join(work, 'split_out')
  const request = requestOf('split-run', {
    file: src, points: '00:00:02', durations: null,
    mode: 'copy', verify: 'quick', out, timeoutMs: 0
  }, 'p5a-s')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'ok')
  const split = envelope.result
  assert.equal(path.normalize(split.source), path.normalize(src))
  assert.equal(path.normalize(split.outDir), path.normalize(out))
  assert.equal(split.plannedSegments, 2)
  assert.equal(split.segments, 2)
  assert.equal(split.outputs.length, split.segments, 'segments 必须等于 outputs.length')
  assert.deepEqual(split.failed, [])
  for (const output of split.outputs) {
    assert.equal(output.verified, true)
    assert.equal(output.mode, 'copy')
    assert.ok(output.size > 0)
    assert.ok(output.seconds > 1.0, `段时长：${output.seconds}`)
    assert.ok(fs.existsSync(output.path), `段文件不存在：${output.path}`)
  }
  assert.ok(result.events.some((e) => e.type === 'progress' && e.label.includes('切片')),
    'stderr 应有 切片 progress 事件')
})

test('split：durations 语法（2s,2s）→ 2 段', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-s-dur'))
  const src = makeVideo(work, 'dur.mp4', { dur: 4.0, gop: 30 })
  const request = requestOf('split-run', {
    file: src, points: null, durations: '2s,2s',
    mode: 'copy', verify: 'quick', out: null, timeoutMs: 0
  }, 'p5a-sd')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'ok')
  assert.equal(envelope.result.segments, 2)
  // out=null 默认落 <数据根>/data/agent_out/<stem>_split（ADR §5.5，无时间戳子目录）
  assert.equal(path.normalize(envelope.result.outDir),
    path.normalize(path.join(HARNESS_DATA_ROOT, 'data', 'agent_out', 'dur_split')))
})

test('split：单关键帧源 copy → partial + failed[index=2]', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-s-kf'))
  // -g 1000：4s 视频只有开头一个关键帧 → 第 2 段 copy 必败（引擎实测口径）
  const src = makeVideo(work, 'onekf.mp4', { dur: 4.0, gop: 1000 })
  const request = requestOf('split-run', {
    file: src, points: '00:00:02', durations: null,
    mode: 'copy', verify: 'quick', out: null, timeoutMs: 0
  }, 'p5a-sk')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request)
  assert.equal(envelope.status, 'partial')
  assert.equal(envelope.error.code, 'partial')
  assert.equal(envelope.error.partialOutput, true)
  const split = envelope.result
  assert.equal(split.plannedSegments, 2)
  assert.equal(split.segments, 1)
  assert.equal(split.outputs.length, 1)
  assert.equal(split.outputs[0].verified, true)
  assert.equal(split.failed.length, 1)
  assert.equal(split.failed[0].index, 2)
  assert.ok(split.failed[0].end > 0, `failed 段必须带 end：${JSON.stringify(split.failed[0])}`)
  assert.ok(split.failed[0].error, 'failed 段必须带 error')
})

test('split：points/durations 混用（都给/都不给）→ invalid-request', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-s-inv'))
  const src = makeVideo(work, 'both.mp4', { dur: 4.0, gop: 30 })
  const both = requestOf('split-run', {
    file: src, points: '00:00:02', durations: '2s,2s',
    mode: 'auto', verify: 'quick', out: null, timeoutMs: 0
  }, 'p5a-si1')
  const bothResult = await runMediaService(both)
  const bothEnvelope = assertServiceProtocol(bothResult, both)
  assert.equal(bothEnvelope.error.code, 'invalid-request')
  assert.ok(bothEnvelope.error.message.includes('二选一'), bothEnvelope.error.message)

  const neither = requestOf('split-run', {
    file: src, points: null, durations: null,
    mode: 'auto', verify: 'quick', out: null, timeoutMs: 0
  }, 'p5a-si2')
  const neitherResult = await runMediaService(neither)
  const neitherEnvelope = assertServiceProtocol(neitherResult, neither)
  assert.equal(neitherEnvelope.error.code, 'invalid-request')
})

// ---------------------------------------------------------------------------
// 协议
// ---------------------------------------------------------------------------
test('协议：stderr NDJSON seq 严格递增（含 log+progress），stdout 恰好一个信封', async () => {
  const work = path.join(HARNESS_DATA_ROOT, 'work', uniqueRequestId('p5a-proto'))
  const src = makeVideo(work, 'proto.mp4', { dur: 3.0, gop: 30 })
  const request = requestOf('split-run', {
    file: src, points: '00:00:01.5', durations: null,
    mode: 'copy', verify: 'quick', out: null, timeoutMs: 0
  }, 'p5a-proto')
  const result = await runMediaService(request)
  const envelope = assertServiceProtocol(result, request, { strictSeq: true })
  assert.ok(result.events.length >= 3, `事件数不足：${result.events.length}`)
  assert.ok(result.events.some((e) => e.type === 'progress'), '应有 progress 事件')
  assert.ok(result.events.some((e) => e.type === 'log'), '应有 log 事件')
  // assertServiceProtocol 已断言 seq 严格递增 1..N、scope=download、ts ISO-8601
  assert.equal(['ok', 'partial', 'failed'].includes(envelope.status), true)
})

test('协议：未知字段 / 错误 version / 非法 requestId / 未知 op → invalid-request', async () => {
  const base = { version: '1.0.0', requestId: 'p5a-proto-x', op: 'download-probe', params: { url: 'http://127.0.0.1/x' } }

  const topExtra = await runMediaService({ ...base, requestId: 'p5a-proto-extra', legacy: true } as any)
  assert.equal(topExtra.envelope.error.code, 'invalid-request')
  assert.equal(topExtra.envelope.requestId, 'p5a-proto-extra', '错误信封仍回显合法 requestId')

  const paramsExtra = await runMediaService(requestOf('download-probe', { url: 'http://127.0.0.1/x', withSubs: true }, 'p5a-proto-px'))
  assert.equal(paramsExtra.envelope.error.code, 'invalid-request')
  assert.ok(paramsExtra.envelope.error.message.includes('withSubs'), paramsExtra.envelope.error.message)

  const wrongVersion = await runMediaService({ ...base, requestId: 'p5a-proto-ver', version: '0.9.0' })
  assert.equal(wrongVersion.envelope.error.code, 'invalid-request')
  assert.ok(wrongVersion.envelope.error.message.includes('1.0.0'), wrongVersion.envelope.error.message)

  const badRequestId = await runMediaService({ ...base, requestId: '_bad id' })
  assert.equal(badRequestId.envelope.error.code, 'invalid-request')

  const unknownOp = await runMediaService({ ...base, requestId: 'p5a-proto-op', op: 'download-retry', params: {} })
  assert.equal(unknownOp.envelope.error.code, 'invalid-request')
  assert.ok(unknownOp.envelope.error.message.includes('五类操作'), unknownOp.envelope.error.message)

  for (const result of [topExtra, paramsExtra, wrongVersion, badRequestId, unknownOp]) {
    assert.equal(result.envelope.ok, false)
    assert.equal(result.envelope.status, 'failed')
    assert.equal(result.envelope.result, null)
    const report = runSchemaValidator({ schemaPath: SCHEMA_PATH, envelope: result.envelope, events: result.events, defName: 'ErrorEnvelope' })
    assert.equal(report.envelopeRoot.length, 0, JSON.stringify(report.envelopeRoot.slice(0, 3)))
    assert.equal(report.envelopeDef.length, 0, JSON.stringify(report.envelopeDef.slice(0, 3)))
  }
})

// ---------------------------------------------------------------------------
// schema
// ---------------------------------------------------------------------------
test('契约 schema：26 条 examples 全部通过 jsonschema 校验', () => {
  const report = runSchemaValidator({ schemaPath: SCHEMA_PATH, mode: 'examples' })
  assert.equal(report.total, 26, `契约 examples 总数应为 26，实际 ${report.total}`)
  assert.deepEqual(report.failures, [])
})
