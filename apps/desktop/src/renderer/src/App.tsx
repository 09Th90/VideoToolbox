import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { ConfigProvider } from './store/config'
import { ToastProvider } from './ui/primitives'
import { Icon } from './ui/Icon'
import {
  FeaturePageHost,
  PAGE_DEFINITIONS,
  buildNavigation,
  createFeatureEvents,
  findPageDefinition,
  getInitialPageId,
  listPanels,
  listRegisteredPages,
  resolvePageId,
  useFeatureConfig
} from './app/index'
import type { FeatureNavItem, FeatureShellContext, PageDefinition } from './app/index'
import type { ThemeMode } from '../../shared/types'

/** FeaturePageHost 的 props；panel 元素按同一签名注入。 */
type PanelHostProps = ComponentProps<typeof FeaturePageHost>

export default function App() {
  return (
    <ConfigProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </ConfigProvider>
  )
}

function Shell() {
  const initialPageId = useMemo(() => getInitialPageId(), [])
  const [page, setPage] = useState<string>(() => resolvePageId(initialPageId))
  const [mountedPages, setMountedPages] = useState<string[]>(() =>
    findPageDefinition(initialPageId) ? [initialPageId] : []
  )
  const [collapsed, setCollapsed] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode | 'system'>('dark')
  const [resolvedTheme, setResolvedTheme] = useState<ThemeMode>('dark')
  const [accent, setAccent] = useState('#45c877')
  const [maximized, setMaximized] = useState(false)

  const featureConfig = useFeatureConfig()
  const featureEvents = useMemo(() => createFeatureEvents(), [])
  const navigation = useMemo(() => buildNavigation(), [])
  // 页面跳转只接受注册表里存在的 id；积木经 shell.navigate 使用，不直接 setPage。
  const navigate = useCallback((id: string): boolean => {
    if (!findPageDefinition(id)) return false
    setPage(id)
    return true
  }, [])
  // 拖拽路径只由壳层解析：积木拿到的是函数，不直接接触 window.filePath。
  const filePathForDroppedFile = useCallback((file: File): string => {
    const fromBridge = window.filePath?.forFile(file) || ''
    const fallback = (file as File & { path?: string }).path || ''
    return fromBridge || fallback
  }, [])
  // 主题 / 主题色属于壳层运行态；统一打包后同时给旧页面与积木页注入。
  // listPages 只暴露注册表元数据，避免首页 import 兄弟页面。
  // listPanels / mountPanel 服务宿主页的 panel 装配；mountPanel 需要当前页判断宿主激活状态，
  // 因此 page / featureConfig / featureEvents 也进入依赖。
  const panelElements = useRef(
    new Map<string, { element: ReactElement; props: PanelHostProps }>()
  )
  const shellContext = useMemo<FeatureShellContext>(() => {
    const context: FeatureShellContext = {
      themeMode,
      onThemeMode: setThemeMode,
      accent,
      onAccent: setAccent,
      listPages: () => listRegisteredPages(),
      navigate,
      listPanels: (host) => listPanels(host),
      mountPanel: (host, slot) => {
        const info = listPanels(host).find((item) => item.slot === slot)
        if (!info) return null
        const definition = findPageDefinition(info.featureId)
        if (!definition || definition.source !== 'feature') return null
        const slotKey = `${info.host}:${info.slot}`
        const props: PanelHostProps = {
          definition,
          active: page === host,
          api: window.api,
          config: featureConfig,
          events: featureEvents,
          shell: context
        }
        // 同一 slot 复用同一元素：注入的 props 未变时重复调用返回缓存，
        // active / shell 变化时才重建元素（页面保持挂载、只切 active）。
        const cached = panelElements.current.get(slotKey)
        if (
          cached &&
          cached.props.active === props.active &&
          cached.props.api === props.api &&
          cached.props.config === props.config &&
          cached.props.events === props.events &&
          cached.props.shell === props.shell
        ) {
          return cached.element
        }
        const element: ReactElement = <FeaturePageHost {...props} />
        panelElements.current.set(slotKey, { element, props })
        return element
      },
      filePathForDroppedFile
    }
    return context
  }, [page, themeMode, accent, navigate, filePathForDroppedFile, featureConfig, featureEvents])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const apply = (): void => {
      setResolvedTheme(themeMode === 'system' ? (media.matches ? 'light' : 'dark') : themeMode)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [themeMode])

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    document.documentElement.style.setProperty('--accent', accent)
  }, [accent])

  useEffect(() => {
    const controls = window.winControls
    if (!controls) return
    return controls.onMaximizedChange(setMaximized)
  }, [])

  useEffect(() => {
    if (!page) return
    setMountedPages((ids) => (ids.includes(page) ? ids : [...ids, page]))
  }, [page])

  useEffect(() => {
    if (page && !findPageDefinition(page)) setPage(resolvePageId(page))
  }, [page])

  const renderPage = (definition: PageDefinition) => {
    if (!mountedPages.includes(definition.id)) return null

    return (
      <FeaturePageHost
        definition={definition}
        active={page === definition.id}
        api={window.api}
        config={featureConfig}
        events={featureEvents}
        shell={shellContext}
      />
    )
  }

  return (
    <div className={`app-frame${collapsed ? ' collapsed' : ''}`}>
      <nav className="nav">
        <div className="nav-top">
          <button
            type="button"
            className="nav-hamburger"
            aria-label={collapsed ? '展开导航' : '收起导航'}
            onClick={() => setCollapsed((value) => !value)}
          >
            <Icon name="menu" size={18} />
          </button>
        </div>

        <div className="nav-list">
          {navigation.top.map((item) => (
            <NavButton
              key={item.id}
              item={item}
              active={page === item.id}
              onSelect={setPage}
            />
          ))}
        </div>

        {navigation.bottom.length > 0 ? (
          <>
            <div className="nav-sep" />
            <div className="nav-list nav-bottom">
              {navigation.bottom.map((item) => (
                <NavButton
                  key={item.id}
                  item={item}
                  active={page === item.id}
                  onSelect={setPage}
                />
              ))}
            </div>
          </>
        ) : null}
      </nav>

      <div className="main-col">
        <header className="titlebar">
          <div className="tb-title">视频工具箱 v1.15.4</div>
          <div className="win-buttons">
            <button
              type="button"
              className="win-btn"
              title="最小化"
              onClick={() => window.winControls?.minimize()}
            >
              <Icon name="winMin" size={12} />
            </button>
            <button
              type="button"
              className="win-btn"
              title={maximized ? '还原' : '最大化'}
              onClick={() => window.winControls?.toggleMaximize()}
            >
              <Icon name={maximized ? 'winRestore' : 'winMax'} size={12} />
            </button>
            <button
              type="button"
              className="win-btn win-close"
              title="关闭"
              onClick={() => window.winControls?.close()}
            >
              <Icon name="winClose" size={12} />
            </button>
          </div>
        </header>

        <main className="content-host">
          {PAGE_DEFINITIONS.length === 0 ? (
            <section className="page active">
              <div className="page-head">
                <div className="page-title">没有可用页面</div>
                <div className="page-caption">
                  注册表为空：请检查 features/&lt;id&gt;/feature.json。
                </div>
              </div>
            </section>
          ) : (
            PAGE_DEFINITIONS.map((definition) => (
              <Fragment key={definition.id}>{renderPage(definition)}</Fragment>
            ))
          )}
        </main>
      </div>
    </div>
  )
}

function NavButton({
  item,
  active,
  onSelect
}: {
  item: FeatureNavItem
  active: boolean
  onSelect: (id: string) => void
}) {
  return (
    <button
      type="button"
      className={`nav-item${active ? ' active' : ''}`}
      onClick={() => onSelect(item.id)}
      title={item.label}
    >
      <span className="ni-icon"><Icon name={item.icon} size={20} /></span>
      <span className="ni-label">{item.label}</span>
    </button>
  )
}
