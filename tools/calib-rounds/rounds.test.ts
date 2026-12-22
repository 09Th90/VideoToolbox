
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { CalibRegistry } from '@vt/calib/registry'
import {
  PRESET_VERSION,
  ROUND_PRESETS,
  RoundDriver,
  presetFor,
  presetHash,
  presetSnapshot,
  withChunkPolicy,
  type RoundRunRequest,
  type RoundRunResult
} from '@vt/calib/rounds'

/**
 * v3 W5 门禁：预设不可变快照 + 轮次驱动器 D5 纪律。
 * - 同谱系 R1→R2 串行，R2 起点 = r1_out（绝不回原始源）；
 * - interrupted 不自动复活，显式 resume 才续跑；
 * - failed 显式停（blocked），forced 重校留痕不占默认额度；
 * - revision 围栏 / 互斥 / 起点工件缺失显式失败。
 */

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-rounds-'))
}

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function makeSource(root: string, name: string, text: string): string {
  const file = path.join(root, name)
  fs.writeFileSync(file, text)
  return file
}

const SRT = '1\n00:00:01,000 --> 00:00:02,000\nhello\n你好\n\n2\n00:00:03,000 --> 00:00:04,000\nworld\n世界\n'

function setup(root: string): { registry: CalibRegistry; lineageId: string; source: string } {
  const registry = new CalibRegistry(path.join(root, 'registry'))
  const source = makeSource(root, 'a.srt', SRT)
  const resolved = registry.resolve({ sha256: sha256(source), mode: 'pgr', path: source })
  return { registry, lineageId: resolved.lineage.id, source }
}

/** 假 runner：写产物文件并返回 hash；可注入行为。 */
function fakeRunner(
  root: string,
  hook?: (request: RoundRunRequest) => void
): (request: RoundRunRequest) => Promise<RoundRunResult> {
  return async (request) => {
    hook?.(request)
    const out = path.join(root, `${request.round}-${request.runId.slice(-8)}.srt`)
    const base = request.resumeFrom ?? request.sourcePath
    fs.writeFileSync(out, fs.readFileSync(base, 'utf8').replace('你好', '你好（校）'))
    return { ok: true, outPath: out, outSha256: sha256(out) }
  }
}

test('W5 预设：不可变快照、版本与哈希稳定', () => {
  assert.equal(PRESET_VERSION, '1.3.1')
  assert.deepEqual(Object.keys(ROUND_PRESETS), ['R1', 'R2', 'SUMMARY'])
  // 效率与自主性平衡的一校：较大语义块减少固定开销与工具往返，保留整句改写与一致性终检。
  assert.equal(presetFor('R1').chunkPolicy.maxCues, 80)
  assert.equal(presetFor('R1').chunkPolicy.maxChars, 12000)
  assert.equal(presetFor('R1').validationPolicy.style, 'rewrite')
  assert.equal(presetFor('R1').validationPolicy.consistency, true)
  assert.equal(presetFor('R1').validationPolicy.adjudication, 'soft')
  assert.equal(presetFor('R1').validationPolicy.maxOverridesPerChunk, 3)
  assert.equal(presetFor('R1').feedbackPolicy.maxRounds, 2)
  assert.equal(presetFor('R1').budget.maxTurns, 6)
  assert.equal(presetFor('R1').budget.maxToolCalls, 16)
  assert.equal(presetFor('R1').promptVersion, 'calib-r1@2')
  assert.equal(presetFor('R2').chunkPolicy.maxCues, 100)
  assert.equal(presetFor('R2').chunkPolicy.maxChars, 15000)
  assert.equal(presetFor('R2').validationPolicy.style, 'rewrite')
  assert.equal(presetFor('R2').validationPolicy.consistency, true)
  assert.equal(presetFor('R2').validationPolicy.prevConflict, true)
  assert.equal(presetFor('R2').feedbackPolicy.maxRounds, 2)
  assert.equal(presetFor('R2').budget.maxTurns, 8)
  assert.equal(presetFor('R2').budget.maxToolCalls, 20)
  assert.equal(presetFor('R2').promptVersion, 'calib-r2@2')
  assert.equal(presetFor('SUMMARY').readOnly, true)
  assert.equal(presetFor('SUMMARY').validationPolicy.adjudication, 'off')
  assert.ok(!presetFor('R1').toolAllowlist.includes('calib_commit_chunk'))
  assert.ok(Object.isFrozen(presetFor('R1')))
  assert.ok(Object.isFrozen(presetFor('R1').chunkPolicy))
  assert.ok(Object.isFrozen(presetFor('R1').toolAllowlist))
  assert.ok(Object.isFrozen(ROUND_PRESETS))
  const snapshot = presetSnapshot(presetFor('R1'))
  assert.equal(snapshot.presetVersion, PRESET_VERSION)
  assert.equal(snapshot.modelConfigHash, presetHash(presetFor('R1')))
  assert.deepEqual(snapshot.chunkPolicy, { maxCues: 80, maxChars: 12000, sentenceAware: true })
  assert.equal(presetHash(presetFor('R1')), presetHash(presetFor('R1')))
  assert.notEqual(presetHash(presetFor('R1')), presetHash(presetFor('R2')))
  const overridden = withChunkPolicy(presetFor('R1'), { maxCues: 40, maxChars: 6000 })
  assert.equal(overridden.chunkPolicy.maxCues, 40)
  assert.equal(overridden.chunkPolicy.maxChars, 6000)
  assert.equal(presetFor('R1').chunkPolicy.maxCues, 80, 'run 级覆盖不得改动冻结预设')
})

test('W5 resume：旧快照无 chunkPolicy 时保持 16/2400', async () => {
  const root = tempRoot()
  try {
    const { registry, lineageId } = setup(root)
    const reservation = registry.reserve(lineageId, 'R1')
    const oldRunId = 'old-run-no-policy'
    registry.start(reservation.id, oldRunId, { presetVersion: PRESET_VERSION })
    registry.interrupt(oldRunId)

    const seen: RoundRunRequest[] = []
    const driver = new RoundDriver(registry, fakeRunner(root, (request) => seen.push(request)))
    const report = await driver.drive(lineageId, { resume: true, stopAfter: 'R1' })

    assert.equal(report.stopped, 'stop-after')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].preset.chunkPolicy.maxCues, 16)
    assert.equal(seen[0].preset.chunkPolicy.maxChars, 2400)
    registry.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 驱动器：同谱系 R1→R2 串行，R2 起点为 r1_out', async () => {
  const root = tempRoot()
  try {
    const { registry, lineageId, source } = setup(root)
    const seen: RoundRunRequest[] = []
    const driver = new RoundDriver(registry, fakeRunner(root, (request) => seen.push(request)))
    const report = await driver.drive(lineageId, { stopAfter: 'R2' })
    assert.equal(report.stopped, 'stop-after')
    assert.equal(report.state, 'R2_DONE')
    assert.deepEqual(report.rounds.map((r) => r.round), ['R1', 'R2'])
    assert.ok(report.rounds.every((r) => r.status === 'done'))
    assert.equal(seen[0].resumeFrom, undefined)
    assert.equal(seen[0].sourcePath, source)
    assert.equal(seen[0].preset.chunkPolicy.maxCues, 40, '新 R1 应使用 40 cue 覆盖')
    assert.equal(seen[0].preset.chunkPolicy.maxChars, 6000)
    assert.equal(seen[1].sourcePath, source, '不变量基准始终是原始源')
    assert.equal(seen[1].resumeFrom, report.rounds[0].outPath)
    assert.equal(seen[1].preset.roundNo, 2)
    assert.equal(seen[1].preset.chunkPolicy.maxCues, 100, 'R2 应保持自己的预设')
    // 额度：默认每轮一次；SUMMARY 跑完后无待办。
    const summary = await driver.drive(lineageId, { stopAfter: 'SUMMARY' })
    assert.deepEqual(summary.rounds.map((r) => r.round), ['SUMMARY'])
    assert.equal(summary.state, 'COMPLETE')
    const again = await driver.drive(lineageId)
    assert.equal(again.rounds.length, 0)
    assert.equal(again.stopped, 'complete')
    registry.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 驱动器：interrupted 不自动复活，显式 resume 才续跑', async () => {
  const root = tempRoot()
  try {
    const { registry, lineageId } = setup(root)
    // 模拟上次崩溃：R1 已 start 后被标 interrupted。
    const reservation = registry.reserve(lineageId, 'R1')
    registry.start(reservation.id, 'run-old', presetSnapshot(presetFor('R1')))
    registry.interrupt('run-old')
    registry.flush()

    const driver = new RoundDriver(registry, fakeRunner(root))
    const stopped = await driver.drive(lineageId, { stopAfter: 'R2' })
    assert.equal(stopped.stopped, 'interrupted')
    assert.equal(stopped.rounds.length, 0)
    assert.equal(stopped.recoverable.length, 1)
    assert.equal(stopped.recoverable[0].round, 'R1')

    const resumed = await driver.drive(lineageId, { resume: true, stopAfter: 'R2' })
    assert.equal(resumed.stopped, 'stop-after')
    assert.deepEqual(resumed.rounds.map((r) => r.round), ['R1', 'R2'])
    assert.equal(resumed.state, 'R2_DONE')
    registry.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 驱动器：failed 显式停；forced 重校留痕', async () => {
  const root = tempRoot()
  let reg: CalibRegistry | undefined
  try {
    const { registry, lineageId, source } = setup(root)
    reg = registry
    let failR2 = true
    const driver = new RoundDriver(registry, async (request) => {
      if (request.round === 'R2' && failR2) return { ok: false, blockerCode: 'ENGINE_DOWN' }
      return fakeRunner(root)(request)
    })
    const blocked = await driver.drive(lineageId, { stopAfter: 'R2' })
    assert.equal(blocked.stopped, 'blocked')
    assert.equal(blocked.rounds[1].status, 'failed')
    assert.equal(blocked.rounds[1].blockerCode, 'ENGINE_DOWN')

    // 不 forced 不 resume ⇒ 仍停在 blocked，不静默续跑。
    const still = await driver.drive(lineageId, { stopAfter: 'R2' })
    assert.equal(still.stopped, 'blocked')
    assert.equal(still.rounds.length, 0)

    failR2 = false
    const forced = await driver.drive(lineageId, { resume: true, stopAfter: 'R2' })
    assert.equal(forced.stopped, 'stop-after')
    assert.equal(forced.state, 'R2_DONE')

    // 强制重校 R1：显式新 run，forced 留痕。
    const rerun = await driver.drive(lineageId, { forced: true, round: 'R1', stopAfter: 'R1' })
    assert.equal(rerun.rounds.length, 1)
    assert.equal(rerun.rounds[0].round, 'R1')
    const r1Records = registry.roundsOf(lineageId).filter((r) => r.round === 'R1')
    assert.ok(r1Records.some((r) => r.forced && r.status === 'done'))
  } finally {
    reg?.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 驱动器：revision 围栏（预约后手改登记 ⇒ admission 停）', async () => {
  const root = tempRoot()
  try {
    const { registry, lineageId } = setup(root)
    const edited = makeSource(root, 'edited.srt', SRT.replace('你好', '人工改'))
    const driver = new RoundDriver(registry, fakeRunner(root))
    const report = await driver.drive(lineageId, {
      stopAfter: 'R2',
      onEvent: (event) => {
        if (event.type === 'round/reserved' && event.round === 'R2') {
          registry.registerArtifact({ sha256: sha256(edited), lineageId, role: 'human_edited', path: edited })
        }
      }
    })
    assert.equal(report.stopped, 'admission')
    assert.deepEqual(report.rounds.map((r) => r.round), ['R1'])
    assert.equal(registry.getLineage(lineageId)?.revision, 1)
    registry.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W5 驱动器：起点工件缺失显式失败；互斥 busy', async () => {
  const root = tempRoot()
  try {
    const registry = new CalibRegistry(path.join(root, 'registry'))
    const source = makeSource(root, 'a.srt', SRT)
    const resolved = registry.resolve({ sha256: sha256(source), mode: 'pgr' }) // 无 path
    const driver = new RoundDriver(registry, fakeRunner(root))
    const missing = await driver.drive(resolved.lineage.id, { stopAfter: 'R2' })
    assert.equal(missing.stopped, 'missing-artifact')
    assert.equal(missing.rounds[0].blockerCode, 'MISSING_ARTIFACT')

    // 互斥：在途 run 存在时 reserve 抛 LINEAGE_BUSY ⇒ drive 停 busy。
    const { registry: registry2, lineageId } = setup(path.join(root, 'b'))
    const reservation = registry2.reserve(lineageId, 'R1')
    registry2.start(reservation.id, 'run-busy', presetSnapshot(presetFor('R1')))
    const driver2 = new RoundDriver(registry2, fakeRunner(root))
    const busy = await driver2.drive(lineageId, { stopAfter: 'R2' })
    assert.equal(busy.stopped, 'busy')
    registry2.cancel('run-busy')
    const afterCancel = await driver2.drive(lineageId, { stopAfter: 'R2' })
    assert.ok(afterCancel.rounds.length >= 1)
    registry.close()
    registry2.close()
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})