/**
 * 首页积木入口（默认导出即被注册表发现）。
 *
 * 装配原则：
 * - 快捷入口只读 shell.listPages()，跳转只走 shell.navigate(id)，不 import 兄弟页面；
 * - 三个服务端口只经 ./api.ts 调用，页面不碰 preload 方法名与桥对象；
 * - status 与 info 的真实返回（含失败 / 取消 / 空）都落到对应卡片；
 * - 服务不可用时只降级本页，导航与其他页面不受影响。
 */
import { useEffect, useMemo, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { createHomeApi } from './api'
import type {
  HomePickResult,
  HomeProbeResult,
  HomeServiceAvailability,
  HomeServiceKey,
  HomeStatusReport
} from './types'
import { StatusProbeCard } from './components/StatusProbeCard'
import { QuickLaunchCard } from './components/QuickLaunchCard'
import { MediaProbeCard } from './components/MediaProbeCard'
import type { MediaPhase } from './components/MediaProbeCard'
import { ServiceRoutingCard } from './components/ServiceRoutingCard'
import './styles/home.css'

export function HomePage({ active, api, shell = null }: FeaturePageProps) {
  const homeApi = useMemo(() => createHomeApi(api), [api])
  const availability = useMemo(() => homeApi.availability(), [homeApi])
  const pages = useMemo(() => (shell ? shell.listPages() : null), [shell])

  const [statusReport, setStatusReport] = useState<HomeStatusReport | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [statusNonce, setStatusNonce] = useState(0)

  const [pickResult, setPickResult] = useState<HomePickResult | null>(null)
  const [probeResult, setProbeResult] = useState<HomeProbeResult | null>(null)
  const [mediaPhase, setMediaPhase] = useState<MediaPhase>('idle')

  /** 首次进入与“重新探测”都走真实 status()，不读本地假快照。 */
  useEffect(() => {
    let alive = true
    setStatusLoading(true)

    void (async () => {
      try {
        const report = await homeApi.status()
        if (!alive) return
        setStatusReport(report)
      } catch (error) {
        if (!alive) return
        const message = error instanceof Error ? error.message : String(error)
        setStatusReport({
          level: 'failed',
          transport: 'status.get',
          summary: `status.get 执行失败：${message}`,
          checks: [],
          fetchedAt: new Date().toISOString()
        })
      } finally {
        if (alive) setStatusLoading(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [homeApi, statusNonce])

  const routeOf = (key: HomeServiceKey): HomeServiceAvailability | undefined =>
    availability.find((item) => item.key === key)

  const refreshStatus = (): void => setStatusNonce((value) => value + 1)

  /** dialog.pickMedia → info.probe；每一步的真实结果原样落到状态。 */
  const pickAndProbe = async (): Promise<void> => {
    if (mediaPhase !== 'idle') return
    const dialog = routeOf('dialog')
    if (!dialog || dialog.state !== 'ready') return

    setMediaPhase('picking')
    setPickResult(null)
    setProbeResult(null)

    try {
      const picked = await homeApi.pickMedia()
      setPickResult(picked)
      if (picked.state !== 'picked') {
        setMediaPhase('idle')
        return
      }

      setMediaPhase('probing')
      const probed = await homeApi.probe(picked.file.path)
      setProbeResult(probed)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setPickResult({ state: 'failed', reason: message, transport: 'home/api' })
    } finally {
      setMediaPhase('idle')
    }
  }

  return (
    <section className={`page home-page${active ? ' active' : ''}`} id="page-home" data-feature="home">
      <div className="home-head">
        <div className="home-head-main">
          <div className="page-title">首页</div>
          <div className="page-caption">
            注册表驱动入口：页面先被发现，服务再被探测；缺服务只降级本页，不阻塞其他导航。
          </div>
        </div>
        <div className="home-head-mark" aria-hidden="true">
          <span className="home-mark-line" />
          <span className="home-mark-text">HOME / REGISTRY</span>
        </div>
      </div>

      <div className="home-scroll">
        <div className="home-grid">
          <StatusProbeCard
            pages={pages}
            report={statusReport}
            loading={statusLoading}
            route={routeOf('status')}
            onRefresh={refreshStatus}
          />
          <QuickLaunchCard pages={pages} navigate={shell?.navigate ?? null} />
          <MediaProbeCard
            phase={mediaPhase}
            pick={pickResult}
            probe={probeResult}
            pickRoute={routeOf('dialog')}
            infoRoute={routeOf('info')}
            onPick={() => void pickAndProbe()}
          />
          <ServiceRoutingCard routes={homeApi.routes} availability={availability} />
        </div>
      </div>
    </section>
  )
}

export default HomePage
