// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CalibRegistry,
  HUMAN_EDIT_MAX_DIFF,
  RegistryError,
  artifactId,
  cueAnchor,
  lineageId,
  textHash,
  type CueStructure
} from '../../packages/calib-registry/src/index'

const PRESET = { presetVersion: 'r1-v1', promptVersion: 'p1', rulesVersion: 'rules-1' }

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-registry-'))
}

function cues(count: number, textOf: (i: number) => string = (i) => `原文${i}`): CueStructure[] {
  return Array.from({ length: count }, (_, i) => ({
    cueIndex: i + 1,
    start: `00:00:${String(i).padStart(2, '0')},000`,
    end: `00:00:${String(i).padStart(2, '0')},500`,
    textHash: textHash(textOf(i + 1))
  }))
}

function sha(text: string): string {
  return artifactId(text)
}

test('身份键：lineage 锚定原始源+mode+planner；artifact 全量哈希；cueAnchor 不随文本变', () => {
  const a = sha('source-a')
  assert.equal(lineageId(a, 'pgr'), lineageId(a, 'pgr'))
  assert.notEqual(lineageId(a, 'pgr'), lineageId(a, 'zho'))
  assert.notEqual(lineageId(a, 'pgr'), lineageId(a, 'pgr', 'v4'))
  assert.equal(artifactId('same'), artifactId('same'))
  assert.notEqual(artifactId('same'), artifactId('same!'))
  const anchor1 = cueAnchor('L', 1, '00:00:01,000', '00:00:02,000')
  assert.equal(anchor1, cueAnchor('L', 1, '00:00:01,000', '00:00:02,000'))
  assert.notEqual(anchor1, cueAnchor('L', 2, '00:00:01,000', '00:00:02,000'))
  assert.notEqual(anchor1, cueAnchor('L2', 1, '00:00:01,000', '00:00:02,000'))
})

test('resolve：陌生文件 → 新谱系，next=R1', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const result = registry.resolve({ sha256: sha('file-a'), mode: 'pgr', path: 'A.srt', cues: cues(4) })
    assert.equal(result.kind, 'new')
    assert.equal(result.next, 'R1')
    assert.equal(result.lineage.state, 'NEW')
    assert.equal(result.artifact.role, 'source')
    assert.equal(registry.cueLedger(result.lineage.id).length, 4)
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('一校生命周期：reserve→start→settle 登记 r1_out，状态 R1_DONE，next=R2', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const { lineage } = registry.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    const reservation = registry.reserve(lineage.id, 'R1')
    const started = registry.start(reservation.id, 'run-1', PRESET)
    assert.equal(started.status, 'running')
    assert.equal(registry.activeRun(lineage.id), 'run-1')
    const outSha = sha('r1-output')
    const settled = registry.settle('run-1', { outSha256: outSha, outPath: 'A.r1.srt' })
    assert.equal(settled.status, 'done')
    assert.equal(settled.outSha256, outSha)
    assert.equal(registry.getLineage(lineage.id)?.state, 'R1_DONE')
    assert.equal(registry.nextPending(lineage.id), 'R2')
    assert.equal(registry.getArtifact(outSha)?.role, 'r1_out')
    assert.equal(registry.activeRun(lineage.id), undefined)
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('一校后重放：原始文件与一校产物都解析回同一谱系，跳过 R1', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const sourceSha = sha('file-a')
    const { lineage } = registry.resolve({ sha256: sourceSha, mode: 'pgr', cues: cues(4) })
    const reservation = registry.reserve(lineage.id, 'R1')
    registry.start(reservation.id, 'run-1', PRESET)
    const outSha = sha('r1-output')
    registry.settle('run-1', { outSha256: outSha, outPath: 'A.r1.srt' })

    const again = registry.resolve({ sha256: sourceSha, mode: 'pgr', path: ' renamed/A.srt ' })
    assert.equal(again.kind, 'known')
    assert.equal(again.lineage.id, lineage.id)
    assert.equal(again.next, 'R2')

    const dropOutput = registry.resolve({ sha256: outSha, mode: 'pgr', path: 'A.r1.srt' })
    assert.equal(dropOutput.kind, 'known')
    assert.equal(dropOutput.lineage.id, lineage.id)
    assert.equal(dropOutput.next, 'R2')
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('同名不同内容 → 新谱系；改名/移动不改身份', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const first = registry.resolve({ sha256: sha('content-a'), mode: 'pgr', path: 'A.srt' })
    const second = registry.resolve({ sha256: sha('content-b'), mode: 'pgr', path: 'A.srt' })
    assert.notEqual(first.lineage.id, second.lineage.id)
    const moved = registry.resolve({ sha256: sha('content-a'), mode: 'pgr', path: 'D:/elsewhere/A.srt' })
    assert.equal(moved.lineage.id, first.lineage.id)
    assert.equal(moved.kind, 'known')
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('三轮走完：R2_DONE → SUMMARY（无 SRT 工件）→ COMPLETE，next=NONE', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const { lineage } = registry.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    for (const round of ['R1', 'R2'] as const) {
      const reservation = registry.reserve(lineage.id, round)
      registry.start(reservation.id, `run-${round}`, { presetVersion: `${round}-v1` })
      registry.settle(`run-${round}`, { outSha256: sha(`${round}-out`), outPath: `A.${round}.srt` })
    }
    assert.equal(registry.getLineage(lineage.id)?.state, 'R2_DONE')
    const summary = registry.reserve(lineage.id, 'SUMMARY')
    registry.start(summary.id, 'run-summary', { presetVersion: 'summary-v1' })
    registry.settle('run-summary', { outPath: 'A.summary.json' })
    assert.equal(registry.getLineage(lineage.id)?.state, 'COMPLETE')
    assert.equal(registry.nextPending(lineage.id), 'NONE')
    assert.equal(registry.getArtifact(sha('SUMMARY-out')), undefined)
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('互斥：同谱系在途时再 reserve 拒绝；跨谱系可并行', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const a = registry.resolve({ sha256: sha('file-a'), mode: 'pgr' })
    const b = registry.resolve({ sha256: sha('file-b'), mode: 'pgr' })
    const ra = registry.reserve(a.lineage.id, 'R1')
    registry.start(ra.id, 'run-a', PRESET)
    assert.throws(() => registry.reserve(a.lineage.id, 'R1'), (err: unknown) => err instanceof RegistryError && err.code === 'LINEAGE_BUSY')
    const rb = registry.reserve(b.lineage.id, 'R1')
    registry.start(rb.id, 'run-b', PRESET)
    assert.equal(registry.activeRun(a.lineage.id), 'run-a')
    assert.equal(registry.activeRun(b.lineage.id), 'run-b')
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('竞态围栏：预约后手改登记递增 revision，start 被 REVISION_FENCE 拒绝', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const { lineage } = registry.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    const reservation = registry.reserve(lineage.id, 'R1')
    registry.registerArtifact({ sha256: sha('hand-edit'), lineageId: lineage.id, role: 'human_edited' })
    assert.equal(registry.getLineage(lineage.id)?.revision, 1)
    assert.throws(
      () => registry.start(reservation.id, 'run-1', PRESET),
      (err: unknown) => err instanceof RegistryError && err.code === 'REVISION_FENCE'
    )
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('手改分支：结构一致+少量文本差异 → human_edited，变更 cue 进保护名单', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const { lineage } = registry.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    const edited = cues(4, (i) => (i === 2 ? '手改后的文本' : `原文${i}`))
    const result = registry.resolve({ sha256: sha('file-a-hand'), mode: 'pgr', cues: edited })
    assert.equal(result.kind, 'human-edited')
    assert.equal(result.lineage.id, lineage.id)
    assert.equal(result.artifact.role, 'human_edited')
    assert.equal(registry.getLineage(lineage.id)?.revision, 1)
    const anchors = registry.humanEditedAnchors(lineage.id)
    assert.equal(anchors.length, 1)
    assert.equal(anchors[0], cueAnchor(lineage.id, 2, edited[1].start, edited[1].end))
    assert.ok(HUMAN_EDIT_MAX_DIFF >= 0.25)
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('结构不一致或差异过大 → 不挂手改分支，新建谱系', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    registry.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    const shifted = cues(4).map((cue) => ({ ...cue, start: cue.start.replace(',000', ',100') }))
    const r1 = registry.resolve({ sha256: sha('shifted'), mode: 'pgr', cues: shifted })
    assert.equal(r1.kind, 'new')
    const mostlyDifferent = cues(4, (i) => `完全不同的译文${i}`)
    const r2 = registry.resolve({ sha256: sha('retranslated'), mode: 'pgr', cues: mostlyDifferent })
    assert.equal(r2.kind, 'new')
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('恢复：重开后 running 不自动复活，显式标 interrupted；已 settle 轮持久；索引可重建', () => {
  const dir = tempDir()
  const file = path.join(dir, 'registry.jsonl')
  const first = new CalibRegistry(file)
  let lineageIdValue = ''
  try {
    const { lineage } = first.resolve({ sha256: sha('file-a'), mode: 'pgr', cues: cues(4) })
    lineageIdValue = lineage.id
    const r1 = first.reserve(lineage.id, 'R1')
    first.start(r1.id, 'run-1', PRESET)
    first.settle('run-1', { outSha256: sha('r1-out'), outPath: 'A.r1.srt' })
    const r2 = first.reserve(lineage.id, 'R2')
    first.start(r2.id, 'run-2', { presetVersion: 'r2-v1' })
    first.flush()
  } finally {
    first.close()
  }

  const second = new CalibRegistry(file)
  try {
    assert.equal(second.getLineage(lineageIdValue)?.state, 'R1_DONE')
    assert.equal(second.getArtifact(sha('r1-out'))?.role, 'r1_out')
    assert.equal(second.markInterruptedOnRecovery(), 1)
    const rounds = second.roundsOf(lineageIdValue)
    assert.equal(rounds.find((round) => round.runId === 'run-2')?.status, 'interrupted')
    assert.equal(second.nextPending(lineageIdValue), 'R2')
    const rebuilt = second.rebuildIndex()
    assert.ok(rebuilt.events > 0)
    assert.equal(rebuilt.badLines, 0)
    assert.equal(second.getLineage(lineageIdValue)?.state, 'R1_DONE')
    assert.equal(second.roundsOf(lineageIdValue).length, rounds.length)
  } finally {
    second.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('失败/取消后可重约；强制重校不占默认轮次且状态不回退', () => {
  const dir = tempDir()
  const registry = new CalibRegistry(path.join(dir, 'registry.jsonl'))
  try {
    const { lineage } = registry.resolve({ sha256: sha('file-a'), mode: 'pgr' })
    const r1 = registry.reserve(lineage.id, 'R1')
    registry.start(r1.id, 'run-1', PRESET)
    registry.fail('run-1', 'PROPOSER_EXHAUSTED')
    assert.equal(registry.nextPending(lineage.id), 'R1')
    const retry = registry.reserve(lineage.id, 'R1')
    registry.start(retry.id, 'run-1b', PRESET)
    registry.settle('run-1b', { outSha256: sha('r1-out') })

    const r2 = registry.reserve(lineage.id, 'R2')
    registry.start(r2.id, 'run-2', PRESET)
    registry.cancel('run-2')
    assert.equal(registry.nextPending(lineage.id), 'R2')

    const r2b = registry.reserve(lineage.id, 'R2')
    registry.start(r2b.id, 'run-2b', PRESET)
    registry.settle('run-2b', { outSha256: sha('r2-out') })
    const summary = registry.reserve(lineage.id, 'SUMMARY')
    registry.start(summary.id, 'run-s', PRESET)
    registry.settle('run-s', { outPath: 'A.summary.json' })
    assert.equal(registry.getLineage(lineage.id)?.state, 'COMPLETE')

    assert.throws(() => registry.reserve(lineage.id, 'R1'), (err: unknown) => err instanceof RegistryError && err.code === 'ROUND_NOT_PENDING')
    const forced = registry.reserve(lineage.id, 'R1', { forced: true })
    assert.equal(forced.forced, true)
    registry.start(forced.id, 'run-force', { presetVersion: 'r1-v2' })
    registry.settle('run-force', { outSha256: sha('r1-out-v2') })
    assert.equal(registry.getLineage(lineage.id)?.state, 'COMPLETE')
    assert.equal(registry.roundsOf(lineage.id).filter((round) => round.forced).length, 1)
  } finally {
    registry.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})