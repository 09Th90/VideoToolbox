// @version 4.22.5

export const WORKFLOW_STATES = [
  'OPEN',
  'PLAN',
  'PREPARE',
  'PROPOSE',
  'VALIDATE',
  'FEEDBACK',
  'COMMIT',
  'CONSISTENCY',
  'MERGE',
  'VERIFY',
  'REPORT',
  'DONE'
] as const

export type WorkflowState = (typeof WORKFLOW_STATES)[number]

const TRANSITIONS: Record<WorkflowState, readonly WorkflowState[]> = {
  OPEN: ['PLAN'],
  // 重放路径可能没有任何 live chunk：所有块都已 commit/skip 时仍停在 PLAN，
  // 此时必须允许直接进入轮末一致性校验，不能强行走一次不存在的 COMMIT。
  PLAN: ['PREPARE', 'MERGE', 'CONSISTENCY'],
  PREPARE: ['PROPOSE'],
  // PROPOSE → PREPARE：本块提议失败被降级跳过，直接进入下一块（正文保持原文）；
  // PROPOSE → MERGE：最后一块被跳过时直接收尾合并；
  // PROPOSE → CONSISTENCY：最后一块就是被跳过块，且本轮开启一致性校验。
  PROPOSE: ['VALIDATE', 'PREPARE', 'MERGE', 'CONSISTENCY'],
  // VALIDATE → PREPARE/MERGE：连续校验不过被降级跳过（回下一块或末块收尾）；
  // VALIDATE → CONSISTENCY：最后一块被跳过，直接做轮末一致性校验。
  VALIDATE: ['FEEDBACK', 'COMMIT', 'PREPARE', 'MERGE', 'CONSISTENCY'],
  FEEDBACK: ['PROPOSE'],
  COMMIT: ['PREPARE', 'CONSISTENCY', 'MERGE'],
  CONSISTENCY: ['MERGE'],
  MERGE: ['VERIFY'],
  VERIFY: ['REPORT'],
  REPORT: ['DONE'],
  DONE: []
}

export class IllegalTransitionError extends Error {
  constructor(from: WorkflowState, to: WorkflowState) {
    super(`非法状态迁移：${from} → ${to}`)
    this.name = 'IllegalTransitionError'
  }
}

export class WorkflowStateMachine {
  private current: WorkflowState

  constructor(initial: WorkflowState = 'OPEN') {
    this.current = initial
  }

  get state(): WorkflowState {
    return this.current
  }

  canEnter(next: WorkflowState): boolean {
    return TRANSITIONS[this.current].includes(next)
  }

  enter(next: WorkflowState): WorkflowState {
    if (!this.canEnter(next)) throw new IllegalTransitionError(this.current, next)
    this.current = next
    return this.current
  }
}

export function isTerminal(state: WorkflowState): boolean {
  return state === 'DONE'
}
