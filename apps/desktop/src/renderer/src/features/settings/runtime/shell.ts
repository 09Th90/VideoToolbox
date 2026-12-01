/**
 * 设置页接收的壳层上下文（主题 / 主题色）。
 *
 * 该状态不属于 AppConfig，由 App 通过 FeaturePageProps.shell 注入；
 * 这里只做一次类型别名，避免设置积木反向 import App 或复制壳层类型。
 * 未注入（直接渲染积木的测试场景）时，界面组回退到 runtime/theme-bridge 的 DOM 桥。
 */
import type { FeatureShellContext } from '../../../app/feature-types'

export type SettingsShellContext = FeatureShellContext
