
/** 上下文窗口展示文案：128000 → 「128K」；1000000 / 1048576 → 「1M」；非整千保留原值。 */
export function contextLabel(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '—'
  if (tokens >= 1_000_000) {
    const millions = Math.round((tokens / 1_000_000) * 10) / 10
    return `${millions}M`
  }
  return tokens % 1000 === 0 ? `${tokens / 1000}K` : String(tokens)
}
