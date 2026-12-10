// @version 4.22.5

/** 上下文窗口展示文案：128000 → 「128K」；非整千保留原值。 */
export function contextLabel(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '—'
  return tokens % 1000 === 0 ? `${tokens / 1000}K` : String(tokens)
}
