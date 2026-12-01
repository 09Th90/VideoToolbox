/**
 * 主题 / 主题色的临时 DOM 桥（只在拿不到壳层上下文时使用）。
 *
 * 背景：主题状态在 App.tsx 的 useState 里，FeaturePageProps 目前没有注入，
 * 而本轮不允许改 App.tsx。为了不让「界面」组在自动发现入口变成纯展示，
 * 这里按 App 自己的写法（dataset.theme / --accent）做一层最小桥接：
 *   - 只写 documentElement，不接管任何全局状态；
 *   - App 一旦重新设置主题，这里不会覆盖它；
 *   - 等 App 把 themeMode / onThemeMode 注入 FeaturePageProps 后，本文件整体删除。
 */
import type { ThemeMode } from '../../../../../shared/types'

export type ThemePreference = ThemeMode | 'system'

export function readThemePreference(): ThemePreference {
  const value = document.documentElement.dataset.theme
  return value === 'light' ? 'light' : 'dark'
}

export function applyThemePreference(preference: ThemePreference): ThemeMode {
  const resolved: ThemeMode =
    preference === 'system'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : preference
  document.documentElement.dataset.theme = resolved
  return resolved
}

export function readAccent(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return value || '#45c877'
}

export function applyAccent(color: string): void {
  document.documentElement.style.setProperty('--accent', color)
}
