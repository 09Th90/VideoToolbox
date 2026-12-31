
export class PolicyError extends Error {
  constructor(
    readonly code: 'tool_not_allowed' | 'tool_budget_exceeded' | 'duplicate_call' | 'token_budget_exceeded',
    message: string
  ) {
    super(message)
    this.name = 'PolicyError'
  }
}

export interface PolicyOptions {
  allowedTools?: string[]
  maxToolCalls?: number
  maxSameCall?: number
  /** 这些工具不限制同参重复调用（仍受 maxToolCalls 总预算约束）。 */
  exemptSameCallTools?: string[]
  maxTokens?: number
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(',')}}`
}

/** 运行期策略：工具 allowlist、调用预算、重复调用、token 预算。 */
export class PolicyGuard {
  private calls = 0
  private tokens = 0
  private readonly sameCounts = new Map<string, number>()

  constructor(private readonly options: PolicyOptions = {}) {}

  get callCount(): number {
    return this.calls
  }

  get tokenCount(): number {
    return this.tokens
  }

  checkTool(name: string, args: unknown): void {
    const allowed = this.options.allowedTools
    if (allowed && allowed.length > 0 && !allowed.includes(name)) {
      throw new PolicyError('tool_not_allowed', `工具不在 allowlist：${name}`)
    }
    const maxCalls = this.options.maxToolCalls ?? Number.POSITIVE_INFINITY
    if (this.calls + 1 > maxCalls) {
      throw new PolicyError('tool_budget_exceeded', `工具调用超过预算 ${maxCalls}`)
    }
    const key = `${name}:${stable(args)}`
    const maxSame = this.options.maxSameCall ?? 2
    const exempt = this.options.exemptSameCallTools?.includes(name) ?? false
    if (!exempt && (this.sameCounts.get(key) ?? 0) + 1 > maxSame) {
      throw new PolicyError('duplicate_call', `重复调用超过 ${maxSame} 次：${name}`)
    }
    this.calls += 1
    this.sameCounts.set(key, (this.sameCounts.get(key) ?? 0) + 1)
  }

  recordTokens(count: number): void {
    this.tokens += Math.max(0, count)
    const max = this.options.maxTokens ?? Number.POSITIVE_INFINITY
    if (this.tokens > max) {
      throw new PolicyError('token_budget_exceeded', `token 预算超限：${this.tokens}/${max}`)
    }
  }
}
