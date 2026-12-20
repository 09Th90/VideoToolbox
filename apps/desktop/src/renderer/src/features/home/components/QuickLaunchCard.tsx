
/**
 * 快捷入口：只消费壳层 listPages() 的元数据，再经 shell.navigate(id) 跳转。
 *
 * 本文件不 import 任何兄弟页面，也不认任何具体页面 id（首页自身除外）：
 * 新增 / 移除积木后，入口随注册表自动增减，首页代码无需改动。
 */
import { useMemo, useState } from 'react'
import type { FeaturePageInfo } from '../../../app/feature-types'
import { Icon } from '../../../ui/Icon'

const HOME_PAGE_ID = 'home'

const SECTION_LABEL: Record<'top' | 'bottom', string> = {
  top: '主导航',
  bottom: '底部导航'
}

export function QuickLaunchCard({
  pages,
  navigate
}: {
  pages: FeaturePageInfo[] | null
  navigate: ((id: string) => boolean) | null
}) {
  const [rejected, setRejected] = useState<string | null>(null)

  const groups = useMemo(() => {
    const visible = (pages ?? [])
      .filter((page) => page.showInNav && page.id !== HOME_PAGE_ID)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    return (['top', 'bottom'] as const)
      .map((section) => ({
        section,
        pages: visible.filter((page) => page.section === section)
      }))
      .filter((group) => group.pages.length > 0)
  }, [pages])

  const open = (id: string): void => {
    if (!navigate) return
    setRejected(navigate(id) ? null : id)
  }

  return (
    <section className="card home-card home-launch-card">
      <div className="home-card-head">
        <div>
          <div className="card-title">快捷入口</div>
          <div className="card-caption">shell.listPages() → shell.navigate(id)</div>
        </div>
        <span className="home-count">{pages ? `${groups.reduce((sum, group) => sum + group.pages.length, 0)} 个页面` : '—'}</span>
      </div>

      {pages === null ? (
        <div className="home-empty-note">壳层未注入 listPages()，没有可用的页面元数据。</div>
      ) : groups.length === 0 ? (
        <div className="home-empty-note">注册表里没有其他可导航页面。</div>
      ) : (
        <div className="home-launch-groups">
          {groups.map((group) => (
            <div key={group.section} className="home-launch-group">
              <div className="home-group-title">{SECTION_LABEL[group.section]}</div>
              {group.pages.map((page) => (
                <button
                  key={page.id}
                  type="button"
                  className="home-launch"
                  title={page.description || page.title}
                  disabled={!navigate}
                  onClick={() => open(page.id)}
                >
                  <span className="home-launch-icon"><Icon name={page.icon} size={18} /></span>
                  <span className="home-launch-main">
                    <span className="home-launch-label">{page.navLabel}</span>
                    <span className="home-launch-meta">
                      {page.source === 'feature' ? '积木' : page.source === 'plugin' ? '插件' : '兼容页'} · #{page.order}
                    </span>
                  </span>
                  <Icon name="chevronRight" size={14} />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {!navigate ? <div className="home-inline-warn">壳层未注入 navigate()，入口只展示不跳转。</div> : null}
      {rejected ? (
        <div className="home-inline-warn">“{rejected}”已不在注册表，跳转被拒绝。</div>
      ) : null}

      <div className="home-footnote">条目顺序、标题、图标与分区全部来自 feature.json / 兼容登记。</div>
    </section>
  )
}
