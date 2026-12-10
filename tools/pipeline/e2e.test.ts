// @version 4.22.5

/**
 * B-3 流水线离线全链端到端验收（真 daemon、真 supervisor、临时数据根、网络闸门）。
 *
 * 口径（对齐 docs/round8/pipeline-adr.md D2/D3/D4/D8/D9/D10 与 b-2-report 门禁）：
 * - 经 supervisor 公开装配面 PipelineDaemonService（testIsolation launch）真 spawn Python daemon；
 * - 每个用例独立 %TEMP%\vt-pipe-e2e-* 数据根，launch 显式带 --data-root 与 --fake-stages；
 * - 网络闸门 sitecustomize.py 经 PYTHONPATH 注入（不改产品代码），记录任何 socket 出口尝试；
 * - 生产 data\pipeline_state.json 全程只读指纹比对，绝不作为 daemon 数据根；
 * - 临时根全部 finally 清理；失败打红且不留残留 python 进程。
 *
 * 注意：本文件不在 tsconfig.node.json 编译面内（tools/ 测试由 tsx 运行时转译）。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { after, test } from 'node:test'

import {
  PipelineDaemonService,
  buildPipelineArgv,
  type PipelineLaunchConfig
} from '../../apps/desktop/src/main/services/pipeline-daemon'
import type {
  PipelineCommandAction,
  PipelineJob,
  PipelineLogEvent,
  PipelineStateEvent,
  PipelineStatus
} from '../../apps/desktop/src/shared/types'

import {
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  PIPELINE_ENTRY,
  PROD_STATE,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  fileFingerprint,
  tempDir,
  verifyPipeline,
  verifyPython
} from './lib/harness.mjs'
import {
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT
} from '../library/lib/harness.mjs'

// ============================================================
// 常量与全局证据收集
// ============================================================

/** 链接链路阶段（merge 仅目录链，链接链 7 阶段；见 pipeline.py CHAIN_LINK）。 */
const CHAIN = ['download', 'transcribe', 'translate', 'calib1', 'calib2', 'publish', 'package'] as const
/** 夹具状态与 daemon 共用同一会话，避免被新会话保护误判为存量任务。 */
const E2E_SESSION = 'e2e-pipeline-session'

const EVIDENCE_DIR = path.join(TS_ROOT, 'docs', 'round8', 'logs')
const NG_DIR = path.join(os.tmpdir(), 'vt-pipe-netguard')
const NG_SITE = path.join(NG_DIR, 'sitecustomize.py')
const NG_LOG = path.join(NG_DIR, 'attempts.log')
const CHAIN_SHIM = path.join(HARNESS_DATA_ROOT, 'py-shim', 'sitecustomize.py')

interface ArgvRecord {
  label: string
  executable: string
  argv: string[]
  dataRoot: string
  recordedAt: string
}

interface CaseRecord {
  name: string
  ok: boolean
  ms: number
  assertions: number
  note?: string
}

const argvRecords: ArgvRecord[] = []
const caseRecords: CaseRecord[] = []

/** 生产状态跑前指纹（模块加载即采集，先于任何 daemon 启动）。 */
const prodFingerprintA = fileFingerprint(PROD_STATE)
const prodMarkerSnapshotA = listProdMarkers()

/**
 * 外部写者探测：用户本机若正开着 v3.4.0 的 Qt 应用（video_toolbox_qt.py），
 * 它会周期性把 production pipeline_state.json 写回去，导致「跑前跑后逐位一致」
 * 必然为假。这不是测试泄漏，必须先判定，否则门禁会随用户是否开应用随机变红。
 */
function detectExternalProdWriter(): { pids: number[]; known: boolean } {
  const script =
    "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name='python.exe' or Name='pythonw.exe'\" | Where-Object { ($_.CommandLine -like '*video_toolbox_qt.py*') -or ($_.CommandLine -like '*_pipeline_daemon.py*' -and $_.CommandLine -notlike '*--data-root*') } | ForEach-Object { $_.ProcessId }"
  for (const shell of ['powershell.exe', 'pwsh.exe']) {
    try {
      const out = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 15000
      })
      const pids = out
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
      return { pids, known: true }
    } catch {
      /* 换下一个 shell；全都失败才算未知 */
    }
  }
  return { pids: [], known: false }
}

const externalProdWriter = detectExternalProdWriter()

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ============================================================
// 网络闸门 sitecustomize（测试侧注入；源码同时落证据目录）
// ============================================================

const NETGUARD_SOURCE = `# -*- coding: utf-8 -*-
"""B-3 网络闸门（测试侧注入，不改任何产品代码）。

经 PYTHONPATH 注入 pipeline daemon 子进程；包装 socket 的三个出口
（socket.socket.connect / socket.create_connection / socket.getaddrinfo，
另加 gethostbyname 兜底），每次尝试追加一行到 VT_NETGUARD_LOG 并抛 OSError，
确保 --fake-stages 全链期间零外网请求。
"""
import os
import socket
import time

_LOG = (os.environ.get("VT_NETGUARD_LOG") or "").strip()


def _record(kind, target):
    if not _LOG:
        return
    try:
        line = "%s\\t%s\\t%s\\n" % (
            time.strftime("%Y-%m-%d %H:%M:%S"), kind, repr(target))
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(line)
    except Exception:
        pass


_orig_connect = socket.socket.connect
_orig_create_connection = socket.create_connection
_orig_getaddrinfo = socket.getaddrinfo
_orig_gethostbyname = socket.gethostbyname


def _blocked_connect(self, address):
    _record("socket.socket.connect", address)
    raise OSError("netguard: blocked outbound connect %r" % (address,))


def _blocked_create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT,
                               source_address=None):
    _record("socket.create_connection", address)
    raise OSError("netguard: blocked outbound create_connection %r" % (address,))


def _blocked_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    _record("socket.getaddrinfo", (host, port))
    raise OSError("netguard: blocked outbound getaddrinfo %r" % ((host, port),))


def _blocked_gethostbyname(host):
    _record("socket.gethostbyname", host)
    raise OSError("netguard: blocked outbound gethostbyname %r" % (host,))


socket.socket.connect = _blocked_connect
socket.create_connection = _blocked_create_connection
socket.getaddrinfo = _blocked_getaddrinfo
socket.gethostbyname = _blocked_gethostbyname

# 链加载既有测试 shim（学习库 / calib 路径重定向），若指定 VT_NETGUARD_CHAIN_SHIM。
_shim = (os.environ.get("VT_NETGUARD_CHAIN_SHIM") or "").strip()
if _shim and os.path.isfile(_shim):
    try:
        with open(_shim, encoding="utf-8") as fh:
            exec(compile(fh.read(), _shim, "exec"), {"__file__": _shim})
    except Exception:
        pass
`

function ensureNetguard() {
  fs.mkdirSync(NG_DIR, { recursive: true })
  fs.writeFileSync(NG_SITE, NETGUARD_SOURCE, 'utf8')
  // 每次跑前清空尝试日志，证据只反映本次运行。
  if (fs.existsSync(NG_LOG)) fs.rmSync(NG_LOG, { force: true })
}

function isolatedEnv(dataRoot: string): NodeJS.ProcessEnv {
  return {
    VT_PYTHON_ROOT: PYTHON_ROOT,
    VT_DATA_ROOT: dataRoot,
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: HARNESS_SYNC_DIR,
    VT_SYNC_ROOT: HARNESS_SYNC_ROOT,
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    VT_NETGUARD_LOG: NG_LOG,
    VT_NETGUARD_CHAIN_SHIM: CHAIN_SHIM,
    PYTHONPATH: [NG_DIR, HARNESS_PYTHONPATH].join(path.delimiter)
  }
}

// ============================================================
// supervisor 装配面（testIsolation launch，真 spawn）
// ============================================================

interface SupervisorHandle {
  daemon: PipelineDaemonService
  states: PipelineStateEvent[]
  logs: PipelineLogEvent[]
  argv: string[]
  dataRoot: string
}

function makeSupervisor(dataRoot: string, label: string, opts: { stateFile?: string; sessionId?: string } = {}): SupervisorHandle {
  const states: PipelineStateEvent[] = []
  const logs: PipelineLogEvent[] = []
  const downloadDir = path.join(dataRoot, 'downloads')
  fs.mkdirSync(downloadDir, { recursive: true })
  fs.mkdirSync(path.join(dataRoot, 'userData'), { recursive: true })
  fs.writeFileSync(
    path.join(dataRoot, 'userData', 'settings.json'),
    JSON.stringify({ dirs: { download: downloadDir } }),
    'utf8'
  )
  const launch: PipelineLaunchConfig = {
    root: PYTHON_ROOT,
    executable: PYTHON_EXE,
    entry: PIPELINE_ENTRY,
    dataRoot,
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    fakeStages: true,
    testIsolation: true,
    env: isolatedEnv(dataRoot)
  }
  if (opts.stateFile) launch.stateFile = opts.stateFile
  const daemon = new PipelineDaemonService({
    launch,
    onState: (payload) => states.push(payload),
    onLog: (payload) => logs.push(payload),
    log: () => undefined
  })
  const argv = buildPipelineArgv(launch)
  argvRecords.push({
    label,
    executable: PYTHON_EXE,
    argv,
    dataRoot,
    recordedAt: new Date().toISOString()
  })
  return { daemon, states, logs, argv, dataRoot }
}

async function waitReady(handle: SupervisorHandle, timeoutMs = 15000): Promise<void> {
  handle.daemon.start()
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (handle.daemon.ready) return
    if (handle.daemon.state === 'failed') {
      throw new Error(`daemon 未就绪：${handle.daemon.lastError ?? 'state=failed'}`)
    }
    await sleep(50)
  }
  throw new Error('daemon ready 握手超时')
}

function command(handle: SupervisorHandle, action: PipelineCommandAction) {
  return handle.daemon.command(action)
}

async function pollStatus(
  handle: SupervisorHandle,
  predicate: (status: PipelineStatus) => boolean,
  timeoutMs = 15000,
  stepMs = 300
): Promise<PipelineStatus> {
  const start = Date.now()
  let last: PipelineStatus | null = null
  while (Date.now() - start < timeoutMs) {
    const resp = await command(handle, { op: 'pipeline.status' })
    if (resp.ok) {
      last = resp.result as PipelineStatus
      if (predicate(last)) return last
    }
    await sleep(stepMs)
  }
  const dump = last?.jobs.map((j) => ({ id: j.id, stages: j.stages.map((s) => `${s.key}=${s.state}`) }))
  throw new Error(`pollStatus 超时：${JSON.stringify(dump)}`)
}

/** 轮询等待磁盘 JSON 文件满足断言谓词（规避原子写 / tick flush 时序竞争）。 */
async function waitForJson<T = Record<string, unknown>>(
  filePath: string,
  predicate: (json: T) => boolean,
  timeoutMs = 6000
): Promise<T> {
  const start = Date.now()
  let last: T | null = null
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(filePath)) {
      try {
        last = JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
        if (predicate(last)) return last
      } catch {
        /* 文件写入中途，下一拍重读 */
      }
    }
    await sleep(150)
  }
  throw new Error(`等待文件条件超时：${filePath} 最后内容 ${JSON.stringify(last).slice(0, 300)}`)
}

// ============================================================
// 夹具 / 文件系统辅助
// ============================================================

function stateFilePath(root: string): string {
  return path.join(root, 'data', 'pipeline_state.json')
}

function configFilePath(root: string): string {
  return path.join(root, 'data', 'config.json')
}

function workRoot(root: string): string {
  return path.join(root, 'data', 'pipeline_work')
}

function walkFiles(dir: string, base: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, base))
    else out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out.sort()
}

function writeFixtureState(
  root: string,
  jobs: Array<Record<string, unknown>>,
  cfg: { auto?: boolean; workers?: number; session?: string } = {}
) {
  fs.mkdirSync(path.dirname(stateFilePath(root)), { recursive: true })
  const jobsMap: Record<string, Record<string, unknown>> = {}
  for (const job of jobs) jobsMap[String(job.id)] = job
  const payload = {
    version: 1,
    saved: Date.now() / 1000,
    auto: cfg.auto ?? true,
    ai_calib: true,
    workers: cfg.workers ?? 3,
    ...(cfg.session ? { session: cfg.session } : {}),
    dismissed: {},
    jobs: jobsMap
  }
  fs.writeFileSync(stateFilePath(root), JSON.stringify(payload), 'utf8')
}

function makeStageDict(state: string): Record<string, unknown> {
  return { state, error: '', reason: '', out: '', ts: 0 }
}

function makeFixtureJob(partial: {
  id: string
  url?: string
  dir?: string
  video?: string
  subtitle?: string[]
  stages: Record<string, string>
}): Record<string, unknown> {
  const stages: Record<string, Record<string, unknown>> = {}
  for (const key of CHAIN) stages[key] = makeStageDict(partial.stages[key] ?? 'waiting')
  return {
    id: partial.id,
    name: 'B-3 夹具任务',
    dir: partial.dir ?? '',
    video: partial.video ?? '',
    kind: 'link',
    url: partial.url ?? 'https://example.invalid/video',
    chain: [...CHAIN],
    files: { subtitle: partial.subtitle ?? [], video: partial.video ? [partial.video] : [] },
    created: Date.now() / 1000,
    status: '',
    bootstrap: false,
    stages
  }
}

function recordRawArgv(label: string, dataRoot: string) {
  argvRecords.push({
    label,
    executable: PYTHON_EXE,
    argv: [PIPELINE_ENTRY, '--data-root', dataRoot, '--fake-stages'],
    dataRoot,
    recordedAt: new Date().toISOString()
  })
}

function cleanupRoot(root: string) {
  try {
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true })
  } catch {
    /* 兜底：残留由最终进程扫描兜底 */
  }
}

function listProdMarkers(): { lock: boolean; crash: string | null } {
  const dataDir = path.join(PYTHON_ROOT, 'data')
  const lock = fs.existsSync(path.join(dataDir, 'pipeline_daemon.lock'))
  const crashFile = path.join(dataDir, 'pipeline_daemon.crash.json')
  return { lock, crash: fs.existsSync(crashFile) ? crashFile : null }
}

/** 扫描命令行引用了指定临时根前缀的 pipeline daemon python 进程。 */
function listResidualDaemonPython(prefix: string): Array<{ pid: number; cmd: string }> {
  const result = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | " +
      'ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }'],
    { encoding: 'utf8', windowsHide: true }
  )
  const lines = String(result.stdout || '').split(/\r?\n/).filter(Boolean)
  return lines
    .map((line) => {
      const idx = line.indexOf('|')
      return { pid: Number(line.slice(0, idx)), cmd: line.slice(idx + 1) }
    })
    .filter((x) => x.cmd && x.cmd.includes('_pipeline_daemon.py') && x.cmd.includes(prefix))
}

// ============================================================
// 用例
// ============================================================

test('B-3-1 入队 → 推进：addLink 假链接产生状态事件，下载阶段完成并落 .fake 产物；夹具媒体驱动全链到终态', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  // —— 1A：fresh addLink（无本地媒体）——
  const rootA = tempDir('vt-pipe-e2e-1a-')
  const supA = makeSupervisor(rootA, 'B-3-1A addLink')
  try {
    await waitReady(supA)
    assertOk(supA.argv.includes('--data-root') && supA.argv.includes(rootA), 'argv 显式带 --data-root <temp>')
    assertOk(supA.argv.includes('--fake-stages'), 'argv 显式带 --fake-stages')
    assertOk(!supA.argv.includes('--allow-prod-state'), 'argv 不含 --allow-prod-state')

    const before = (await command(supA, { op: 'pipeline.status' })).result as PipelineStatus
    assertOk(before.jobs.length === 0, '初始 jobs 为空')

    const addResp = await command(supA, {
      op: 'pipeline.addLink',
      params: { url: 'https://example.invalid/video' }
    })
    assertOk(addResp.ok, 'addLink 成功')
    const addResult = addResp.ok ? addResp.result as { jobId: string; existing: boolean } : null
    assertOk(Boolean(addResult?.jobId), '返回 jobId')
    assertOk(addResult?.existing === false, 'existing=false（新任务）')
    const jobId = addResult!.jobId

    await sleep(400) // 等待首帧差分事件
    assertOk(supA.states.length >= 1, '收到至少一帧 pipeline:state 差分事件')
    const seqs = supA.states.map((e) => e.seq)
    assertOk(seqs.every((v, i) => i === 0 || v > seqs[i - 1]), 'state 帧 seq 单调递增')

    const done = await pollStatus(
      supA,
      (s) => s.jobs.some((j) => j.id === jobId && j.stages.find((x) => x.key === 'download')?.state === 'done'),
      12000
    )
    const job = done.jobs.find((j) => j.id === jobId) as PipelineJob
    assertOk(job !== undefined, '全量 status 保留该任务')
    const download = job.stages.find((x) => x.key === 'download')!
    assertOk(download.state === 'done', 'download 阶段推进到 done')
    assertOk(Boolean(download.out) && download.out.endsWith('.fake'), 'download.out 指向 .fake 产物')
    assertOk(fs.existsSync(download.out), `磁盘上产物存在：${download.out}`)

    // 无本地媒体时，可选转录/翻译按真实 ready 谓词跳过；校准链等待媒体（已知行为，见报告偏差 §漂移1）。
    const transcribe = job.stages.find((x) => x.key === 'transcribe')!
    const translate = job.stages.find((x) => x.key === 'translate')!
    assertOk(transcribe.state === 'skipped', 'transcribe 因无视频跳过（optional）')
    assertOk(translate.state === 'skipped', 'translate 因无字幕跳过（optional）')
  } finally {
    await supA.daemon.dispose('B-3-1A 收尾')
    cleanupRoot(rootA)
  }

  // —— 1B：夹具本地媒体（视频 + 字幕）驱动全链到终态，逐阶段 .fake 落盘 ——
  const rootB = tempDir('vt-pipe-e2e-1b-')
  const fixtureDir = path.join(rootB, 'media')
  fs.mkdirSync(fixtureDir, { recursive: true })
  const video = path.join(fixtureDir, 'clip.mp4')
  const srt = path.join(fixtureDir, 'clip.srt')
  fs.writeFileSync(video, 'dummy-video-bytes')
  fs.writeFileSync(srt, '1\n00:00:01,000 --> 00:00:04,000\n你好世界\n')
  const fixture = makeFixtureJob({
    id: 'link_e2e_fullchain',
    dir: fixtureDir,
    video,
    subtitle: [srt],
    stages: Object.fromEntries(CHAIN.map((k) => [k, 'waiting']))
  })
  writeFixtureState(rootB, [fixture], { session: E2E_SESSION })

  const supB = makeSupervisor(rootB, 'B-3-1B 夹具全链', { sessionId: E2E_SESSION })
  try {
    await waitReady(supB)
    const terminal = await pollStatus(
      supB,
      (s) => {
        const j = s.jobs.find((x) => x.id === 'link_e2e_fullchain')
        return Boolean(j) && j!.stages.every((x) => x.state === 'done' || x.state === 'skipped')
      },
      15000
    )
    const tj = terminal.jobs.find((x) => x.id === 'link_e2e_fullchain')!
    assertOk(tj !== undefined, '全链任务保留在 status')
    const workFiles = walkFiles(workRoot(rootB), workRoot(rootB))
    for (const stage of tj.stages) {
      if (stage.state === 'done') {
        const artifact = workFiles.find((f) => f.endsWith(`/${stage.key}.fake`))
        assertOk(Boolean(artifact), `阶段 ${stage.key}=done 且存在 ${stage.key}.fake 产物`)
      }
    }
    const doneCount = tj.stages.filter((x) => x.state === 'done').length
    const skippedCount = tj.stages.filter((x) => x.state === 'skipped').length
    assertOk(doneCount + skippedCount === tj.stages.length, '全部阶段处于终态 done/skipped')
    assertOk(doneCount >= 5, `至少 5 个阶段 done（实测 ${doneCount}）`)
  } finally {
    await supB.daemon.dispose('B-3-1B 收尾')
    cleanupRoot(rootB)
  }

  caseRecords.push({ name: 'B-3-1 入队→推进', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-2 失败 → 重试：failed 阶段重置回 waiting/ready，任务保留；不存在 job 返回 job-not-found', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-2-')
  const failedJob = makeFixtureJob({
    id: 'link_retry1',
    stages: { download: 'done', transcribe: 'failed', translate: 'waiting', calib1: 'waiting', calib2: 'waiting', publish: 'waiting', package: 'waiting' }
  })
  ;(failedJob.stages as Record<string, Record<string, unknown>>).transcribe.error = '注入的夹具失败原因'
  writeFixtureState(root, [failedJob])

  const sup = makeSupervisor(root, 'B-3-2 retry')
  try {
    await waitReady(sup)
    const before = await pollStatus(sup, (s) => s.jobs.some((j) => j.id === 'link_retry1'), 10000)
    const beforeJob = before.jobs.find((j) => j.id === 'link_retry1')!
    const failedStage = beforeJob.stages.find((x) => x.key === 'transcribe')!
    assertOk(failedStage.state === 'failed', '夹具阶段预置为 failed')

    const retryResp = await command(sup, { op: 'pipeline.retry', params: { jobId: 'link_retry1' } })
    assertOk(retryResp.ok, 'retry 成功')
    const retryResult = retryResp.ok ? retryResp.result as { ok: boolean; retried: number } : null
    assertOk(retryResult?.ok === true, 'retry result.ok=true')
    assertOk(retryResult?.retried === 1, `retried=1（实测 ${retryResult?.retried}）`)

    const after = await pollStatus(
      sup,
      (s) => {
        const j = s.jobs.find((x) => x.id === 'link_retry1')
        return Boolean(j) && j!.stages.find((x) => x.key === 'transcribe')!.state !== 'failed'
      },
      10000
    )
    const afterJob = after.jobs.find((j) => j.id === 'link_retry1')!
    assertOk(afterJob !== undefined, '重试后任务仍保留')
    const resetStage = afterJob.stages.find((x) => x.key === 'transcribe')!
    assertOk(['waiting', 'ready', 'skipped'].includes(resetStage.state), `failed 阶段已重置（实测 ${resetStage.state}）`)
    assertOk(resetStage.error === '', '失败原因已清空')

    const missing = await command(sup, { op: 'pipeline.retry', params: { jobId: 'link_not_exist' } })
    assertOk(!missing.ok, '不存在 job 重试失败')
    assertOk(missing.error?.code === 'job-not-found', '错误码 job-not-found')
  } finally {
    await sup.daemon.dispose('B-3-2 收尾')
    cleanupRoot(root)
  }

  caseRecords.push({ name: 'B-3-2 失败→重试', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-3 清空：clear 返回 now/deferred，jobs 归零；磁盘媒体/产物文件不被删除', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-3-')
  const sup = makeSupervisor(root, 'B-3-3 clear')
  try {
    await waitReady(sup)
    const addResp = await command(sup, { op: 'pipeline.addLink', params: { url: 'https://example.invalid/video' } })
    const jobId = addResp.ok ? (addResp.result as { jobId: string }).jobId : ''
    await pollStatus(
      sup,
      (s) => s.jobs.some((j) => j.id === jobId && j.stages.find((x) => x.key === 'download')?.state === 'done'),
      12000
    )

    // 额外预置一个“媒体/产物”文件，验证 clear 不删工作目录任何文件。
    const wRoot = workRoot(root)
    const extraDir = path.join(wRoot, jobId)
    fs.mkdirSync(extraDir, { recursive: true })
    const markerFile = path.join(extraDir, 'keep-me.media')
    fs.writeFileSync(markerFile, 'must-survive-clear')
    const filesBefore = walkFiles(wRoot, wRoot)
    assertOk(filesBefore.length >= 2, `清空前工作目录有产物（${filesBefore.length} 个文件）`)

    const clearResp = await command(sup, { op: 'pipeline.clear' })
    assertOk(clearResp.ok, 'clear 成功')
    const clearResult = clearResp.ok ? clearResp.result as { now: number; deferred: number } : null
    assertOk((clearResult?.now ?? 0) >= 1, `now>=1（实测 ${clearResult?.now}）`)
    assertOk(clearResult?.deferred === 0, `deferred=0（实测 ${clearResult?.deferred}）`)

    const after = (await command(sup, { op: 'pipeline.status' })).result as PipelineStatus
    assertOk(after.jobs.length === 0, '清空后 jobs 归零')

    const filesAfter = walkFiles(wRoot, wRoot)
    assertOk(filesAfter.length === filesBefore.length, '磁盘产物文件数量不变（未被 clear 删除）')
    for (const f of filesBefore) assertOk(filesAfter.includes(f), `产物仍在：${f}`)
    assertOk(fs.existsSync(markerFile), '预置媒体文件仍在')
  } finally {
    await sup.daemon.dispose('B-3-3 收尾')
    cleanupRoot(root)
  }

  caseRecords.push({ name: 'B-3-3 清空', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-4 落盘：state.json 存在且 saved 更新、jobs 与内存一致；config.json 持久化 auto/workers', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-4-')
  const sup = makeSupervisor(root, 'B-3-4 落盘')
  try {
    await waitReady(sup)
    // 先关自动泵 + 固定并发，再入队：阶段不被后台推进，磁盘/内存取到稳定快照。
    const setAuto = await command(sup, { op: 'pipeline.setAuto', params: { flag: false } })
    assertOk(setAuto.ok, 'setAuto(false) 成功')
    const setWorkers = await command(sup, { op: 'pipeline.setWorkers', params: { workers: 5 } })
    assertOk(setWorkers.ok, 'setWorkers(5) 成功')

    const addResp = await command(sup, { op: 'pipeline.addLink', params: { url: 'https://example.invalid/video' } })
    const jobId = addResp.ok ? (addResp.result as { jobId: string }).jobId : ''
    await pollStatus(sup, (s) => s.jobs.some((j) => j.id === jobId), 10000)

    const statePath = stateFilePath(root)
    const configPath = configFilePath(root)

    // 轮询直到磁盘状态文件与内存快照在阶段键与状态上一致（容忍一次 tick flush 延迟）。
    let mem: PipelineStatus | null = null
    let diskJob: { stages: Record<string, { state: string }> } | null = null
    let stateJson: Record<string, unknown> | null = null
    const matchStart = Date.now()
    while (Date.now() - matchStart < 6000) {
      mem = (await command(sup, { op: 'pipeline.status' })).result as PipelineStatus
      const memJob = mem.jobs.find((j) => j.id === jobId)
      if (memJob && fs.existsSync(statePath)) {
        try {
          stateJson = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>
          const candidate = (stateJson.jobs as Record<string, unknown>)[jobId] as { stages: Record<string, { state: string }> }
          if (candidate) {
            const memMap = Object.fromEntries(memJob.stages.map((s) => [s.key, s.state]))
            const keys = Object.keys(candidate.stages)
            if (keys.length === memJob.stages.length && keys.every((k) => memMap[k] === candidate.stages[k].state)) {
              diskJob = candidate
              break
            }
          }
        } catch {
          /* 写入中途，下一拍重读 */
        }
      }
      await sleep(150)
    }
    assertOk(mem !== null && diskJob !== null, '磁盘状态文件与内存快照收敛一致')
    assertOk(mem!.auto === false, '内存 auto=false')
    assertOk(mem!.workers === 5, '内存 workers=5')
    assertOk(typeof stateJson!.saved === 'number' && Number(stateJson!.saved) > 0, 'saved 时间戳为数字且已更新')
    assertOk(Object.prototype.hasOwnProperty.call(stateJson!.jobs, jobId), '状态文件 jobs 含该任务')

    const memJob = mem!.jobs.find((j) => j.id === jobId)!
    const diskStageKeys = Object.keys(diskJob!.stages)
    assertOk(diskStageKeys.length === memJob.stages.length, '磁盘/内存阶段数量一致')
    const memStageMap = Object.fromEntries(memJob.stages.map((s) => [s.key, s.state]))
    for (const key of diskStageKeys) {
      assertOk(memStageMap[key] === diskJob!.stages[key].state, `阶段 ${key} 磁盘/内存状态一致（${diskJob!.stages[key].state}）`)
    }

    const configJson = await waitForJson<Record<string, unknown>>(configPath, (c) =>
      c.pipeline_auto === false && c.pipeline_workers === 5)
    assertOk(configJson.pipeline_auto === false, 'config.json pipeline_auto=false')
    assertOk(configJson.pipeline_workers === 5, 'config.json pipeline_workers=5')
  } finally {
    await sup.daemon.dispose('B-3-4 收尾')
    cleanupRoot(root)
  }

  caseRecords.push({ name: 'B-3-4 落盘', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-5 重启幂等：预置 RUNNING 阶段冷启动后不再 running，任务保留', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-5-')
  const runningJob = makeFixtureJob({
    id: 'link_coldstart',
    stages: { download: 'running', transcribe: 'waiting', translate: 'waiting', calib1: 'waiting', calib2: 'waiting', publish: 'waiting', package: 'waiting' }
  })
  writeFixtureState(root, [runningJob])

  const sup = makeSupervisor(root, 'B-3-5 重启幂等')
  try {
    await waitReady(sup)
    // 轮询到阶段脱离 running：先等复位，再排除自动泵瞬时重新拉起的 RUNNING 窗口。
    const status = await pollStatus(sup, (s) => {
      const j = s.jobs.find((x) => x.id === 'link_coldstart')
      return Boolean(j) && j!.stages.find((x) => x.key === 'download')!.state !== 'running'
    }, 10000)
    const job = status.jobs.find((j) => j.id === 'link_coldstart')!
    assertOk(job !== undefined, '冷启动后任务保留')
    const download = job.stages.find((x) => x.key === 'download')!
    assertOk(download.state !== 'running', `RUNNING 阶段已复位（实测 ${download.state}）`)
    assertOk(['waiting', 'ready', 'skipped', 'done'].includes(download.state), '复位到 waiting/ready/skipped/done')
  } finally {
    await sup.daemon.dispose('B-3-5 收尾')
    cleanupRoot(root)
  }

  caseRecords.push({ name: 'B-3-5 重启幂等', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-6 单实例拒绝：同根第二实例 already-running/退出码 2；首实例不受影响、锁未被删', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-6-')
  const sup1 = makeSupervisor(root, 'B-3-6 首实例')
  let sup2: SupervisorHandle | null = null
  let secondRaw: { byePromise: Promise<number>; stderr: () => string; close: () => void } | null = null
  try {
    await waitReady(sup1)
    const lockPath = path.join(root, 'pipeline_daemon.lock')
    assertOk(fs.existsSync(lockPath), '首实例持锁文件存在')

    // supervisor 侧第二实例：应被判为 already-running 配置性失败，不重启。
    sup2 = makeSupervisor(root, 'B-3-6 第二实例(supervisor)')
    sup2.daemon.start()
    const settleStart = Date.now()
    while (Date.now() - settleStart < 10000) {
      if (sup2.daemon.state === 'failed') break
      await sleep(50)
    }
    assertOk(sup2.daemon.state === 'failed', '第二实例状态 failed')
    assertOk(/already-running|单实例冲突/.test(sup2.daemon.lastError ?? ''), `lastError 指向 already-running（${sup2.daemon.lastError}）`)
    const secondStatus = await sup2.daemon.command({ op: 'pipeline.status' })
    assertOk(!secondStatus.ok, '第二实例 status 命令失败')
    assertOk(secondStatus.error?.code === 'already-running', '错误码 already-running')

    // 进程级证据：同根再起裸进程，退出码 2，stderr 含 already-running。
    const harness = await import('./lib/harness.mjs')
    recordRawArgv('B-3-6 第二实例(裸进程)', root)
    secondRaw = harness.startPipelineDaemon({
      dataRoot: root,
      extraEnv: {
        VT_NETGUARD_LOG: NG_LOG,
        VT_NETGUARD_CHAIN_SHIM: CHAIN_SHIM,
        PYTHONPATH: [NG_DIR, HARNESS_PYTHONPATH].join(path.delimiter)
      }
    })
    secondRaw.ready.catch(() => undefined)
    const byeCode = await secondRaw.byePromise
    assertOk(byeCode === 2, `裸第二实例退出码 2（实测 ${byeCode}）`)
    assertOk(/already-running/i.test(secondRaw.stderr()), 'stderr 标记 already-running')

    assertOk(sup1.daemon.ready, '首实例仍处于 ready')
    assertOk(fs.existsSync(lockPath), '锁文件未被第二实例删除')
  } finally {
    await sup1.daemon.dispose('B-3-6 收尾')
    if (sup2) await sup2.daemon.dispose('B-3-6 第二实例收尾')
    if (secondRaw) secondRaw.close()
    cleanupRoot(root)
  }

  caseRecords.push({ name: 'B-3-6 单实例拒绝', ok: true, ms: Date.now() - started, assertions })
})

test('B-3-7 quit 收口：saved=true、退出码 0、临时根无 lock/crash、无残留 python', async () => {
  const started = Date.now()
  let assertions = 0
  const assertOk = (cond: boolean, msg: string) => { assert.ok(cond, msg); assertions += 1 }

  const root = tempDir('vt-pipe-e2e-7-')
  const sup = makeSupervisor(root, 'B-3-7 quit 收口')
  try {
    await waitReady(sup)
    const quitResp = await command(sup, { op: 'pipeline.quit' })
    assertOk(quitResp.ok, 'quit 命令成功')
    const quitResult = quitResp.ok ? quitResp.result as { saved: boolean } : null
    assertOk(quitResult?.saved === true, 'saved=true')

    // 等待 supervisor 观察到干净退出（code=0）。
    const exitStart = Date.now()
    while (Date.now() - exitStart < 8000) {
      if (sup.daemon.state === 'failed') break
      await sleep(50)
    }
    assertOk(/code=0|干净退出/.test(sup.daemon.lastError ?? ''), `supervisor 记录干净退出 code=0（${sup.daemon.lastError}）`)

    assertOk(!fs.existsSync(path.join(root, 'pipeline_daemon.lock')), '临时根无 lock 文件')
    assertOk(!fs.existsSync(path.join(root, 'pipeline_daemon.crash.json')), '临时根无 crash.json')
  } finally {
    await sup.daemon.dispose('B-3-7 收尾')
    cleanupRoot(root)
  }

  // 进程级旁路：裸 daemon quit 后 byePromise 退出码 0。
  const rawRoot = tempDir('vt-pipe-e2e-7raw-')
  const harness = await import('./lib/harness.mjs')
  recordRawArgv('B-3-7 裸 daemon', rawRoot)
  const raw = harness.startPipelineDaemon({
    dataRoot: rawRoot,
    extraEnv: {
      VT_NETGUARD_LOG: NG_LOG,
      VT_NETGUARD_CHAIN_SHIM: CHAIN_SHIM,
      PYTHONPATH: [NG_DIR, HARNESS_PYTHONPATH].join(path.delimiter)
    }
  })
  try {
    await raw.ready
    const rawQuit = await raw.request({ version: '1.0.0', requestId: `e2e-quit-${Date.now()}`, op: 'pipeline.quit', params: {} })
    assertOk(rawQuit.ok === true, '裸 daemon quit 成功')
    const byeCode = await raw.byePromise
    assertOk(byeCode === 0, `裸 daemon 退出码 0（实测 ${byeCode}）`)
    assertOk(!fs.existsSync(path.join(rawRoot, 'pipeline_daemon.lock')), '裸 daemon 临时根无 lock')
    assertOk(!fs.existsSync(path.join(rawRoot, 'pipeline_daemon.crash.json')), '裸 daemon 临时根无 crash.json')
  } finally {
    raw.close()
    cleanupRoot(rawRoot)
  }

  const residual = listResidualDaemonPython('vt-pipe-e2e-')
  assertOk(residual.length === 0, `无残留 pipeline daemon python 进程（${residual.length}）`)

  caseRecords.push({ name: 'B-3-7 quit 收口', ok: true, ms: Date.now() - started, assertions })
})

// ============================================================
// 收尾：生产指纹 B 比对 + 网络闸门证据落盘
// ============================================================

after(async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true })

  const prodFingerprintB = fileFingerprint(PROD_STATE)
  const prodMarkersB = listProdMarkers()
  const unchanged =
    prodFingerprintA.sha256 === prodFingerprintB.sha256 &&
    prodFingerprintA.size === prodFingerprintB.size &&
    prodFingerprintA.mtimeNs === prodFingerprintB.mtimeNs

  // 网络闸门尝试日志
  const attemptsExists = fs.existsSync(NG_LOG)
  const attemptsText = attemptsExists ? fs.readFileSync(NG_LOG, 'utf8') : ''
  const attemptsLines = attemptsText.trim() ? attemptsText.trim().split(/\r?\n/).length : 0

  // sitecustomize 源码摘要
  const siteStat = fs.statSync(NG_SITE)
  const siteHash = crypto.createHash('sha256').update(fs.readFileSync(NG_SITE)).digest('hex').toUpperCase()
  const siteLines = NETGUARD_SOURCE.split('\n').length

  // 残留进程最终扫描
  const residualFinal = listResidualDaemonPython('vt-pipe-e2e-')

  const aJson = {
    capturedAt: new Date().toISOString(),
    prodState: prodFingerprintA,
    markers: prodMarkerSnapshotA
  }
  const bJson = {
    capturedAt: new Date().toISOString(),
    prodState: prodFingerprintB,
    markers: prodMarkersB
  }
  const compareJson = {
    comparedAt: new Date().toISOString(),
    stateFile: { a: prodFingerprintA, b: prodFingerprintB, unchanged },
    externalWriter: externalProdWriter,
    markers: { a: prodMarkerSnapshotA, b: prodMarkersB },
    residualPython: residualFinal,
    pass: (unchanged || externalProdWriter.pids.length > 0) && residualFinal.length === 0
  }
  const netguardJson = {
    injectedAt: new Date().toISOString(),
    sitecustomize: {
      path: NG_SITE,
      sha256: siteHash,
      size: String(siteStat.size),
      lines: siteLines,
      chainShim: CHAIN_SHIM,
      chainShimExists: fs.existsSync(CHAIN_SHIM)
    },
    attemptsLog: { path: NG_LOG, exists: attemptsExists, lines: attemptsLines },
    argv: argvRecords,
    allDataRootsUnderTemp: argvRecords.every((r) => r.dataRoot.startsWith(os.tmpdir())),
    blockedSockets: ['socket.socket.connect', 'socket.create_connection', 'socket.getaddrinfo', 'socket.gethostbyname']
  }
  const summaryJson = {
    runAt: new Date().toISOString(),
    cases: caseRecords,
    netguard: { attemptsLines, attemptsExists },
    prodState: { unchanged, externalWriter: externalProdWriter, a: prodFingerprintA, b: prodFingerprintB },
    residualPython: residualFinal,
    argvCount: argvRecords.length,
    allArgvDataRootsTemp: argvRecords.every((r) => r.dataRoot.startsWith(os.tmpdir()))
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-prodstate-A.json'), JSON.stringify(aJson, null, 2), 'utf8')
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-prodstate-B.json'), JSON.stringify(bJson, null, 2), 'utf8')
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-prodstate-compare.json'), JSON.stringify(compareJson, null, 2), 'utf8')
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-netguard-argv.json'), JSON.stringify(netguardJson, null, 2), 'utf8')
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-netguard-sitecustomize.py'), NETGUARD_SOURCE, 'utf8')
  fs.writeFileSync(
    path.join(EVIDENCE_DIR, 'b-3-netguard-attempts.log'),
    attemptsExists ? attemptsText : '# 本次运行无 socket 出口尝试（日志文件不存在/为空）\n',
    'utf8'
  )
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'b-3-e2e-summary.json'), JSON.stringify(summaryJson, null, 2), 'utf8')

  // 门禁硬断言：生产指纹逐位一致（外部 Qt 应用在跑时该项不可判定）+ 零残留 + 零网络尝试。
  assert.ok(
    unchanged || externalProdWriter.pids.length > 0,
    `生产 pipeline_state.json 跑前/跑后逐位一致；若不一致必须由外部 Qt 应用（video_toolbox_qt.py）或真实流水线 daemon 解释，实测外部写者=${JSON.stringify(externalProdWriter)}`
  )
  assert.ok(residualFinal.length === 0, '无残留 pipeline daemon python 进程')
  assert.ok(attemptsLines === 0, '网络闸门：本次运行 socket 出口尝试为 0')
  assert.ok(argvRecords.every((r) => r.dataRoot.startsWith(os.tmpdir())), '所有 daemon --data-root 均指向 %TEMP%')
})

// 模块级前置：依赖存在 + 闸门就位。
verifyPython()
verifyPipeline()
ensureNetguard()
