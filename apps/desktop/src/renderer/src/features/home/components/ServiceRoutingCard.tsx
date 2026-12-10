// @version 4.22.5

/**
 * 服务路由表：把 feature.json 的对象声明摊开给用户看。
 *
 * 每行只说明「声明了什么端口、实际走哪条真实传输、是否可用」，
 * 不提供“一键修复”，也不把缺失服务伪装成可用。
 */
import type { HomeServiceAvailability, HomeServiceRoute } from '../types'

export function ServiceRoutingCard({
  routes,
  availability
}: {
  routes: readonly HomeServiceRoute[]
  availability: HomeServiceAvailability[]
}) {
  return (
    <section className="card home-card home-routes-card">
      <div className="home-card-head">
        <div>
          <div className="card-title">服务路由表</div>
          <div className="card-caption">feature.json 对象声明 → home/api.ts 的唯一出口</div>
        </div>
        <span className="home-count">{routes.length} 个端口</span>
      </div>

      <div className="home-route-list">
        {routes.map((route) => {
          const state = availability.find((item) => item.key === route.key)
          return (
            <div key={route.key} className="home-route-row">
              <div className="home-route-row-head">
                <span className="home-mono">{route.id}</span>
                <span className={`home-badge ${state?.state === 'ready' ? 'ok' : 'unavailable'}`}>
                  {state?.state === 'ready' ? '可用' : '未接线'}
                </span>
              </div>
              <div className="home-route-purpose">
                {route.purpose} · 方法 <span className="home-mono">{route.method}</span>
              </div>
              <div className="home-route-transport">
                <span className="home-dim">通道：</span>
                <span className="home-mono">{route.channel}</span>
              </div>
              <div className="home-route-transport">
                <span className="home-dim">当前：</span>
                {state?.transport ?? '—'}
              </div>
              {state?.reason ? <div className="home-route-reason">{state.reason}</div> : null}
            </div>
          )
        })}
      </div>

      <div className="home-footnote">
        服务缺失只影响本页对应卡片；导航、快捷入口与其他页面不依赖这些端口。
      </div>
    </section>
  )
}
