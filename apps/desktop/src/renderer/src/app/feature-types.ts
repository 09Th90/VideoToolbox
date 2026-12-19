// @version 4.26.1

/**
 * 功能积木的公共类型。
 *
 * 这一层只描述「积木长什么样」和「页面拿到什么」，不包含任何发现逻辑，
 * 因此可以被 App、注册表、模板与各积木安全地共享。
 */
import type { ComponentType, ReactNode } from 'react'
import type {
  AppConfig,
  ConfigPatch,
  LogPayload,
  ProgressPayload,
  SubtitleApi
} from '../../../shared/types'

/** 导航分区：主区（页面列表上方）与底部区（流水线 / 设置一类）。 */
export type NavSection = 'top' | 'bottom'

/** feature.json 的 nav 字段（对象形态）。 */
export interface FeatureNavManifest {
  /** 是否出现在导航，默认 true。 */
  show?: boolean
  /** 归入哪个导航分区，默认 top。 */
  section?: NavSection
  /** 导航上显示的短标题，默认取 title。 */
  label?: string
}

/** feature.json 的 ui 字段。 */
export interface FeatureUiManifest {
  /** 页面入口，相对积木目录，默认 ./page.tsx。 */
  entry: string
  /** 建议的最小窗口宽度（供未来布局使用，当前不强制）。 */
  minWidth?: number
  /** 页面级说明。 */
  description?: string
}

/**
 * feature.json 的 panel 字段：把本积木声明为宿主页内嵌板块。
 *
 * 声明 panel 的积木仍完整注册，但不进导航；宿主页经 shell.listPanels / shell.mountPanel
 * 发现并挂载它，禁止兄弟积木之间互相 import。
 */
export interface FeaturePanelManifest {
  /** 宿主积木 id：必须存在于同一注册表，且不能等于自身 id。 */
  host: string
  /** 宿主页内的装配槽名；同一 host + slot 只允许一块积木。 */
  slot: string
  /** 同一宿主页内的装配顺序，越小越靠前。 */
  order: number
  /** 宿主页显示的板块标题；panel 页面自身不再渲染页面级标题。 */
  label: string
  /** 板块说明，可选。 */
  description?: string
}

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

/**
 * 服务依赖声明（对象形态）。
 *
 * 字符串写法 `"library.scan"` 会被清单解析器归一成 `{ id: 'library.scan' }`，
 * 因此积木代码只需要面对对象形态。`channel` 只用于说明宿主通道与服务路由表，
 * 渲染层不会直接 invoke 它。
 */
export interface FeatureServiceRequirement {
  /** 服务 id，形如 `status.get` / `info.probe` / `dialog.pickMedia`。 */
  id: string
  /** 宿主通道名，形如 `status:get`；仅作声明与展示。 */
  channel?: string
  /** 缺省实现时页面是否仍可降级使用；默认 true。 */
  optional?: boolean
  /** 一句话说明该服务在页面里的用途。 */
  purpose?: string
}

/** feature.json v1 的完整清单结构。 */
export interface FeatureManifest {
  $schema?: string
  /** 积木唯一标识，必须与目录名一致。 */
  id: string
  /** 页面标题。 */
  title: string
  version?: string
  description?: string
  nav: boolean | FeatureNavManifest
  /** 导航排序，越小越靠前。 */
  order: number
  /** Icon.tsx 中注册的图标名。 */
  icon: string
  /** 本积木依赖的服务（对象声明；字符串写法由解析器归一）。 */
  services: FeatureServiceRequirement[]
  /** 本积木读取 / 拥有的配置键（AppConfig 路径，如 dirs.download）。 */
  settings: string[]
  ui: FeatureUiManifest
  /** 宿主页内嵌板块声明；声明后 nav 必须隐藏，积木不进导航。 */
  panel?: FeaturePanelManifest
  /** 是否声明为注册表默认页；同一注册表内建议只写一个，冲突时按 order 取第一个。 */
  default?: boolean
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

/** 壳层对外暴露的页面元数据；不包含渲染实现与服务细节。 */
export interface FeaturePageInfo {
  id: string
  title: string
  navLabel: string
  icon: string
  order: number
  section: NavSection
  source: 'feature'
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
}

/** 导航项（由注册表从积木与旧页面共同生成）。 */
export interface FeatureNavItem {
  id: string
  label: string
  icon: string
  order: number
  section: NavSection
}

/** 一块新积木的注册信息。 */
export interface FeaturePageDefinition {
  source: 'feature'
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
