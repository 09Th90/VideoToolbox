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
  PLAN: ['PREPARE', 'MERGE'],
  PREPARE: ['PROPOSE'],
  PROPOSE: ['VALIDATE'],
  VALIDATE: ['FEEDBACK', 'COMMIT'],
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
