/**
 * 界面（未迁）：主题 / 缩放 / 云母 / 主题色。
 *
 * 主题与主题色属于 App 壳层状态，不在 AppConfig 里；现由 App 统一注入
 * FeaturePageProps.shell。本积木不接管壳层状态，只按是否拿到上下文分两种走法：
 *   - 自动发现入口与兼容入口都能拿到壳层上下文，直接回调 App；
 *   - 直接渲染积木（测试）没有上下文时，走 runtime/theme-bridge 的 DOM 桥兜底。
 * 无论哪种走法，这组都还没 schema 化：主题不是配置键，无法用 AppConfig 路径表达。
 */
import type { CSSProperties } from 'react'
import { useState } from 'react'
import { ACCENTS } from '../../../data/mock'
import type { ThemeMode } from '../../../../../shared/types'
import type { SettingsShellContext } from '../runtime/shell'
import type { ThemePreference } from '../runtime/theme-bridge'
import { applyAccent, applyThemePreference, readAccent, readThemePreference } from '../runtime/theme-bridge'
import { Combo, Card, FieldRow, Switch, useToast } from '../../../ui/primitives'
import { CompatNote } from './CompatNote'

const THEME_OPTIONS = [
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
  { value: 'system', label: '跟随系统' }
]

const SCALE_OPTIONS = [
  { value: 'auto', label: '自动（跟随系统）' },
  { value: '100', label: '100%' },
  { value: '125', label: '125%' },
  { value: '150', label: '150%' },
  { value: '175', label: '175%' },
  { value: '200', label: '200%' }
]

export function InterfaceSection({ shell }: { shell: SettingsShellContext | null }) {
  const toast = useToast()
  const [scale, setScale] = useState('auto')
  const [mica, setMica] = useState(true)
  const [bridgeTheme, setBridgeTheme] = useState<ThemePreference>(() => readThemePreference())
  const [bridgeAccent, setBridgeAccent] = useState(() => readAccent())

  const themeValue: ThemePreference = shell ? shell.themeMode : bridgeTheme
  const accentValue = shell ? shell.accent : bridgeAccent

  const changeTheme = (mode: string): void => {
    if (shell) {
      shell.onThemeMode(mode as ThemeMode | 'system')
      toast('主题', `已切换为「${THEME_OPTIONS.find((item) => item.value === mode)?.label}」（即时生效）`, 'success')
      return
    }
    const resolved = applyThemePreference(mode as ThemePreference)
    setBridgeTheme(mode as ThemePreference)
    toast('主题', `已切换为「${THEME_OPTIONS.find((item) => item.value === mode)?.label}」（经 DOM 桥临时生效，实际 ${resolved}），待壳层注入后移除`, 'success')
  }

  const changeAccent = (color: string): void => {
    if (shell) {
      shell.onAccent(color)
      return
    }
    applyAccent(color)
    setBridgeAccent(color)
  }

  return (
    <Card
      title="界面"
      caption="主题与缩放；缩放立即生效，主题重启后完全生效（本演示可即时切换深浅色）"
      className="stg-card"
    >
      <CompatNote
        reason="未 schema 化：主题 / 主题色是壳层状态（不在 AppConfig），由 App 通过 FeaturePageProps.shell 注入。"
      >
        {shell ? '当前入口拿到了壳层上下文，主题切换走 App 回调。' : '当前入口没有壳层上下文（直接渲染），主题切换走临时 DOM 桥。'}
      </CompatNote>

      <FieldRow label="主题">
        <Combo value={themeValue} options={THEME_OPTIONS} onChange={changeTheme} />
      </FieldRow>
      <FieldRow label="界面缩放">
        <Combo value={scale} options={SCALE_OPTIONS} onChange={setScale} />
      </FieldRow>
      <div className="hrow">
        <span className="grow">云母特效</span>
        <Switch checked={mica} onChange={setMica} />
      </div>
      <FieldRow label="主题色">
        <div className="ctl hrow" id="accentRow" style={{ gap: 6 }}>
          {ACCENTS.map((color) => (
            <button
              key={color}
              type="button"
              className={`accent-dot${accentValue === color ? ' selected' : ''}`}
              style={{ ['--dot' as string]: color } as CSSProperties}
              title={color}
              onClick={() => changeAccent(color)}
            />
          ))}
        </div>
      </FieldRow>
    </Card>
  )
}
