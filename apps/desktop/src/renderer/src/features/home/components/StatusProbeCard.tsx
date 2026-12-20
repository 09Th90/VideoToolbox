
/**
 * 模块注册探针：只展示注册表事实与 status.get 的检查结果。
 *
 * 刻意不写“N 个功能全部正常”：注册表只能证明页面被发现，
 * 不能证明每个功能的真实服务都已接线。
 */
import type { FeaturePageInfo } from '../../../app/feature-types'
import type { HomeServiceAvailability, HomeStatusLevel, HomeStatusReport } from '../types'
import { Btn } from '../../../ui/primitives'

const LEVEL_LABEL: Record<HomeStatusLevel, string> = {
  ok: '正常',
  partial: '部分可用',
  failed: '失败',
  unavailable: '未接线'
}

export function StatusProbeCard({
  pages,
  report,
  loading,
  route,
  onRefresh
}: {
  pages: FeaturePageInfo[] | null
  report: HomeStatusReport | null
  loading: boolean
  route: HomeServiceAvailability | undefined
  onRefresh: () => void
}) {
  const total = pages?.length
  const features = pages?.filter((page) => page.source === 'feature').length
  const plugins = pages?.filter((page) => page.source === 'plugin').length
  const visible = pages?.filter((page) => page.showInNav).length

  return (
    <section className="card home-card home-probe">
      <div className="home-card-head">
        <div>
          <div className="card-title">模块注册探针</div>
          <div className="card-caption">页面注册表 + status.get 的只读自检</div>
        </div>
        <Btn small icon="sync" onClick={onRefresh} disabled={loading}>
          {loading ? '探测中…' : '重新探测'}
        </Btn>
      </div>

      <div className="home-stat-grid">
        <Stat label="注册页面" value={total} />
        <Stat label="积木" value={features} />
        <Stat label="插件" value={plugins} />
        <Stat label="导航显示" value={visible} />
      </div>

      {pages === null ? (
        <div className="home-inline-warn">壳层未注入 listPages()，无法读取注册表快照。</div>
      ) : null}

      <div className="home-report-head">
        <span className={`home-badge ${statusTone(report, loading)}`}>
          {loading ? '探测中' : report ? LEVEL_LABEL[report.level] : '未探测'}
        </span>
        <span className="home-mono">status.get</span>
        <span className="home-dim home-ellipsis">{report?.transport ?? route?.transport ?? '—'}</span>
      </div>

      <div className="home-report-summary">
        {loading ? '正在执行 status.get…' : report?.summary ?? '尚未执行状态探针。'}
      </div>

      {report?.features ? (
        <div className="home-feature-line">
          <span className="home-mono">Python 功能模块</span>
          <span>
            {report.features.available}/{report.features.total} 在位
          </span>
          <span className="home-dim">（{report.features.probe}，仅模块存在性）</span>
        </div>
      ) : null}

      {report && report.checks.length > 0 ? (
        <ul className="home-check-list">
          {report.checks.map((check) => (
            <li key={check.id} className={`home-check ${check.state}`}>
              <span className="home-dot" />
              <span className="home-check-label">{check.label}</span>
              <span className="home-check-detail">{check.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {route?.state === 'unavailable' && route.reason ? (
        <div className="home-inline-warn">{route.reason}</div>
      ) : null}

      <div className="home-footnote">
        注册表只证明页面已被发现，不代表功能全部可用；本卡不汇总“全部正常”。
      </div>
    </section>
  )
}

function Stat({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="home-stat">
      <span className="home-stat-label">{label}</span>
      <b className="home-stat-value">{value === undefined ? '—' : value}</b>
    </div>
  )
}

function statusTone(report: HomeStatusReport | null, loading: boolean): string {
  if (loading) return 'partial'
  return report?.level ?? 'unavailable'
}
