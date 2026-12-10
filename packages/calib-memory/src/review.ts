// @version 4.22.5

export type ReviewDecision = 'accept' | 'reject' | 'diverge'

export interface ReviewInput {
  subtitleId: string
  runId: string
  chunkId: string
  mode: string
  sourceCues: Array<{ cueIndex: number; lines: string[] }>
  proposedChanges: Array<{ cueIndex: number; text: string }>
}

export interface ReviewResult {
  decision: ReviewDecision
  reasons: string[]
}

export interface CalibReviewer {
  review(input: ReviewInput): Promise<ReviewResult>
}

export interface CalibArbiter {
  arbitrate(input: ReviewInput & { reviewerReasons: string[] }): Promise<ReviewResult>
}

export interface ReviewGateResult extends ReviewResult {
  degraded: boolean
  arbiterUsed: boolean
}

/**
 * 评审门：reviewer 异常不阻断主流程（降级 accept）；
 * 只有分歧（diverge）才启用 arbiter，arbiter 异常同样降级。
 */
export class ReviewGate {
  constructor(
    private readonly reviewer: CalibReviewer,
    private readonly arbiter?: CalibArbiter
  ) {}

  async evaluate(input: ReviewInput): Promise<ReviewGateResult> {
    let reviewed: ReviewResult
    try {
      reviewed = await this.reviewer.review(input)
    } catch (error) {
      return {
        decision: 'accept',
        reasons: [`REVIEWER_ERROR: ${error instanceof Error ? error.message : String(error)}`],
        degraded: true,
        arbiterUsed: false
      }
    }
    if (reviewed.decision !== 'diverge' || !this.arbiter) {
      return { ...reviewed, degraded: reviewed.decision === 'diverge' && !this.arbiter, arbiterUsed: false }
    }
    try {
      const arbitered = await this.arbiter.arbitrate({ ...input, reviewerReasons: reviewed.reasons })
      return { ...arbitered, degraded: false, arbiterUsed: true }
    } catch (error) {
      return {
        decision: 'accept',
        reasons: [`ARBITER_ERROR: ${error instanceof Error ? error.message : String(error)}`],
        degraded: true,
        arbiterUsed: true
      }
    }
  }
}
