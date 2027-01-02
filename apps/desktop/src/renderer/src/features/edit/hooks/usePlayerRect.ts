
/**
 * P6-4 视频区几何巡检：active && live 时 rAF 巡检 host 矩形，
 * CSS 几何或实时 dpr 变化才向独立平面发 playerRect；非 live 发零矩形。
 *
 * - 几何 / 变量全部写 DOM 与 ref，不触发 React 重渲染；
 * - host 上写 host 相对 `--stage-x/y/w/h`（frame / corners 用）；`.ed-page` 上写页面
 *   相对同名变量（页面级 shield 挖洞用）；
 * - 桥缺失时静默空操作（状态机在 useEditorWorkspace 落到 unavailable）。
 */
import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { getPlayerControls } from '../api'
import { videoContentRect, type RectCss } from '../model'
import type { PlayerRectPayload } from '../../../../../shared/player-contract'

interface UsePlayerRectOptions {
  hostRef: RefObject<HTMLElement | null>
  /** 页面是否在前台（非前台不巡检）。 */
  active: boolean
  /** 播放器是否 live（ready）；非 live 发零矩形并清 shield 变量。 */
  live: boolean
  /**
   * 是否有 DOM 浮层要盖住视频区（导出模态等）。
   *
   * 为什么要单独一个开关：mpv 是**原生子窗**，它和 Chromium 的合成平面同父同级，
   * CSS 的 z-index 对它完全无效——模态再怎么抬 z-index 也照样被视频画面压住。
   * 唯一可行的遮挡方式是让子窗自己消失（发零矩形 → daemon SetWindowPos 隐藏）。
   * 注意此分支**不清** stage 变量：那些变量是 `.ed-shield` 挖洞用的，清掉会让
   * 页面级遮罩铺满整页、连工具栏和模态一起盖住。
   */
  obscured?: boolean
  /** 视频宽高比（state 帧 aspect；null 时内容区填满 host）。 */
  aspect: number | null
}

/** CSS px 差量阈值：小于该值不重发（避免亚像素抖动刷屏）。 */
const RECT_EPSILON = 1
const ZERO_RECT: PlayerRectPayload = { x: 0, y: 0, w: 0, h: 0, dpr: 1 }

function sameRect(a: PlayerRectPayload, b: PlayerRectPayload): boolean {
  return (
    Math.abs(a.x - b.x) < RECT_EPSILON &&
    Math.abs(a.y - b.y) < RECT_EPSILON &&
    Math.abs(a.w - b.w) < RECT_EPSILON &&
    Math.abs(a.h - b.h) < RECT_EPSILON &&
    Math.abs(a.dpr - b.dpr) < 1e-6
  )
}

function writeStageVars(el: HTMLElement, rect: RectCss): void {
  // 变量必须带 px 单位：无单位数值在 calc(100% - var(...)) 中属非法语法，整条声明会被丢弃。
  el.style.setProperty('--stage-x', `${rect.x}px`)
  el.style.setProperty('--stage-y', `${rect.y}px`)
  el.style.setProperty('--stage-w', `${rect.w}px`)
  el.style.setProperty('--stage-h', `${rect.h}px`)
}

function clearStageVars(el: HTMLElement): void {
  el.style.setProperty('--stage-x', '0px')
  el.style.setProperty('--stage-y', '0px')
  el.style.setProperty('--stage-w', '0px')
  el.style.setProperty('--stage-h', '0px')
}

export function usePlayerRect({
  hostRef,
  active,
  live,
  obscured = false,
  aspect
}: UsePlayerRectOptions): void {
  const lastSentRef = useRef<PlayerRectPayload | null>(null)
  const visibleRef = useRef(true)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    const host = hostRef.current
    const controls = getPlayerControls()
    if (!host || !controls) return

    const inspect = (): void => {
      rafRef.current = null
      if (active && live) {
        const box = host.getBoundingClientRect()
        const dpr = window.devicePixelRatio || 1
        // CSS 小数原样上报：唯一取整点在主进程 physicalRectOf（round(CSS×dpr)）；
        // 此处预取整会先把 181.40625 截成 181，×2 丢 1px，导致子窗对 host 白差 1px。
        const rect: PlayerRectPayload = {
          x: box.left,
          y: box.top,
          w: box.width,
          h: box.height,
          dpr
        }
        const previous = lastSentRef.current
        const docHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
        if (obscured || !visibleRef.current || docHidden) {
          // 不可见/被遮挡期间只发一次零矩形；lastSentRef 记零对象（非 null），恢复可见下一拍必重发真实矩形。
          if (!previous || previous.w !== 0 || previous.h !== 0) {
            controls.playerRect({ ...ZERO_RECT })
            lastSentRef.current = { ...ZERO_RECT }
          }
        } else if (!previous || !sameRect(previous, rect)) {
          controls.playerRect(rect)
          lastSentRef.current = rect
        }
        const content = videoContentRect({ w: box.width, h: box.height }, aspect)
        writeStageVars(host, content)
        // 页面级 shield 变量：内容区换算成 .ed-page 相对 CSS px。
        const pageEl = host.closest('.ed-page') as HTMLElement | null
        const pageBox = pageEl?.getBoundingClientRect() ?? null
        if (pageEl && pageBox) {
          const offX = box.left - pageBox.left
          const offY = box.top - pageBox.top
          writeStageVars(pageEl, {
            x: offX + content.x,
            y: offY + content.y,
            w: content.w,
            h: content.h
          })
        }
        rafRef.current = requestAnimationFrame(inspect)
      } else {
        if (lastSentRef.current && (lastSentRef.current.w !== 0 || lastSentRef.current.h !== 0)) {
          controls.playerRect({ ...ZERO_RECT })
          lastSentRef.current = { ...ZERO_RECT }
        }
        clearStageVars(host)
        const pageEl = host.closest('.ed-page') as HTMLElement | null
        if (pageEl) clearStageVars(pageEl)
      }
    }

    inspect()
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      // 卸载时补发零矩形：mpv 是原生子窗，不随 DOM 一起消失。
      controls.playerRect({ ...ZERO_RECT })
      lastSentRef.current = { ...ZERO_RECT }
    }
  }, [hostRef, active, live, obscured, aspect])

  /**
   * DOM 可见性兜底（独立于 `active`）：视频区真的被藏起来或移出视口时收起原生子窗。
   *
   * 为什么要第二道：`active` 是业务状态，页面骨架不在本组件手里——只要上层漏传一次
   * 或渲染顺序变了，`inspect()` 就会继续按「可见」发真实几何，子窗便停在原地压住
   * 别的页面（首页中央浮着一块视频画面）。IntersectionObserver 直接看布局结果，
   * 与状态无关。收起时清空 `lastSentRef`，下一帧 rAF 会立刻把真实几何重发回来。
   */
  /**
   * DOM 可见性 + document.visibilityState 统一写 visibleRef：IO 发零矩形后，rAF 下一拍
   * 检查 visibleRef/document.hidden 仍保持零矩形，不会把原生子窗重新拉出来。
   */
  useEffect(() => {
    const host = hostRef.current
    const controls = getPlayerControls()
    if (!host || !controls || !live) return
    const applyVisibility = (next: boolean): void => {
      visibleRef.current = next
      if (!next) {
        const previous = lastSentRef.current
        if (!previous || previous.w !== 0 || previous.h !== 0) {
          controls.playerRect({ ...ZERO_RECT })
          lastSentRef.current = { ...ZERO_RECT }
        }
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        applyVisibility(entry.isIntersecting && entry.intersectionRatio > 0.01)
      },
      { threshold: [0, 0.01, 0.5, 1] }
    )
    observer.observe(host)
    const onVisibilityChange = (): void => {
      applyVisibility(document.visibilityState !== 'hidden')
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [hostRef, live])
}