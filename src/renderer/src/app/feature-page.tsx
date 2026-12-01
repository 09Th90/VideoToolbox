/**
 * 积木页面的挂载点：懒加载 + 加载态 + 错误边界。
 * 单块积木加载或渲染失败时只影响自己的页面区域，不会拖垮整个壳层。
 */
import { Component, Suspense, lazy } from 'react'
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

function getLazyPage(definition: FeaturePageDefinition): LazyExoticComponent<FeaturePageComponent> {
  const cached = lazyPages.get(definition.id)
  if (cached) return cached

  const created = lazy(async () => ({ default: await definition.loadPage() }))
  lazyPages.set(definition.id, created)
  return created
}

function FeatureNotice({
  title,
  caption,
  active
}: {
  title: string
  caption: string
  active: boolean
}) {
  return (
    <section className={`page${active ? ' active' : ''}`}>
      <div className="page-head">
        <div className="page-title">{title}</div>
        <div className="page-caption">{caption}</div>
      </div>
    </section>
  )
}

class FeatureErrorBoundary extends Component<
  { definition: FeaturePageDefinition; active: boolean; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[feature:${this.props.definition.id}] 渲染失败`, error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <FeatureNotice
          title={this.props.definition.title}
          caption={`积木运行失败：${this.state.error.message}`}
          active={this.props.active}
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
  const Page = getLazyPage(definition)

  return (
    <FeatureErrorBoundary definition={definition} active={active}>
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
