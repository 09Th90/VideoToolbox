import { useEffect, useState } from 'react'

interface PluginInvokeResponse {
  ok: boolean
  result?: unknown
  error?: { message?: string }
}

interface PluginPageProps {
  active?: boolean
  plugin?: {
    id: string
    revision: string
    invoke(op: string, args?: unknown): Promise<PluginInvokeResponse>
  }
}

export default function HelloPluginPage({ active = false, plugin }: PluginPageProps) {
  const [count, setCount] = useState(0)
  const [pong, setPong] = useState('等待主进程响应…')

  useEffect(() => {
    let alive = true
    if (!plugin) {
      setPong('未注入 plugin 上下文')
      return () => {
        alive = false
      }
    }
    void plugin
      .invoke('ping', { from: 'ui', count })
      .then((response) => {
        if (!alive) return
        setPong(response.ok ? JSON.stringify(response.result) : `ERR:${response.error?.message ?? 'unknown'}`)
      })
      .catch((error: unknown) => {
        if (alive) setPong(`ERR:${error instanceof Error ? error.message : String(error)}`)
      })
    return () => {
      alive = false
    }
  }, [plugin, count])

  return (
    <section
      className={`page${active ? ' active' : ''}`}
      data-plugin-page="hello-plugin"
      data-plugin-revision={plugin?.revision ?? ''}
    >
      <div className="page-head">
        <div className="page-title">热插拔示例插件</div>
        <div className="page-caption">运行期加载的 ESM 页面 + 主进程 handler</div>
      </div>
      <div className="card" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <div data-testid="plugin-revision">revision: {plugin?.revision ?? '—'}</div>
        <div data-testid="plugin-pong">{pong}</div>
        <div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="plugin-counter"
            onClick={() => setCount((value) => value + 1)}
          >
            本地计数：{count}
          </button>
        </div>
      </div>
    </section>
  )
}