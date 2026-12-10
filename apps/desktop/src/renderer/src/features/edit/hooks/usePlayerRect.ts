// @version 4.22.5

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
import type { PlayerRectPayload } from '../../../../../shared/types'

interface UsePlayerRectOptions {
  hostRef: RefObject<HTMLElement | null>
  /** 页面是否在前台（非前台不巡检）。 */
  active: boolean
  /** 播放器是否 live（ready）；非 live 发零矩形并清 shield 变量。 */
  live: boolean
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

export function usePlayerRect({ hostRef, active, live, aspect }: UsePlayerRectOptions): void {
  const lastSentRef = useRef<PlayerRectPayload | null>(null)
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
        if (!previous || !sameRect(previous, rect)) {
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
        if (lastSentRef.current) {
          controls.playerRect({ ...ZERO_RECT })
          lastSentRef.current = null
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
    }
  }, [hostRef, active, live, aspect])
}
