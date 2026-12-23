
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type { ComponentProps, MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import { ConfigProvider } from './store/config'
import { Btn, Modal, ToastProvider } from './ui/primitives'
import { Icon } from './ui/Icon'
import {
  FeaturePageHost,
  buildNavigation,
  confirmCloseGuard,
  createFeatureEvents,
  dismissCloseGuard,
  findPageDefinition,
  getCloseGuardSnapshot,
  getInitialPageId,
  getPageDefinitions,
  listPanels,
  listRegisteredPages,
  resolvePageId,
  subscribe,
  subscribeCloseGuard,
  useFeatureConfig
} from './app/index'
import type { FeatureNavItem, FeatureShellContext, PageDefinition } from './app/index'
import type { ThemeMode } from '../../shared/contracts/common'
import type { UiConfig } from '../../shared/contracts/settings'
import { SnapLayouts } from './ui/SnapLayouts'
import appIcon from './assets/app-icon.png'

/** FeaturePageHost 的 props；panel 元素按同一签名注入。 */
type PanelHostProps = ComponentProps<typeof FeaturePageHost>

/** 应用版本：构建期由 electron.vite.config.ts 从 package.json 注入，不再手写。 */
const APP_VERSION = __APP_VERSION__

/** 页面 → 背景配置字段（未单独设置时回落到全局背景）。 */
const PAGE_BG_KEY = {
  download: 'bgVideo',
  library: 'bgLibrary',
  subtitle: 'bgSubtitle',
  edit: 'bgEdit',
  pipeline: 'bgPipeline',
  settings: 'bgSettings'
} as const

/** 顶部导航里的分组分隔线（基线：实时字幕与字幕处理之间有一条 1px 分隔线）。 */
const NAV_SEPARATOR_BEFORE: ReadonlySet<string> = new Set(['subtitle'])

/** 顶栏里这些元素自己吃鼠标：命中它们时不做拖动 / 双击最大化。 */
const TITLEBAR_INTERACTIVE = 'button, a, input, select, textarea, [data-no-drag]'

/** 按住后位移超过这个像素才算拖动，避免单击 / 双击被误判成拖窗。 */
const TITLEBAR_DRAG_THRESHOLD = 4

function isTitlebarInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TITLEBAR_INTERACTIVE) !== null
}

// 开发期兜底：编辑页有未保存改动时，beforeunload 会拦下窗口关闭；Vite 改文件触发的
// 整页刷新同样走 beforeunload——不临时放行，页面就会停在旧代码上（改了 feature.json
// 却看不到新字段）。放行只持续 1s：若这次重载实际没有发生，关闭守卫照常恢复。
if (import.meta.hot) {
  import.meta.hot.on('vite:beforeFullReload', () => {
    window.__playerCloseBypass = true
    window.setTimeout(() => {
      window.__playerCloseBypass = false
    }, 1000)
  })
}

/**
 * 顶栏手势：拖动 + 双击最大化。
 *
 * 为什么不用 CSS 的 `-webkit-app-region: drag`：拖拽区会被 Chromium 当非客户区
 * （命中测试返回 HTCAPTION），整个顶栏的指针事件被系统拿走，渲染层收不到 dblclick；
 * 而透明窗口又被 Electron 摘掉 WS_MAXIMIZEBOX，系统那条双击最大化本来就是关的。
 * 所以这里自己采集位移，交给主进程进系统移动循环（拖动 / 贴边手感与原生一致），
 * 双击则在渲染层直接走 win:toggle-maximize。
 */
function useTitlebarGesture(): {
  onMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void
  onDoubleClick: (event: ReactMouseEvent<HTMLDivElement>) => void
} {
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  // 拖动过的手势会置位：紧接着系统可能仍按 clickCount=2 派发 dblclick，这里压掉一次。
  const suppressDoubleClick = useRef(false)

  useEffect(() => {
    const onMove = (event: MouseEvent): void => {
      const state = press.current
      if (!state || state.moved) return
      const dx = Math.abs(event.clientX - state.x)
      const dy = Math.abs(event.clientY - state.y)
      if (dx < TITLEBAR_DRAG_THRESHOLD && dy < TITLEBAR_DRAG_THRESHOLD) return
      state.moved = true
      suppressDoubleClick.current = true
      window.winControls?.startSystemMove()
    }
    const onUp = (): void => {
      // 干净的单击（没位移）才解除抑制：这样「点一下再拖」不会被当成双击。
      if (press.current && !press.current.moved) suppressDoubleClick.current = false
      press.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
    }
  }, [])

  const onMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || isTitlebarInteractive(event.target)) return
    press.current = { x: event.clientX, y: event.clientY, moved: false }
  }, [])

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    if (isTitlebarInteractive(event.target)) return
    if (suppressDoubleClick.current) {
      suppressDoubleClick.current = false
      return
    }
    window.winControls?.toggleMaximize()
  }, [])

  return { onMouseDown, onDoubleClick }
}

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
  // 内置积木 + 运行时插件合并后的不可变快照；插件热插拔时自动触发重渲染。
  const definitions = useSyncExternalStore(subscribe, getPageDefinitions, getPageDefinitions)
  const initialPageId = useMemo(() => getInitialPageId(definitions), [])
  const [page, setPage] = useState<string>(() => resolvePageId(initialPageId, definitions))
  const [mountedPages, setMountedPages] = useState<string[]>(() =>
    findPageDefinition(initialPageId, definitions) ? [initialPageId] : []
  )
  const [resolvedTheme, setResolvedTheme] = useState<ThemeMode>('light')
  const [maximized, setMaximized] = useState(false)
  const [snapOpen, setSnapOpen] = useState(false)
  const snapTimer = useRef<number | null>(null)

  const featureConfig = useFeatureConfig()
  const titlebarGesture = useTitlebarGesture()
  const featureEvents = useMemo(() => createFeatureEvents(), [])
  const navigation = useMemo(() => buildNavigation(definitions), [definitions])
  // 主题 / 主题色 / 缩放现在以 config.json 的 ui 分区为唯一真源：
  // 设置页写回后这里自动跟随，重启后仍保留；本地不再另存一份 state。
  const uiConfig = featureConfig.values.ui
  const appearance = featureConfig.values.appearance
  const themeMode = uiConfig.themeMode
  const accent = uiConfig.accent
  const scale = uiConfig.scale
  const saveUi = useCallback(
    (patch: Partial<typeof uiConfig>): void => {
      void featureConfig.save({ ui: patch })
    },
    [featureConfig]
  )
  // 页面跳转只接受注册表里存在的 id；积木经 shell.navigate 使用，不直接 setPage。
  const navigate = useCallback(
    (id: string): boolean => {
      if (!findPageDefinition(id, definitions)) return false
      setPage(id)
      return true
    },
    [definitions]
  )
  // 拖拽路径只由壳层解析：积木拿到的是函数，不直接接触 window.filePath。
  const filePathForDroppedFile = useCallback((file: File): string => {
    const fromBridge = window.filePath?.forFile(file) || ''
    const fallback = (file as File & { path?: string }).path || ''
    return fromBridge || fallback
  }, [])
  // 编辑页拖放捕获由 preload 隔离世界接管（原生 File 直接取路径）。
  const setEditDropCapture = useCallback((enabled: boolean): void => {
    window.filePath?.setEditDropCapture?.(enabled)
  }, [])
  // 主题 / 主题色属于壳层运行态；统一打包后同时给旧页面与积木页注入。
  const panelElements = useRef(
    new Map<string, { element: ReactElement; props: PanelHostProps }>()
  )
  const shellContext = useMemo<FeatureShellContext>(() => {
    const context: FeatureShellContext = {
      themeMode,
      onThemeMode: (mode) => saveUi({ themeMode: mode }),
      accent,
      onAccent: (color) => saveUi({ accent: color }),
      listPages: () => listRegisteredPages(definitions),
      navigate,
      listPanels: (host) => listPanels(host, definitions),
      mountPanel: (host, slot) => {
        const info = listPanels(host, definitions).find((item) => item.slot === slot)
        if (!info) return null
        const definition = findPageDefinition(info.featureId, definitions)
        if (!definition) return null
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
        // definition / active / shell 变化时才重建元素（页面保持挂载、只切 active）。
        const cached = panelElements.current.get(slotKey)
        if (
          cached &&
          cached.props.definition === props.definition &&
          cached.props.active === props.active &&
          cached.props.api === props.api &&
          cached.props.config === props.config &&
          cached.props.events === props.events &&
          cached.props.shell === props.shell
        ) {
          return cached.element
        }
        const element: ReactElement = (
          <FeaturePageHost
            key={`${definition.id}:${definition.revision}`}
            {...props}
          />
        )
        panelElements.current.set(slotKey, { element, props })
        return element
      },
      filePathForDroppedFile,
      // 只在 preload 真提供捕获能力时才注入：旧 preload 下页面据此自动退回 DOM drop 兜底。
      ...(typeof window.filePath?.setEditDropCapture === 'function' ? { setEditDropCapture } : {})
    }
    return context
  }, [definitions, page, themeMode, accent, navigate, filePathForDroppedFile, setEditDropCapture, featureConfig, featureEvents])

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

  // 界面缩放：auto 表示沿用系统 DPI（不额外缩放），其余按百分比放大根节点。
  // Round15：缩放改由 #root 的 --user-scale 承担（宽高先折算再 zoom），
  // 不能再把 zoom 挂在 <html> 上，否则 100vw/100vh 会随缩放溢出窗口。
  useEffect(() => {
    const percent = scale === 'auto' ? 100 : Number(scale)
    const factor = Number.isFinite(percent) && percent > 0 ? Math.min(2, Math.max(0.5, percent / 100)) : 1
    document.documentElement.style.setProperty('--user-scale', String(factor))
  }, [scale])

  // 界面美化：当前页背景图（专属优先，回落全局）+ 遮罩 + 卡片不透明度 + 模糊。
  const bgPath = useMemo(() => {
    const key = PAGE_BG_KEY[page as keyof typeof PAGE_BG_KEY]
    const specific = key ? String(appearance[key] ?? '') : ''
    return (specific || appearance.bgGlobal || '').trim()
  }, [page, appearance])
  const [bgUrl, setBgUrl] = useState('')

  useEffect(() => {
    let alive = true
    if (!bgPath) {
      setBgUrl('')
      return () => {
        alive = false
      }
    }
    const bridge = window.appearance
    if (!bridge) {
      setBgUrl('')
      return () => {
        alive = false
      }
    }
    void bridge
      .readImage(bgPath)
      .then((result) => {
        if (!alive) return
        setBgUrl(result.ok && result.dataUrl ? result.dataUrl : '')
      })
      .catch(() => {
        if (alive) setBgUrl('')
      })
    return () => {
      alive = false
    }
  }, [bgPath])

  useEffect(() => {
    const root = document.documentElement
    const alpha = Math.min(100, Math.max(0, appearance.cardOpacity)) / 100
    const base = resolvedTheme === 'dark' ? '32, 35, 40' : '255, 255, 255'
    const hover = resolvedTheme === 'dark' ? '38, 42, 48' : '247, 249, 250'
    const pressed = resolvedTheme === 'dark' ? '27, 30, 34' : '239, 242, 244'
    root.style.setProperty('--card', `rgba(${base}, ${alpha})`)
    root.style.setProperty('--card-hover', `rgba(${hover}, ${alpha})`)
    root.style.setProperty('--card-pressed', `rgba(${pressed}, ${alpha})`)
  }, [appearance.cardOpacity, resolvedTheme])

  useEffect(() => {
    const controls = window.winControls
    if (!controls) return
    return controls.onMaximizedChange(setMaximized)
  }, [])

  useEffect(() => {
    if (!page) return
    setMountedPages((ids) => (ids.includes(page) ? ids : [...ids, page]))
  }, [page])

  // 插件被拔出 / 卸载后，把已不存在的页面从挂载列表剔除，避免残留组件实例。
  useEffect(() => {
    setMountedPages((ids) => {
      const next = ids.filter((id) => findPageDefinition(id, definitions) !== undefined)
      return next.length === ids.length ? ids : next
    })
  }, [definitions])

  // 当前正在看的页面被拔出：自动回退到默认页 / 第一个可用页。
  useEffect(() => {
    if (page && !findPageDefinition(page, definitions)) {
      setPage(resolvePageId(page, definitions))
    }
  }, [page, definitions])

  // 离开编辑页兜底收起原生播放子窗：mpv 是 daemon 进程建的原生 `WS_CHILD`，
  // 不随 React 卸载消失，只能靠零矩形让它隐藏。编辑页内部的 usePlayerRect 已经
  // 覆盖 active 变化与卸载两条路径，这里再兜一层——页面切换过程中任何一次漏发
  // 都会表现为「停在首页，中间浮着一块视频画面压在内容上」。
  useEffect(() => {
    if (page === 'edit') return
    window.playerControls?.playerRect?.({ x: 0, y: 0, w: 0, h: 0, dpr: 1 })
  }, [page])

  const renderPage = (definition: PageDefinition) => {
    if (!mountedPages.includes(definition.id)) return null

    return (
      <FeaturePageHost
        key={`${definition.id}:${definition.revision}`}
        definition={definition}
        active={page === definition.id}
        api={window.api}
        config={featureConfig}
        events={featureEvents}
        shell={shellContext}
      />
    )
  }

  const currentLabel = findPageDefinition(page, definitions)?.navLabel ?? '首页'
  const themeLabel = resolvedTheme === 'dark' ? '深色' : '浅色'

  const clearSnapTimer = (): void => {
    if (snapTimer.current !== null) {
      window.clearTimeout(snapTimer.current)
      snapTimer.current = null
    }
  }
  const openSnapLater = (): void => {
    clearSnapTimer()
    snapTimer.current = window.setTimeout(() => setSnapOpen(true), 450)
  }
  const closeSnap = (): void => {
    clearSnapTimer()
    setSnapOpen(false)
  }

  useEffect(() => clearSnapTimer, [])

  useEffect(() => {
    if (!snapOpen) return
    const onBlur = (): void => closeSnap()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeSnap()
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [snapOpen])

  return (
    <div className="app-frame">
      <div
        className="shell-top"
        onMouseDown={titlebarGesture.onMouseDown}
        onDoubleClick={titlebarGesture.onDoubleClick}
      >
        <div className="top-left">
          <button
            type="button"
            className="nav-home"
            title="回到首页"
            aria-label="回到首页"
            onClick={() => navigate('home')}
          >
            <Icon name="home" size={16} />
          </button>
          <img className="app-logo" src={appIcon} alt="视频工具箱" />
        </div>

        <header className="shell-topbar">
          <div className="shell-crumb">视频工具箱 / {currentLabel}</div>
        </header>

        <div className="win-buttons" data-no-drag onMouseLeave={closeSnap}>
          <button
            type="button"
            className="win-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => {
              closeSnap()
              window.winControls?.minimize()
            }}
          >
            <Icon name="winMin" size={12} />
          </button>
          <button
            type="button"
            className="win-btn"
            title={maximized ? '还原' : '最大化'}
            aria-label={maximized ? '还原' : '最大化'}
            onMouseEnter={openSnapLater}
            onClick={() => {
              closeSnap()
              window.winControls?.toggleMaximize()
            }}
          >
            <Icon name={maximized ? 'winRestore' : 'winMax'} size={12} />
          </button>
          <button
            type="button"
            className="win-btn win-close"
            title="关闭"
            aria-label="关闭"
            onClick={() => window.winControls?.close()}
          >
            <Icon name="winClose" size={12} />
          </button>
          {snapOpen ? (
            <SnapLayouts
              onPick={(zone) => {
                closeSnap()
                window.winControls?.snapTo(zone)
              }}
            />
          ) : null}
        </div>
      </div>

      <nav className="nav">
        <div className="nav-list">
          {navigation.top.map((item) => (
            <Fragment key={item.id}>
              {NAV_SEPARATOR_BEFORE.has(item.id) ? <div className="nav-sep" /> : null}
              <NavButton item={item} active={page === item.id} onSelect={navigate} />
            </Fragment>
          ))}
        </div>

        {navigation.bottom.length > 0 ? (
          <div className="nav-list nav-bottom">
            {navigation.bottom.map((item) => (
              <NavButton
                key={item.id}
                item={item}
                active={page === item.id}
                onSelect={navigate}
              />
            ))}
          </div>
        ) : null}
      </nav>

      <div className="main-col">
        <main className="content-host">
          <div
            className={`page-backdrop${appearance.bgBlur ? ' is-blur' : ''}`}
            data-page={page}
            style={bgUrl ? { backgroundImage: `url("${bgUrl}")` } : undefined}
            aria-hidden
          />
          <div
            className="page-mask"
            style={{ opacity: Math.min(100, Math.max(0, appearance.bgMask)) / 100 }}
            aria-hidden
          />
          {definitions.length === 0 ? (
            <section className="page active">
              <div className="page-head">
                <div className="page-title">没有可用页面</div>
                <div className="page-caption">
                  注册表为空：请检查 features/&lt;id&gt;/feature.json 或 plugins/&lt;id&gt;/feature.json。
                </div>
              </div>
            </section>
          ) : (
            definitions.map((definition) => (
              <Fragment key={definition.id}>{renderPage(definition)}</Fragment>
            ))
          )}
        </main>
      </div>

      <footer className="statusbar">
        <span>本地模式</span>
        <span>主题 {themeLabel}</span>
        <span>配置 本机</span>
        <span className="sb-grow" />
        <span>
          v{APP_VERSION} · 本地模式
        </span>
      </footer>

      <CloseGuardDialog />
    </div>
  )
}

/**
 * 关窗确认框：挂在壳层而不是编辑页里。
 * 编辑页切走后是 display:none，弹在页内的确认框会看不见，表现为「点 × 关不掉」。
 */
function CloseGuardDialog() {
  const request = useSyncExternalStore(subscribeCloseGuard, getCloseGuardSnapshot, getCloseGuardSnapshot)
  return (
    <Modal
      open={request !== null}
      title="有未保存的改动"
      onClose={dismissCloseGuard}
      footer={
        <>
          <Btn onClick={dismissCloseGuard}>取消</Btn>
          <Btn primary onClick={confirmCloseGuard}>
            放弃改动
          </Btn>
        </>
      }
    >
      <p className="field-note">{request?.label ?? ''}，确定要放弃吗？此操作不可撤销。</p>
    </Modal>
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
      <span className="ni-icon"><Icon name={item.icon} size={16} /></span>
      <span className="ni-label">{item.label}</span>
    </button>
  )
}
