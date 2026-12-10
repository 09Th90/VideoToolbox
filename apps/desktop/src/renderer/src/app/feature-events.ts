// @version 4.22.5

/**
 * 壳层提供给积木的事件接口。
 *
 * onLog / onProgress 直接桥接 preload 白名单；on / emit 是进程内的
 * 轻量事件总线，用于积木之间或积木与壳层之间的低耦合通知。
 * 不创建任何全局 app 对象。
 */
import type { FeatureEventsApi } from './feature-types'
import type { SubtitleApi } from '../../../shared/types'

type EventBridge = Pick<SubtitleApi, 'onLog' | 'onProgress'>

export function createFeatureEvents(bridge?: EventBridge): FeatureEventsApi {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const api = bridge ?? (typeof window === 'undefined' ? undefined : window.api)

  return {
    onLog(callback) {
      if (!api?.onLog) return () => {}
      return api.onLog(callback)
    },

    onProgress(callback) {
      if (!api?.onProgress) return () => {}
      return api.onProgress(callback)
    },

    on(name, callback) {
      let set = listeners.get(name)
      if (!set) {
        set = new Set()
        listeners.set(name, set)
      }
      set.add(callback)
      return () => {
        set?.delete(callback)
        if (set && set.size === 0) listeners.delete(name)
      }
    },

    emit(name, payload) {
      const set = listeners.get(name)
      if (!set) return
      for (const callback of [...set]) callback(payload)
    }
  }
}
