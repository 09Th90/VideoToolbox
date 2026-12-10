// @version 4.22.5

/**
 * 积木页面的挂载点：懒加载 + 加载态 + 错误边界。
 * 单块积木加载或渲染失败时只影响自己的页面区域，不会拖垮整个壳层。
 *
 * 2026-12-10：动态 import 失败会把积木永久钉在错误页——React.lazy 会缓存
 * rejected promise，Vite dev server 闪断/重启一次后，即使资源已恢复，页面也
 * 不会再次请求。现在：加载失败自动退避重试 3 次；仍失败则丢弃该积木的 lazy
 * 缓存，错误页给出「重新加载」，切回该页时也会自动再试一次。
 */
import { Component, Suspense, lazy, useMemo, useState } from 'react'
import type { ErrorInfo, LazyExoticComponent, ReactNode } from 'react'
import type {
  FeatureConfigApi,
  FeatureEventsApi,
  FeaturePageComponent,
  FeaturePageDefinition,
  FeatureShellContext
} from './feature-types'
import type { SubtitleApi } from '../../../shared/types'

const lazyPages = new Map<string, LazyExoticComponent<FeaturePageComponent>>()

/** 首次立即尝试；失败后 400ms、1200ms 各再试一次，覆盖 dev server 瞬时重启。 */
const LOAD_RETRY_DELAYS_MS = [0, 400, 1200]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

async function loadWithRetry(load: () => Promise<FeaturePageComponent>): Promise<FeaturePageComponent> {
  let lastError: unknown
  for (let attempt = 0; attempt < LOAD_RETRY_DELAYS_MS.length; attempt += 1) {
    const delay = LOAD_RETRY_DELAYS_MS[attempt]
    if (delay > 0) await sleep(delay)
    try {
      return await load()
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

function getLazyPage(definition: FeaturePageDefinition): LazyExoticComponent<FeaturePageComponent> {
  const cached = lazyPages.get(definition.id)
  if (cached) return cached

  const created = lazy(async () => {
    try {
      return { default: await loadWithRetry(definition.loadPage) }
    } catch (error) {
      // 失败不留在缓存里：下次挂载 / 切回该页会重新发起 import。
      lazyPages.delete(definition.id)
      throw error
    }
  })
  lazyPages.set(definition.id, created)
  return created
}

/** 手动重试前丢弃缓存，保证拿到的是新的 lazy（而不是同一个 rejected promise）。 */
function forgetLazyPage(featureId: string): void {
  lazyPages.delete(featureId)
}

function describeLoadError(error: Error): string {
  if (/Failed to fetch dynamically imported module|Importing a module script failed/i.test(error.message)) {
    return '积木资源加载失败（开发服务器可能刚重启）。点「重新加载」再试一次。'
  }
  return error.message
}

function FeatureNotice({
  title,
  caption,
  active,
  action
}: {
  title: string
  caption: string
  active: boolean
  action?: ReactNode
}) {
  return (
    <section className={`page${active ? ' active' : ''}`}>
      <div className="page-head">
        <div className="page-title">{title}</div>
        <div className="page-caption">{caption}</div>
        {action ? <div className="page-action">{action}</div> : null}
      </div>
    </section>
  )
}

class FeatureErrorBoundary extends Component<
  {
    definition: FeaturePageDefinition
    active: boolean
    resetKey: number
    onRetry: () => void
    children: ReactNode
  },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[feature:${this.props.definition.id}] 渲染失败`, error, info.componentStack)
  }

  componentDidUpdate(prevProps: {
    definition: FeaturePageDefinition
    active: boolean
    resetKey: number
  }): void {
    if (prevProps.definition.id !== this.props.definition.id && this.state.error) {
      this.setState({ error: null })
      return
    }
    // 重试按钮 / 切回该页都会推进 resetKey，先清掉错误再重新挂载 lazy。
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
      return
    }
    // 用户切走再切回来时自动再试一次，不用重启整个应用。
    if (!prevProps.active && this.props.active && this.state.error) {
      this.props.onRetry()
    }
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <FeatureNotice
          title={this.props.definition.title}
          caption={`积木运行失败：${describeLoadError(this.state.error)}`}
          active={this.props.active}
          action={
            <button type="button" className="btn btn-sm" onClick={this.props.onRetry}>
              重新加载
            </button>
          }
        />
      )
    }
    return this.props.children
  }
}

export function FeaturePageHost({
  definition,
  active,
  api,
  config,
  events,
  shell
}: {
  definition: FeaturePageDefinition
  active: boolean
  api: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  shell?: FeatureShellContext | null
}) {
  const [reloadKey, setReloadKey] = useState(0)
  // reloadKey 只用来在清缓存后重建 lazy；getLazyPage 内部仍按 id 复用正常实例。
  const Page = useMemo(() => getLazyPage(definition), [definition, reloadKey])

  const retry = (): void => {
    forgetLazyPage(definition.id)
    setReloadKey((value) => value + 1)
  }

  return (
    <FeatureErrorBoundary
      definition={definition}
      active={active}
      resetKey={reloadKey}
      onRetry={retry}
    >
      <Suspense
        fallback={
          <FeatureNotice title={definition.title} caption="积木加载中…" active={active} />
        }
      >
        <Page active={active} api={api} config={config} events={events} shell={shell} />
      </Suspense>
    </FeatureErrorBoundary>
  )
}
