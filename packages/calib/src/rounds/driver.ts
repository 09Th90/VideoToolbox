
import { CalibRegistry, RegistryError } from '../registry/index.js'
import type { RoundKind, RoundRecord, Reservation } from '../registry/index.js'
import { presetFor, presetSnapshot, withChunkPolicy } from './presets.js'
import type { ChunkPolicy, RoundPreset } from './presets.js'

/**
 * v3 W5：轮次驱动器（计划 §5.2，dsh goal-round-driver 模式 D5）。
 *
 * loop：next_pending → reserve（不消耗额度）→ flush（检查点先行）→ admission
 * （revision 围栏 + 互斥）→ start（真正开跑才消耗轮次）→ runner.settle（verify 通过才算 done）
 * → record；blocked 显式失败不静默续跑。
 *
 * 纪律：
 * - 同 lineage 串行（registry 互斥），跨 lineage 可并行；
 * - 中断轮标 interrupted，重启后**不自动复活**：drive 停在 interrupted，
 *   由面板「继续上次」显式 resume；
 * - 额度：默认 R1×1 + R2×1 + SUMMARY×1（nextPending 的 done 集合天然约束）；
 *   强制重校 forced=true 走显式新 run，留痕但不占默认额度语义。
 */

const LEGACY_CHUNK_POLICY: Readonly<Record<RoundKind, Pick<ChunkPolicy, 'maxCues' | 'maxChars'>>> = {
  R1: { maxCues: 16, maxChars: 2400 },
  R2: { maxCues: 20, maxChars: 3000 },
  SUMMARY: { maxCues: 40, maxChars: 6000 }
}

export interface RoundRunRequest {
  lineageId: string
  round: RoundKind
  runId: string
  reservationId: string
  preset: RoundPreset
  /** 不变量基准：始终是最初的原始源。 */
  sourcePath: string
  /** 本轮起点工件（R2=r1_out，SUMMARY=r2_out）；R1 无。 */
  resumeFrom?: string
  forced: boolean
  revision: number
}

export interface RoundRunResult {
  ok: boolean
  outPath?: string
  outSha256?: string
  blockerCode?: string
  blockerDetail?: string
  cancelled?: boolean
}

export type RoundRunner = (request: RoundRunRequest) => Promise<RoundRunResult>

export interface DriveOptions {
  /** 强制重校：即使该轮已 done 也开新 run（留痕 forced）。 */
  forced?: boolean
  /** 显式目标轮（强制重校 R1 等）；缺省按 nextPending 顺序推进。 */
  round?: RoundKind
  /** 显式恢复中断轮（用户确认「继续上次」）。 */
  resume?: boolean
  /** R1 新 run 的分块覆盖；R2/SUMMARY 仍用自己的预设。 */
  chunkPolicy?: Pick<ChunkPolicy, 'maxCues' | 'maxChars'>
  /** 跑到该轮（含）后停：W5 Host 只接 R1/R2，SUMMARY 由 W7 接入。 */
  stopAfter?: RoundKind
  onEvent?: (event: DriveEvent) => void
}

export type DriveEvent =
  | { type: 'round/reserved'; lineageId: string; round: RoundKind; reservationId: string }
  | { type: 'round/started'; lineageId: string; round: RoundKind; runId: string }
  | { type: 'round/settled'; lineageId: string; round: RoundKind; runId: string; outPath?: string }
  | { type: 'round/ended'; lineageId: string; round: RoundKind; runId: string; status: 'failed' | 'cancelled'; blockerCode?: string; blockerDetail?: string }
  | { type: 'drive/stopped'; lineageId: string; reason: NonNullable<DriveReport['stopped']> }

export interface DriveRoundEntry {
  round: RoundKind
  runId: string
  status: 'done' | 'failed' | 'cancelled'
  outPath?: string
  blockerCode?: string
  blockerDetail?: string
}

export interface DriveReport {
  lineageId: string
  state: string
  rounds: DriveRoundEntry[]
  stopped?: 'complete' | 'interrupted' | 'blocked' | 'admission' | 'stop-after' | 'busy' | 'missing-artifact'
  recoverable: RoundRecord[]
}

export class RoundDriver {
  constructor(
    private readonly registry: CalibRegistry,
    private readonly runner: RoundRunner
  ) {}

  /** 面板「继续上次」列表：interrupted 轮，不自动复活。 */
  recoverable(lineageId: string): RoundRecord[] {
    return this.registry.roundsOf(lineageId).filter((round) => round.status === 'interrupted')
  }

  async drive(lineageId: string, options: DriveOptions = {}): Promise<DriveReport> {
    const rounds: DriveRoundEntry[] = []
    let stopped: DriveReport['stopped']
    const emit = (event: DriveEvent): void => options.onEvent?.(event)

    for (;;) {
      const lineage = this.registry.getLineage(lineageId)
      if (!lineage) throw new RegistryError('UNKNOWN_LINEAGE', `未知谱系：${lineageId}`)
      const next = options.round ?? this.registry.nextPending(lineageId)
      if (next === 'NONE') {
        stopped = 'complete'
        break
      }
      const history = this.registry.roundsOf(lineageId)
      if (!options.forced && !options.resume) {
        if (history.some((round) => round.round === next && round.status === 'interrupted')) {
          stopped = 'interrupted'
          break
        }
        if (history.some((round) => round.round === next && round.status === 'failed')) {
          stopped = 'blocked'
          break
        }
      }

      let reservation: Reservation
      try {
        reservation = this.registry.reserve(lineageId, next, { forced: options.forced })
      } catch (error) {
        if (error instanceof RegistryError && error.code === 'LINEAGE_BUSY') {
          stopped = 'busy'
          break
        }
        throw error
      }
      this.registry.flush()
      emit({ type: 'round/reserved', lineageId, round: next, reservationId: reservation.id })
      // 让出事件循环：flush 与 admission 之间允许手改/并发登记落进来（竞态围栏窗口）。
      await new Promise((resolve) => setImmediate(resolve))

      // 竞态围栏：flush 之后文件手改/并发抢占 ⇒ 不开跑。
      const current = this.registry.getLineage(lineageId)
      if (!current || current.revision !== reservation.revision || this.registry.activeRun(lineageId)) {
        stopped = 'admission'
        break
      }

      const interrupted = options.resume
        ? history.filter((round) => round.round === next && round.status === 'interrupted').pop()
        : undefined
      // resume 必须按中断 run 的 chunkPolicy 重放；旧快照没有 policy 时保持 R1 预设 16/2400。
      let chunkPolicy: Pick<ChunkPolicy, 'maxCues' | 'maxChars'> | undefined
      if (interrupted) {
        if (interrupted.preset?.chunkPolicy) {
          chunkPolicy = {
            maxCues: interrupted.preset.chunkPolicy.maxCues,
            maxChars: interrupted.preset.chunkPolicy.maxChars
          }
        } else {
          // 旧快照（chunkPolicy 引入前）按当时冻结的预设回放，不跟随当前代码默认值。
          chunkPolicy = LEGACY_CHUNK_POLICY[next]
        }
      } else if (next === 'R1') {
        chunkPolicy = options.chunkPolicy ?? { maxCues: 40, maxChars: 6000 }
      }
      const preset = withChunkPolicy(presetFor(next), chunkPolicy)
      const paths = this.startPaths(lineageId, preset)
      const runId = `${lineageId}:${next}:${reservation.id.slice(0, 8)}`
      if (!paths.sourcePath || (preset.start !== 'source' && !paths.resumeFrom)) {
        // 显式失败留痕：起点工件缺失不静默续跑。
        this.registry.start(reservation.id, runId, presetSnapshot(preset))
        this.registry.fail(runId, 'MISSING_ARTIFACT')
        rounds.push({ round: next, runId, status: 'failed', blockerCode: 'MISSING_ARTIFACT' })
        stopped = 'missing-artifact'
        break
      }

      this.registry.start(reservation.id, runId, presetSnapshot(preset))
      emit({ type: 'round/started', lineageId, round: next, runId })

      let result: RoundRunResult
      try {
        result = await this.runner({
          lineageId,
          round: next,
          runId,
          reservationId: reservation.id,
          preset,
          sourcePath: paths.sourcePath,
          resumeFrom: paths.resumeFrom,
          forced: reservation.forced,
          revision: reservation.revision
        })
      } catch (error) {
        // 2026-12-09：旧 catch{} 把异常整个吞掉，只剩 RUN_EXCEPTION 无任何
        // 细节，校准失败无从排查。记录堆栈并随结果/事件携带。
        const detail = error instanceof Error ? (error.stack || error.message) : String(error)
        console.error(`[calib-rounds] runner exception (${runId}): ${detail}`)
        result = { ok: false, blockerCode: 'RUN_EXCEPTION', blockerDetail: detail.slice(0, 2000) }
      }

      if (result.ok) {
        this.registry.settle(runId, { outSha256: result.outSha256, outPath: result.outPath })
        rounds.push({ round: next, runId, status: 'done', outPath: result.outPath })
        emit({ type: 'round/settled', lineageId, round: next, runId, outPath: result.outPath })
      } else if (result.cancelled) {
        this.registry.cancel(runId)
        rounds.push({ round: next, runId, status: 'cancelled' })
        emit({ type: 'round/ended', lineageId, round: next, runId, status: 'cancelled' })
        stopped = 'blocked'
        break
      } else {
        this.registry.fail(runId, result.blockerCode)
        rounds.push({ round: next, runId, status: 'failed', blockerCode: result.blockerCode, blockerDetail: result.blockerDetail })
        emit({ type: 'round/ended', lineageId, round: next, runId, status: 'failed', blockerCode: result.blockerCode, blockerDetail: result.blockerDetail })
        stopped = 'blocked'
        break
      }

      if (options.stopAfter === next) {
        stopped = 'stop-after'
        break
      }
    }

    if (stopped) emit({ type: 'drive/stopped', lineageId, reason: stopped })
    return {
      lineageId,
      state: this.registry.getLineage(lineageId)?.state ?? 'NEW',
      rounds,
      stopped,
      recoverable: this.recoverable(lineageId)
    }
  }

  /** 起点解析：source 取谱系锚工件路径；r1_out/r2_out 取最近一次 done 轮产物。 */
  private startPaths(lineageId: string, preset: RoundPreset): { sourcePath?: string; resumeFrom?: string } {
    const lineage = this.registry.getLineage(lineageId)
    const sourcePath = lineage ? this.registry.getArtifact(lineage.anchorSha256)?.path : undefined
    if (preset.start === 'source') return { sourcePath }
    const sourceRound: RoundKind = preset.start === 'r1_out' ? 'R1' : 'R2'
    const done = this.registry
      .roundsOf(lineageId)
      .filter((round) => round.round === sourceRound && round.status === 'done')
      .pop()
    return { sourcePath, resumeFrom: done?.outPath }
  }
}