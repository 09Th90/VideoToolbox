// @version 4.22.5

/** v3 W6：块预算公式（dsh D3，计划 §6.3）。单块不超窗口 60%（v2 性能预算保留）。 */
export interface BudgetOptions {
  windowTokens: number
  outputReserve?: number
  safetyMargin?: number
}

export function blockBudget(options: BudgetOptions): number {
  const W = options.windowTokens
  const O = options.outputReserve ?? 2048
  const B = options.safetyMargin ?? 1024
  return Math.max(0, Math.min(Math.floor(W * 0.6), W - O - B))
}