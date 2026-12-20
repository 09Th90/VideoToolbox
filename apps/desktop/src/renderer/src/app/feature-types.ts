
/**
 * 功能积木的公共类型。
 *
 * 这一层只描述「积木长什么样」和「页面拿到什么」，不包含任何发现逻辑，
 * 因此可以被 App、注册表、模板与各积木安全地共享。
 */
import type { ComponentType, ReactNode } from 'react'
import type {
  LogPayload,
  ProgressPayload
} from '../../../shared/contracts/common'
import type { SubtitleApi } from '../../../shared/contracts/ipc-api'
import type { PluginInvokeResult } from '../../../shared/plugin-contract'
import type {
  AppConfig,
  ConfigPatch
} from '../../../shared/contracts/settings'

import type {
  FeatureManifest,
  FeatureNavManifest,
  FeaturePanelManifest,
  NavSection
} from '../../../shared/feature-manifest'

export type {
  FeatureManifest,
  FeatureNavManifest,
  FeaturePanelManifest,
  FeatureServiceRequirement,
  FeatureUiManifest,
  NavSection
} from '../../../shared/feature-manifest'

/**
 * 注册表对外暴露的 panel 元数据（不含渲染实现）。
 * listPages / listPanels 都以它描述一个已成功注册的装配槽位。
 */
export interface FeaturePanelInfo {
  /** panel 积木自己的 id；宿主页经壳层挂载，不需要 import 它。 */
  featureId: string
  host: string
  slot: string
  order: number
  label: string
}

/** 页面组件签名：统一接收 api / config / events。 */
export type FeaturePageComponent = ComponentType<FeaturePageProps>

/** 懒加载模块的两种导出约定：default 优先，其次具名 Page。 */
export interface FeaturePageModule {
  default?: FeaturePageComponent
  Page?: FeaturePageComponent
}

/**
 * 积木可用的配置接口。
 * 不暴露 ConfigProvider 本身，避免页面反向依赖壳层实现。
 */
export interface FeatureConfigApi {
  values: AppConfig
  ready: boolean
  error: string | null
  save(patch: ConfigPatch): Promise<AppConfig>
}

/**
 * 积木可用的事件接口。
 * onLog / onProgress 来自 preload 白名单；on / emit 是壳层内的轻量事件总线。
 */
export interface FeatureEventsApi {
  onLog(cb: (payload: LogPayload) => void): () => void
  onProgress(cb: (payload: ProgressPayload) => void): () => void
  on(name: string, cb: (payload: unknown) => void): () => void
  emit(name: string, payload?: unknown): void
}

/**
 * 壳层上下文：不属于 AppConfig、只存在于 App 运行态的状态。
 *
 * 主题 / 主题色之外，壳层还暴露「只读页面元数据 + 按 id 切换页面」两件事：
 * 积木想给用户做入口时，不需要 import 兄弟页面，也不需要知道页面实现。
 */
export interface FeatureShellContext {
  themeMode: 'dark' | 'light' | 'system'
  onThemeMode: (mode: 'dark' | 'light' | 'system') => void
  accent: string
  onAccent: (color: string) => void
  /** 当前注册表快照（含隐藏页；是否展示由调用方按 showInNav 过滤）。 */
  listPages: () => FeaturePageInfo[]
  /** 按注册表 id 切换页面；id 不存在时返回 false，不抛错。 */
  navigate: (id: string) => boolean
  /**
   * 列出宿主页可装配的 panel 元数据（按 order 升序）。
   * host 不存在或没有可用 panel 时返回 []；只给元数据，不给组件实现。
   */
  listPanels: (host: string) => FeaturePanelInfo[]
  /**
   * 挂载宿主页某个 slot 上的 panel 页面元素。
   * 返回的元素已注入与宿主页同一实例的 api / config / events，active 跟随宿主页激活状态；
   * 惰性加载，宿主模块不得顶层 import panel 页面。slot 缺省或注册冲突时返回 null。
   */
  mountPanel: (host: string, slot: string) => ReactNode | null
  /**
   * 从拖拽的 File 解析本机绝对路径。
   *
   * 只有壳层知道 Electron 的 filePath 桥；积木不得直接读 window.filePath。
   * 直接渲染积木（无壳层）时可能缺省，调用方应退化为「无法读取路径」。
   */
  filePathForDroppedFile?: (file: File) => string
  /**
   * 开关「编辑页文件拖放捕获」：由壳层转调 preload 隔离世界的捕获监听
   * （拖放时直接对原生 File 调 webUtils.getPathForFile，再经 player:drop 回投）。
   * 缺省（旧 preload / 无壳层）时页面退回主世界 DOM drop 兜底。
   */
  setEditDropCapture?: (enabled: boolean) => void
}

/** 定义来源：编译期发现的内置积木，或运行期加载的插件。 */
export type FeatureSource = 'feature' | 'plugin'

/** 插件页面由壳层注入的上下文：调用自身主进程 handler，无需直接依赖全局名。 */
export interface FeaturePluginContext {
  id: string
  revision: string
  invoke(op: string, args?: unknown): Promise<PluginInvokeResult>
}

/** 壳层对外暴露的页面元数据；不包含渲染实现与服务细节。 */
export interface FeaturePageInfo {
  id: string
  title: string
  navLabel: string
  icon: string
  order: number
  section: NavSection
  source: FeatureSource
  showInNav: boolean
  defaultPage: boolean
  description?: string
  /** 本积木作为宿主页内嵌板块的注册信息；非 panel 积木缺省。 */
  panel?: FeaturePanelInfo
}

/** 所有积木页面统一接收的 props。 */
export interface FeaturePageProps {
  /** 当前页是否处于激活状态；非激活页仍保持挂载以保留状态。 */
  active: boolean
  /** preload 暴露的 IPC 白名单能力，积木应经自己的 api.ts 再包一层。 */
  api: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  /** App 注入的壳层状态；直接渲染积木（测试 / 兼容入口）时可缺省。 */
  shell?: FeatureShellContext | null
  /** 运行期插件页面专属上下文；内置积木缺省。 */
  plugin?: FeaturePluginContext
}

/** 导航项（由注册表从积木与旧页面共同生成）。 */
export interface FeatureNavItem {
  id: string
  label: string
  icon: string
  order: number
  section: NavSection
}

/** 一块已注册页面的定义：内置积木来自编译期发现，插件来自运行时注册表。 */
export interface FeaturePageDefinition {
  source: FeatureSource
  /** 页面版本：内置固定 builtin/version，插件为 plugin-manager 生成的 revision。 */
  revision: string
  id: string
  title: string
  navLabel: string
  icon: string
  order: number
  section: NavSection
  showInNav: boolean
  defaultPage: boolean
  manifest: FeatureManifest
  loadPage: () => Promise<FeaturePageComponent>
}

/** 页面定义别名：当前注册表只承载积木页面。 */
export type PageDefinition = FeaturePageDefinition
