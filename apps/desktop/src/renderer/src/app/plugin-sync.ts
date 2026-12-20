/**
 * 渲染层插件同步器：把 preload 的 pluginHost 事件/初始清单接到动态注册表。
 *
 * 启动顺序：先订阅 onChanged，再调用 list() 做初始对账（避免漏事件）；
 * updated / removed 先 forgetLazyPage 再改注册表，确保新 revision 重新创建 lazy。
 */
import type { PluginChangeEvent } from '../../../shared/plugin-contract'
import { forgetLazyPage } from './feature-page'
import { listPluginIds, removePlugin, upsertPlugin } from './feature-registry'

let activeCleanup: (() => void) | null = null

export function initPluginSync(): () => void {
  if (activeCleanup) return activeCleanup
  const host = typeof window !== 'undefined' ? window.pluginHost : undefined
  if (!host) return () => {}

  let disposed = false
  const eventTouched = new Set<string>()

  const handleChanged = (event: PluginChangeEvent): void => {
    if (disposed || !event || !event.plugin || typeof event.plugin.id !== 'string') return
    const plugin = event.plugin
    eventTouched.add(plugin.id)

    if (event.type === 'removed') {
      forgetLazyPage(plugin.id)
      removePlugin(plugin.id)
      return
    }
    if (event.type === 'updated') {
      forgetLazyPage(plugin.id)
    }
    if (event.type === 'added' || event.type === 'updated') {
      upsertPlugin(plugin.manifest, plugin.uiUrl, plugin.revision)
    }
  }

  const unsubscribe = host.onChanged(handleChanged)

  void host
    .list()
    .then((result) => {
      if (disposed) return
      if (!result.ok) {
        console.warn('[plugins] 获取初始插件清单失败：', result.error.message)
        return
      }
      const present = new Set(result.plugins.map((plugin) => plugin.id))
      for (const id of listPluginIds()) {
        if (!present.has(id) && !eventTouched.has(id)) {
          forgetLazyPage(id)
          removePlugin(id)
        }
      }
      for (const plugin of result.plugins) {
        // 事件已经处理过的 id 以事件为准，避免旧的 list 快照覆盖新 revision。
        if (eventTouched.has(plugin.id)) continue
        upsertPlugin(plugin.manifest, plugin.uiUrl, plugin.revision)
      }
    })
    .catch((error: unknown) => {
      console.warn('[plugins] 同步初始插件清单失败：', error)
    })

  const cleanup = (): void => {
    if (disposed) return
    disposed = true
    unsubscribe()
    if (activeCleanup === cleanup) activeCleanup = null
  }
  activeCleanup = cleanup
  return cleanup
}