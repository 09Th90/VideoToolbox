/**
 * 单块提议预算（budgetMs）解析，供 calib service 构造 AgentProposer 时使用。
 *
 * 优先级：VT_CALIB_BUDGET_MS 环境变量 > 配置里的 proposer.budgetMs > 轮次预设预算。
 * 非法/非正数忽略并回退下一级；全缺省返回 undefined（由 AgentProposer 缺省兜底）。
 * 抽成纯函数便于单测，不改变缺省预设值。
 */
export function resolveBudgetMs(
  presetMs: number | undefined,
  configMs: number | undefined,
  envRaw: string | number | undefined = process.env.VT_CALIB_BUDGET_MS
): number | undefined {
  const parse = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
  }
  return parse(envRaw) ?? parse(configMs) ?? parse(presetMs)
}