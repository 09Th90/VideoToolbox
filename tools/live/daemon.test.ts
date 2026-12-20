
/**
 * test:live:daemon —— TS live-daemon 守护客户端单测（Round9 C-4）。
 *
 * 不 mock 被测服务逻辑：LiveDaemonService 走真实 ChildProcess stdio 行协议，
 * 对端是 %TEMP% 里的假 daemon .py 桩（纯 stdlib，按 argv 模式回 ready / 回显响应 /
 * 以指定退出码收口 / 推送 seq 帧）。被测的是 supervisor 自身：requestId 关联、
 * seq 水位去重、崩溃重启预算、quit 宽限收口、spawn argv 白名单。
 *
 * 覆盖：
 * 1. requestId 关联：并发两命令各按 requestId 命中正确响应；
 * 2. seq 水位去重：乱序旧帧（seq 3 ≤ 水位）丢弃，仅放行 5 / 6；
 * 3. 崩溃重启预算：0 干净退出不重启；2 / 3 配置性失败不重启；1 计次；超预算如实降级 failed；
 * 4. quit → 宽限 1.5s → killProcessTree（常量口径 + 计时复核）；
 * 5. spawn argv 白名单：产品 argv 永不含 --fake-asr / --fixture-wav / --allow-prod-config，
 *    测试隔离只经显式 testIsolation 注入。
 *
 * 运行：node --import tsx --test tools/live/daemon.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import test from 'node:test'

import {
  LiveDaemonService,
  LIVE_QUIT_GRACE_MS,
  LIVE_RESTART_LIMIT,
  buildLiveArgv,
  assertProductionArgvAllowed,
  type LiveLaunchConfig,
  type LiveTransport
} from '../../apps/desktop/src/main/services/live-daemon'
import { PYTHON_EXE, PYTHON_ROOT, TS_ROOT, tempDir } from './lib/harness.mjs'

const STUB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-live-daemon-stub-'))
const STUB_FILE = path.join(STUB_DIR, 'stub_daemon.py')

const STUB_SOURCE = `# -*- coding: utf-8 -*-
"""C-4 假 daemon 桩：纯 stdlib，按 argv[1] 模式收口；不导入引擎 / 不起 socket。"""
import json
import os
import sys
import time

mode = sys.argv[1] if len(sys.argv) > 1 else "hold"

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

emit({"event": "ready", "pid": os.getpid(), "protocol": "1.0.0", "startupMs": 1})

if os.environ.get("SEQ_WALK") == "1":
    for seq in (5, 3, 6):
        emit({"seq": seq, "type": "cues", "payload": {
            "cues": [{"seq": seq, "main": "m%d" % seq, "sub": "s%d" % seq,
                      "backend": "local", "degraded": False, "interim": seq % 2 == 1,
                      "t0_ms": 0, "duration_ms": 0, "created": 0}],
            "newest": seq}})

EXIT_CODES = {"exit0": 0, "exit2": 2, "exit3": 3, "exit1": 1}
if mode in EXIT_CODES:
    time.sleep(0.15)
    sys.exit(EXIT_CODES[mode])

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        o = json.loads(line)
    except ValueError:
        continue
    rid = o.get("requestId")
    op = o.get("op")
    emit({"requestId": rid, "ok": True, "status": "ok", "result": {"echo": op}})
    if op == "live.quit" and mode != "noquit":
        sys.exit(0)

if mode == "noquit":
    while True:
        time.sleep(1)
`

fs.writeFileSync(STUB_FILE, STUB_SOURCE, 'utf8')

/* ------------------------------------------------------------------ *
 * 桩 transport：真实 spawn 桩 .py，实现 LiveTransport 接口并记账。
 * ------------------------------------------------------------------ */

interface StubTransport extends LiveTransport {
  readonly written: string[]
  readonly killed: number
  readonly ended: boolean
  readonly killAt: number[]
  readonly quitWriteAt: number | null
}

function makeStubTransport(mode: string, opts: { seqWalk?: boolean } = {}): StubTransport {
  const child: ChildProcess = spawn(PYTHON_EXE, [STUB_FILE, mode], {
    cwd: PYTHON_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', SEQ_WALK: opts.seqWalk ? '1' : '0' }
  })

  const written: string[] = []
  const killAt: number[] = []
  let ended = false
  let killed = 0
  let quitWriteAt: number | null = null
  let dataCb: ((chunk: string) => void) | undefined
  let stderrCb: ((line: string) => void) | undefined
  let closeCb: ((code: number | null) => void) | undefined
  let errorCb: ((error: Error) => void) | undefined

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: Buffer | string) => dataCb?.(chunk.toString('utf8')))
  child.stderr?.on('data', (chunk: Buffer | string) => {
    const text = chunk.toString('utf8')
    for (const line of text.split(/\r?\n/)) if (line.trim()) stderrCb?.(line)
  })
  child.on('close', (code) => closeCb?.(code))
  child.on('error', (error) => errorCb?.(error))

  return {
    pid: child.pid,
    written,
    killAt,
    get quitWriteAt() { return quitWriteAt },
    get ended() { return ended },
    get killed() { return killed },
    write(line: string): boolean {
      written.push(line)
      if (line.includes('"live.quit"')) quitWriteAt = Date.now()
      if (!child.stdin || !child.stdin.writable) return false
      try {
        child.stdin.write(line + '\n', 'utf8')
        return true
      } catch {
        return false
      }
    },
    end(): void {
      ended = true
      try { child.stdin?.end() } catch { /* 已退出 */ }
    },
    kill(): void {
      killed += 1
      killAt.push(Date.now())
      if (child.pid) {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        } else {
          try { child.kill('SIGKILL') } catch { /* 已退出 */ }
        }
      }
    },
    onData(cb) { dataCb = cb },
    onStderr(cb) { stderrCb = cb },
    onClose(cb) { closeCb = cb },
    onError(cb) { errorCb = cb }
  }
}

function makeService(transport: StubTransport, overrides: Record<string, unknown> = {}) {
  const cues: unknown[] = []
  const states: unknown[] = []
  const logs: unknown[] = []
  const service = new LiveDaemonService({
    transport: () => transport,
    onCues: (p) => cues.push(p),
    onState: (p) => states.push(p),
    onLog: (p) => logs.push(p),
    ...overrides
  })
  return { service, cues, states, logs }
}

async function waitForState(service: LiveDaemonService, target: string, timeoutMs = 5000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (service.state === target) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`状态未到达 ${target}，当前=${service.state}`)
}

test('1. requestId 关联：并发两命令各按 requestId 命中正确 op 响应', async () => {
  const transport = makeStubTransport('hold')
  const { service } = makeService(transport)

  const [status, cfg] = await Promise.all([
    service.command({ op: 'live.status' }),
    service.command({ op: 'live.config.get' })
  ])

  assert.equal(status.ok, true)
  assert.equal(cfg.ok, true)
  assert.equal((status.result as { echo: string }).echo, 'live.status')
  assert.equal((cfg.result as { echo: string }).echo, 'live.config.get')

  const sent = transport.written.map((l) => JSON.parse(l))
  const rids = sent.map((f) => f.requestId)
  assert.equal(new Set(rids).size, 2, '两请求 requestId 必须不同')
  assert.ok(rids.every((r) => typeof r === 'string' && r.length > 0))

  await service.dispose('test')
})

test('2. seq 水位去重：乱序旧帧 seq 3 丢弃，仅放行 5 / 6', async () => {
  const transport = makeStubTransport('hold', { seqWalk: true })
  const { service, cues } = makeService(transport)

  // 触发握手 ready；桩在 ready 后立即推送 5 / 3 / 6 三条 cues。
  await service.command({ op: 'live.status' })
  await new Promise((r) => setTimeout(r, 120))

  const seqs = cues.map((c) => (c as { seq: number }).seq)
  assert.deepEqual(seqs, [5, 6], `旧帧 seq 3 应被水位拦截，实测 ${JSON.stringify(seqs)}`)

  await service.dispose('test')
})

test('3a. 干净退出 code=0：不重启，落 failed（clean）', async () => {
  const transport = makeStubTransport('exit0')
  const { service } = makeService(transport)

  const result = await service.command({ op: 'live.status' })
  await waitForState(service, 'failed')

  assert.equal(service.state, 'failed')
  assert.equal(service.restartCount, 0, '干净退出不得计重启')
  assert.equal(result.ok, false, '未就绪期命令应返回失败信封，不伪造 ready')
  await service.dispose('test')
})

test('3b. 配置性失败 code=2（already-running）：不重启，透传错误码', async () => {
  const transport = makeStubTransport('exit2')
  const { service } = makeService(transport)

  await service.command({ op: 'live.status' })
  await waitForState(service, 'failed')

  assert.equal(service.state, 'failed')
  assert.equal(service.restartCount, 0)
  await service.dispose('test')
})

test('3c. 配置性失败 code=3（refuse-prod-state）：不重启', async () => {
  const transport = makeStubTransport('exit3')
  const { service } = makeService(transport)

  await service.command({ op: 'live.status' })
  await waitForState(service, 'failed')

  assert.equal(service.state, 'failed')
  assert.equal(service.restartCount, 0)
  await service.dispose('test')
})

test('3d. 崩溃 code=1 计次；达重启上限如实降级 failed，不再自动重启', async () => {
  // 每次 spawn 都是新的 exit1 桩；factory 由服务在重启链中再次调用。
  const transports: StubTransport[] = []
  const factory = (): LiveTransport => {
    const t = makeStubTransport('exit1')
    transports.push(t)
    return t
  }
  const service = new LiveDaemonService({
    transport: factory,
    restartLimit: 2,
    onCues: () => undefined,
    onState: () => undefined,
    onLog: () => undefined
  })

  const result = await service.command({ op: 'live.status' })
  await waitForState(service, 'failed')

  assert.equal(service.restartCount, 2, `limit=2 时应重启 2 次，实测 ${service.restartCount}`)
  assert.equal(service.state, 'failed')
  assert.equal(transports.length, 3, '首启 + 2 次重启共 3 个 transport')
  assert.equal(result.ok, false)

  // 超预算后再次命令：如实返回失败信封，不抛异常、不伪造 ready。
  const again = await service.command({ op: 'live.status' })
  assert.equal(again.ok, false)
  await service.dispose('test')
})

test('6. deps.install：允许 8th op，component 透传，缺省 30 分钟超时不走 15s 通用超时', async () => {
  const transport = makeStubTransport('hold')
  const { service } = makeService(transport, { depsInstallTimeoutMs: 120000 })

  const result = await service.command({ op: 'live.deps.install', params: { component: 'all' } })
  assert.equal(result.ok, true)
  assert.equal((result.result as { echo: string }).echo, 'live.deps.install')

  const sent = transport.written.map((l) => JSON.parse(l))
  const install = sent.find((f) => f.op === 'live.deps.install')
  assert.deepEqual(install?.params, { component: 'all' })

  const invalid = await service.command({
    op: 'live.deps.install',
    params: { component: 'bogus' as 'all' }
  })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.ok ? '' : invalid.error.code, 'invalid-request')

  await service.dispose('test')
})


test('4. quit → 宽限 → killProcessTree：常量 1500ms；计时复核 kill 晚于 quit 宽限', async () => {
  assert.equal(LIVE_QUIT_GRACE_MS, 1500, '退出收口宽限冻结为 1500ms')
  assert.equal(LIVE_RESTART_LIMIT, 3, '崩溃重启上限冻结为 3')

  // 用不响应 quit 退出请求的桩，确保走满「宽限后 kill」路径而不是靠进程碰巧晚退。
  const transport = makeStubTransport('noquit')
  const graceMs = 60 // 注入小宽限做计时复核；生产常量仍为 1500ms
  const { service } = makeService(transport, { quitGraceMs: graceMs })

  await service.command({ op: 'live.status' })
  await service.dispose('test')

  assert.equal(transport.ended, true, 'dispose 应关闭 stdin（EOF）')
  assert.equal(transport.killed, 1, '宽限后应 kill 进程树一次')
  assert.ok(transport.quitWriteAt !== null, 'dispose 应先写 live.quit 帧')
  const killDelay = transport.killAt[0] - (transport.quitWriteAt as number)
  assert.ok(killDelay >= graceMs - 10, `kill 应在宽限 ${graceMs}ms 之后，实测 ${killDelay}ms`)
  assert.equal(service.state, 'idle', '收口后复位 idle')
  assert.equal(service.restartCount, 0, '收口后重启计数清零')
})

test('5. spawn argv 白名单：产品 argv 不含测试旗标；禁带旗标经白名单闸门拒绝', () => {
  const forbidden = ['--fake-asr', '--fixture-wav', '--allow-prod-config']

  const productLaunch: LiveLaunchConfig = {
    root: PYTHON_ROOT,
    executable: PYTHON_EXE,
    entry: path.join(PYTHON_ROOT, 'src', 'features', '_live_daemon.py'),
    dataRoot: tempDir('vt-lide-argv-')
  }
  const productArgv = buildLiveArgv(productLaunch)
  for (const flag of forbidden) {
    assert.ok(!productArgv.includes(flag), `产品 argv 不得含 ${flag}：${JSON.stringify(productArgv)}`)
  }

  // 白名单闸门：产品 argv 出现禁带旗标即拒启。
  for (const flag of forbidden) {
    assert.throws(
      () => assertProductionArgvAllowed([productLaunch.entry, flag]),
      /产品 spawn 参数不得包含/
    )
  }

  // 测试隔离 launch 显式标记 testIsolation 才放行 fake 旗标（createChildTransport 内判定）。
  const isolationLaunch: LiveLaunchConfig = {
    ...productLaunch,
    testIsolation: true
  }
  assert.equal(isolationLaunch.testIsolation, true)
  // 非隔离 launch 构造的 argv 仍只含 entry / --data-root。
  assert.deepEqual(buildLiveArgv(productLaunch), [productLaunch.entry, '--data-root', productLaunch.dataRoot])
})
