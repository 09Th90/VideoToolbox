/**
 * 自动化页（底部导航）。
 *
 * - 修复图二错位：移除硬编码 placeholder、拆开「屏幕抓取」开关与「拆镜间隔 (s)」、各按钮与真实动作一一对应；
 * - 内置浏览器（Electron WebContentsView，persist:automation-browser 登录态持久化）：
 *   支持后退 / 前进 / 刷新 / 跳转 / 实时显示·隐藏 / capturePage 抓帧；
 * - 内置键鼠模拟控制台（默认演练模式，切到「真跑」后发真实输入事件）：
 *   支持鼠标左键 / 双击 / 右键 / 滚轮、文本输入、组合键、画面框选存模板与点击透传、动作序列（宏）单步/回放；
 * - 保留原有 B 站投稿任务与本机假服务演练区。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type {
  AutomationBiliPayload,
  AutomationBiliPlan,
  AutomationBrowserCommand,
  AutomationCapture,
  AutomationInputPayload,
  AutomationResult,
  AutomationVisionPlan
} from '../../../../shared/contracts/app'
import { createAutomationApi, type AutomationApiBoundary } from './api'
import './styles/automation.css'

type LogTone = 'dim' | 'info' | 'ok' | 'warn' | 'err'
type SourceMode = 'browser' | 'vision'
type CanvasMode = 'crop' | 'click'

interface LogEntry {
  at: string
  tone: LogTone
  text: string
}

interface MacroStep {
  id: string
  label: string
  payload: AutomationInputPayload
}

interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

const DEFAULT_BROWSER_URL = 'https://member.bilibili.com/platform/upload/video/frame'
const QUICK_KEYS = ['ctrl+a', 'enter', 'tab', 'backspace', 'escape'] as const

function now(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function summarizeInput(input: AutomationInputPayload): string {
  if (input.kind === 'typeText') return `输入 "${(input.text ?? '').slice(0, 24)}"`
  if (input.kind === 'key') return `按键 [${input.keys ?? 'enter'}]`
  if (input.kind === 'wait') return `等待 ${input.waitMs ?? 300}ms`
  if (input.kind === 'wheel') return `滚轮 (${input.deltaX ?? 0}, ${input.deltaY ?? -120})`
  const name =
    input.kind === 'rightClick'
      ? '右键'
      : input.kind === 'dblclick'
        ? '双击'
        : input.kind === 'move'
          ? '移动'
          : '点击'
  return `${name} (${Math.round(input.x ?? 0)}, ${Math.round(input.y ?? 0)})`
}

export function AutomationPage({ active, api }: FeaturePageProps) {
  const serviceRef = useRef<AutomationApiBoundary | null>(null)
  if (serviceRef.current === null) {
    serviceRef.current = createAutomationApi(api)
  }
  const service = serviceRef.current

  const previewRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)

  const [sourceMode, setSourceMode] = useState<SourceMode>('browser')
  const [browserUrl, setBrowserUrl] = useState(DEFAULT_BROWSER_URL)
  const [browserVisible, setBrowserVisible] = useState(false)
  const [capture, setCapture] = useState<AutomationCapture | null>(null)
  const [canvasMode, setCanvasMode] = useState<CanvasMode>('crop')
  const [cropRect, setCropRect] = useState<CropRect | null>(null)
  const [templateName, setTemplateName] = useState('upload_entry')
  const [templateStatus, setTemplateStatus] = useState('')

  const [liveInput, setLiveInput] = useState(false)
  const [simX, setSimX] = useState('320')
  const [simY, setSimY] = useState('200')
  const [simText, setSimText] = useState('')
  const [simKeys, setSimKeys] = useState('enter')
  const [simWaitMs, setSimWaitMs] = useState('400')
  const [macros, setMacros] = useState<MacroStep[]>([])

  const [sourcePath, setSourcePath] = useState('')
  const [shotSec, setShotSec] = useState('3')
  const [screenGrab, setScreenGrab] = useState(false)
  const [probe, setProbe] = useState<AutomationResult | null>(null)
  const [vision, setVision] = useState<AutomationVisionPlan | null>(null)

  const [materialDir, setMaterialDir] = useState('')
  const [videoPath, setVideoPath] = useState('')
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [tidText, setTidText] = useState('')
  const [cover, setCover] = useState('')

  const [dryRun, setDryRun] = useState<AutomationResult | null>(null)
  const [submit, setSubmit] = useState<AutomationResult | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const pushLog = useCallback((text: string, tone: LogTone = 'info') => {
    setLogs((previous) => [...previous, { at: now(), tone, text }])
  }, [])

  const measurePreviewBounds = useCallback(() => {
    const el = previewRef.current
    if (!el) return undefined
    const rect = el.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) return undefined
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  }, [])

  const syncBrowserBounds = useCallback(async () => {
    if (!browserVisible) return
    const bounds = measurePreviewBounds()
    if (!bounds) return
    await service.run({ action: 'browserControl', browserCommand: 'show', bounds })
  }, [browserVisible, measurePreviewBounds, service])

  // 切离自动化页时自动隐藏 WebContentsView，避免遮挡其他页面
  useEffect(() => {
    if (!active && browserVisible) {
      setBrowserVisible(false)
      void service.run({ action: 'browserControl', browserCommand: 'hide' })
    }
  }, [active, browserVisible, service])

  // 内置浏览器显示时随窗口缩放/滚动同步边界
  useEffect(() => {
    if (!active || !browserVisible || sourceMode !== 'browser') return
    const onSync = (): void => {
      void syncBrowserBounds()
    }
    window.addEventListener('resize', onSync)
    window.addEventListener('scroll', onSync, true)
    const timer = window.setInterval(onSync, 400)
    return () => {
      window.removeEventListener('resize', onSync)
      window.removeEventListener('scroll', onSync, true)
      window.clearInterval(timer)
    }
  }, [active, browserVisible, sourceMode, syncBrowserBounds])

  const handleBrowserControl = useCallback(
    async (command: AutomationBrowserCommand) => {
      setBusy(`browser:${command}`)
      try {
        const bounds = command === 'show' || command === 'open' ? measurePreviewBounds() : undefined
        const result = await service.run({ action: 'browserControl', browserCommand: command, bounds })
        if (result.browser) {
          setBrowserVisible(result.browser.visible)
          if (result.browser.url) setBrowserUrl(result.browser.url)
        }
        pushLog(result.ok ? result.message : `浏览器操作失败：${result.error ?? result.message}`, result.ok ? 'ok' : 'err')
      } finally {
        setBusy(null)
      }
    },
    [measurePreviewBounds, service, pushLog]
  )

  const handleBrowserNavigate = useCallback(async () => {
    setBusy('browser:nav')
    try {
      const result = await service.run({ action: 'browserNavigate', url: browserUrl })
      if (result.ok && result.browser) {
        setBrowserUrl(result.browser.url)
        const bounds = measurePreviewBounds()
        if (bounds) {
          const shown = await service.run({ action: 'browserControl', browserCommand: 'show', bounds })
          if (shown.browser) setBrowserVisible(shown.browser.visible)
        }
        pushLog(result.message, 'ok')
      } else {
        pushLog(`页面跳转失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [browserUrl, measurePreviewBounds, service, pushLog])

  const handleBrowserCapture = useCallback(async () => {
    setBusy('browser:capture')
    try {
      const result = await service.run({ action: 'browserCapture' })
      if (result.ok && result.capture) {
        setCapture(result.capture)
        setCropRect(null)
        if (browserVisible) {
          setBrowserVisible(false)
          await service.run({ action: 'browserControl', browserCommand: 'hide' })
        }
        pushLog(`内置浏览器已抓帧（${result.capture.width}×${result.capture.height}）`, 'ok')
      } else {
        pushLog(`抓帧失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [browserVisible, service, pushLog])

  const runInputAction = useCallback(
    async (payload: AutomationInputPayload) => {
      const routed: AutomationInputPayload = {
        ...payload,
        frameWidth: capture?.width,
        frameHeight: capture?.height,
        target: liveInput ? 'browser' : 'dryRun'
      }
      const result = await service.run({ action: 'inputSimulate', input: routed })
      pushLog(result.ok ? result.message : `键鼠模拟失败：${result.error ?? result.message}`, result.ok ? (liveInput ? 'ok' : 'warn') : 'err')
      return result
    },
    [capture, liveInput, service, pushLog]
  )

  const handleAddMacro = useCallback((payload: AutomationInputPayload) => {
    const step: MacroStep = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: summarizeInput(payload),
      payload
    }
    setMacros((prev) => [...prev, step])
    pushLog(`已加入动作序列：${step.label}`, 'info')
  }, [pushLog])

  const handleRunMacro = useCallback(async () => {
    if (macros.length === 0) {
      pushLog('动作序列为空，请先添加步骤。', 'warn')
      return
    }
    setBusy('macro')
    try {
      for (const step of macros) {
        await runInputAction(step.payload)
      }
      pushLog(`动作序列执行完成（共 ${macros.length} 步，${liveInput ? '真跑' : '演练'}）`, 'ok')
    } finally {
      setBusy(null)
    }
  }, [macros, runInputAction, liveInput, pushLog])

  const handleSaveTemplate = useCallback(async () => {
    if (!capture || !imgRef.current) {
      pushLog('请先抓帧后再保存模板。', 'warn')
      return
    }
    const img = imgRef.current
    const rect = img.getBoundingClientRect()
    const scaleX = capture.width / Math.max(1, rect.width)
    const scaleY = capture.height / Math.max(1, rect.height)
    const src = cropRect && cropRect.w >= 4 && cropRect.h >= 4
      ? {
          x: Math.round(cropRect.x * scaleX),
          y: Math.round(cropRect.y * scaleY),
          w: Math.round(cropRect.w * scaleX),
          h: Math.round(cropRect.h * scaleY)
        }
      : { x: 0, y: 0, w: capture.width, h: capture.height }

    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, src.w)
    canvas.height = Math.max(1, src.h)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, src.x, src.y, src.w, src.h, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/png')

    setBusy('saveTemplate')
    try {
      const result = await service.run({
        action: 'saveTemplate',
        template: { name: templateName.trim() || 'template', dataUrl }
      })
      if (result.ok && result.template) {
        setTemplateStatus(`模板目录：${result.template.savedDir}（已存 ${result.template.count} 张，最新：${result.template.name}.png）`)
        pushLog(result.message, 'ok')
      } else {
        pushLog(`保存模板失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [capture, cropRect, templateName, service, pushLog])

  const handleCanvasMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!capture || !imgRef.current) return
      const imgRect = imgRef.current.getBoundingClientRect()
      const x = Math.max(0, Math.min(imgRect.width, event.clientX - imgRect.left))
      const y = Math.max(0, Math.min(imgRect.height, event.clientY - imgRect.top))
      const mappedX = Math.round((x / Math.max(1, imgRect.width)) * capture.width)
      const mappedY = Math.round((y / Math.max(1, imgRect.height)) * capture.height)
      setSimX(String(mappedX))
      setSimY(String(mappedY))
      if (canvasMode === 'click') {
        void runInputAction({ kind: event.button === 2 ? 'rightClick' : 'click', x: mappedX, y: mappedY })
        return
      }
      dragStartRef.current = { x, y }
      setCropRect({ x, y, w: 0, h: 0 })
    },
    [capture, canvasMode, runInputAction]
  )

  const handleCanvasMouseMove = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || !imgRef.current) return
    const imgRect = imgRef.current.getBoundingClientRect()
    const x = Math.max(0, Math.min(imgRect.width, event.clientX - imgRect.left))
    const y = Math.max(0, Math.min(imgRect.height, event.clientY - imgRect.top))
    const start = dragStartRef.current
    setCropRect({
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      w: Math.abs(x - start.x),
      h: Math.abs(y - start.y)
    })
  }, [])

  const handleCanvasMouseUp = useCallback(() => {
    dragStartRef.current = null
  }, [])

  const buildPayload = useCallback((): AutomationBiliPayload => {
    const tid = Number(tidText)
    return {
      materialDir: materialDir.trim() || undefined,
      videoPath: videoPath.trim() || undefined,
      title: title.trim() || undefined,
      desc: desc.trim() || undefined,
      tags: tagsText.split(/[,，;；\s]+/).filter(Boolean),
      tid: Number.isFinite(tid) && tid > 0 ? tid : undefined,
      cover: cover.trim() || undefined
    }
  }, [materialDir, videoPath, title, desc, tagsText, tidText, cover])

  const handlePickVideo = useCallback(async () => {
    const result = await service.pickMedia({ title: '选择视频素材' })
    if (result.canceled) return
    if (result.ok && result.path) {
      setSourcePath(result.path)
      setVideoPath(result.path)
    } else if (result.error) {
      pushLog(`选择视频失败：${result.error}`, 'err')
    }
  }, [service, pushLog])

  const handlePickMaterial = useCallback(async () => {
    const result = await service.pickDirectory({ title: '选择发布素材目录' })
    if (result.canceled) return
    if (result.ok && result.path) {
      setMaterialDir(result.path)
    } else if (result.error) {
      pushLog(`选择素材目录失败：${result.error}`, 'err')
    }
  }, [service, pushLog])

  const handlePickCover = useCallback(async () => {
    const result = await service.pickMedia({ title: '选择封面图片', kind: 'image' })
    if (result.canceled) return
    if (result.ok && result.path) {
      setCover(result.path)
    } else if (result.error) {
      pushLog(`选择封面失败：${result.error}`, 'err')
    }
  }, [service, pushLog])

  const handleProbe = useCallback(async () => {
    setBusy('probe')
    try {
      const result = await service.run({ action: 'harnessProbe' })
      setProbe(result)
      pushLog(
        result.ok ? `环境自检：${result.message}` : `环境自检失败：${result.error ?? result.message}`,
        result.ok ? 'ok' : 'err'
      )
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleVision = useCallback(async () => {
    const target = sourcePath.trim() || videoPath.trim()
    if (!target) {
      pushLog('拆镜未提交：请先选择视频素材。', 'warn')
      return
    }
    const step = Number(shotSec)
    setBusy('vision')
    try {
      const result = await service.run({
        action: 'visionPlan',
        sourcePath: target,
        shotSec: Number.isFinite(step) && step > 0 ? step : 3
      })
      if (result.ok && result.vision) {
        setVision(result.vision)
        pushLog(`视觉拆镜：${result.message}（${result.vision.shots.length} 个镜头）`, 'ok')
      } else {
        pushLog(`视觉拆镜失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, sourcePath, videoPath, shotSec, pushLog])

  const handleDryRun = useCallback(async () => {
    setBusy('dryRun')
    try {
      const result = await service.run({ action: 'biliDryRun', payload: buildPayload() })
      setDryRun(result)
      const plan = result.plan
      if (result.ok && plan) {
        pushLog(`投稿演练：${result.message}（${plan.checks.filter((c) => c.ok).length}/${plan.checks.length} 项通过）`, plan.ready ? 'ok' : 'warn')
      } else {
        pushLog(`投稿演练失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, buildPayload, pushLog])

  const handleFakeSubmit = useCallback(async () => {
    setBusy('fakeSubmit')
    try {
      const result = await service.run({ action: 'biliFakeSubmit', payload: buildPayload() })
      setSubmit(result)
      if (result.ok) {
        pushLog(`假服务投稿：${result.message}`, 'ok')
      } else {
        pushLog(`假服务投稿失败：${result.error ?? result.message}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, buildPayload, pushLog])

  const handleClearLogs = useCallback(() => {
    setLogs([])
  }, [])

  const handleClearForm = useCallback(() => {
    setVideoPath('')
    setMaterialDir('')
    setTitle('')
    setDesc('')
    setTagsText('')
    setTidText('')
    setCover('')
    setSourcePath('')
    setDryRun(null)
    setSubmit(null)
    setVision(null)
  }, [])

  const plan: AutomationBiliPlan | undefined = dryRun?.plan ?? submit?.plan
  const busyNow = busy !== null
  const statusText = submit
    ? submit.message
    : plan
      ? plan.ready
        ? '计划完整，可投递假服务'
        : `计划缺 ${plan.checks.filter((c) => !c.ok).length} 项`
      : '尚未开始'

  const parsedX = Number(simX) || 0
  const parsedY = Number(simY) || 0
  const parsedWait = Number(simWaitMs) || 300

  return (
    <section
      className={`page${active ? ' active' : ''}`}
      id="page-automation"
      data-feature="automation"
    >
      <div className="page-scroll au-scroll">
        <div className="au-stack">
          <div className="card au-card au-card-workbench">
            <div className="au-head-row">
              <div className="card-title au-card-title">内置浏览器 · 键鼠模拟 · 模板采集</div>
              <div className="au-mode-tabs" role="tablist" aria-label="工作模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'browser'}
                  className={`au-tab${sourceMode === 'browser' ? ' is-active' : ''}`}
                  onClick={() => setSourceMode('browser')}
                >
                  内置浏览器
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'vision'}
                  className={`au-tab${sourceMode === 'vision' ? ' is-active' : ''}`}
                  onClick={() => {
                    setSourceMode('vision')
                    if (browserVisible) {
                      setBrowserVisible(false)
                      void service.run({ action: 'browserControl', browserCommand: 'hide' })
                    }
                  }}
                >
                  视频拆镜
                </button>
              </div>
              <label className="au-live-toggle" title="关闭为演练（仅记录日志）；开启后向内置浏览器发送真实键鼠事件">
                <input type="checkbox" checked={liveInput} onChange={(e) => setLiveInput(e.target.checked)} />
                <span>{liveInput ? '真跑模式' : '演练模式'}</span>
              </label>
            </div>

            {sourceMode === 'browser' ? (
              <>
                <div className="au-row au-browser-bar">
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('back')} disabled={busyNow} title="后退">
                    ←
                  </button>
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('forward')} disabled={busyNow} title="前进">
                    →
                  </button>
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('reload')} disabled={busyNow} title="刷新">
                    ↻
                  </button>
                  <input
                    className="input au-source"
                    value={browserUrl}
                    onChange={(event) => setBrowserUrl(event.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleBrowserNavigate()
                    }}
                    placeholder="输入目标网址，例如 https://member.bilibili.com/platform/upload/video/frame"
                    spellCheck={false}
                  />
                  <button type="button" className="btn btn-primary" onClick={() => void handleBrowserNavigate()} disabled={busyNow}>
                    跳转
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleBrowserControl(browserVisible ? 'hide' : 'show')}
                    disabled={busyNow}
                  >
                    {browserVisible ? '隐藏网页' : '显示网页'}
                  </button>
                  <button type="button" className="btn" onClick={() => void handleBrowserCapture()} disabled={busyNow}>
                    抓帧
                  </button>
                  <button type="button" className="btn" onClick={() => void handleProbe()} disabled={busyNow}>
                    环境自检
                  </button>
                </div>

                <div className="au-hint-bar">
                  <span>持久化会话已启用（重启保留登录态）；「显示网页」可直接交互登录，「抓帧」后可框选模板或点击透传。</span>
                  <div className="au-canvas-modes">
                    <button
                      type="button"
                      className={`au-chip-btn${canvasMode === 'crop' ? ' is-active' : ''}`}
                      onClick={() => setCanvasMode('crop')}
                    >
                      框选存模板
                    </button>
                    <button
                      type="button"
                      className={`au-chip-btn${canvasMode === 'click' ? ' is-active' : ''}`}
                      onClick={() => setCanvasMode('click')}
                    >
                      点击透传
                    </button>
                  </div>
                </div>

                <div
                  ref={previewRef}
                  className="au-preview au-preview-tall"
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  onMouseLeave={handleCanvasMouseUp}
                  onContextMenu={(e) => {
                    if (canvasMode === 'click' && capture) e.preventDefault()
                  }}
                >
                  {browserVisible ? (
                    <div className="au-preview-empty">内置浏览器实时显示中（点「抓帧」切回静态画面以框选或透传）</div>
                  ) : capture ? (
                    <div className="au-capture-stage">
                      <img ref={imgRef} src={capture.dataUrl} alt="抓帧预览" className="au-capture-img" draggable={false} />
                      {canvasMode === 'crop' && cropRect && cropRect.w > 2 && cropRect.h > 2 ? (
                        <div
                          className="au-crop-box"
                          style={{ left: cropRect.x, top: cropRect.y, width: cropRect.w, height: cropRect.h }}
                        />
                      ) : null}
                    </div>
                  ) : (
                    <div className="au-preview-empty">还没有画面 —— 点「跳转」或「显示网页」打开内置浏览器，再点「抓帧」</div>
                  )}
                </div>

                <div className="au-row au-row-2">
                  <span className="au-row-label">采集模板</span>
                  <input
                    className="input au-material"
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                    placeholder="输入模板名称（不含扩展名）"
                    spellCheck={false}
                  />
                  <button type="button" className="btn" onClick={() => void handleSaveTemplate()} disabled={busyNow || !capture}>
                    保存框选模板
                  </button>
                </div>

                {/* 键鼠模拟控制台 */}
                <div className="au-sim-panel">
                  <div className="au-sim-title">键鼠模拟控制台（{liveInput ? '真跑：直发内置浏览器' : '演练：仅记录日志'}）</div>
                  <div className="au-row au-sim-row">
                    <label className="au-inline-label">X</label>
                    <input className="input au-num" type="number" value={simX} onChange={(e) => setSimX(e.target.value)} />
                    <label className="au-inline-label">Y</label>
                    <input className="input au-num" type="number" value={simY} onChange={(e) => setSimY(e.target.value)} />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'click', x: parsedX, y: parsedY })} disabled={busyNow}>
                      左键
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'dblclick', x: parsedX, y: parsedY })} disabled={busyNow}>
                      双击
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'rightClick', x: parsedX, y: parsedY })} disabled={busyNow}>
                      右键
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'wheel', x: parsedX, y: parsedY, deltaY: -240 })} disabled={busyNow}>
                      上滚
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'wheel', x: parsedX, y: parsedY, deltaY: 240 })} disabled={busyNow}>
                      下滚
                    </button>
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'click', x: parsedX, y: parsedY })}>
                      + 加入点击
                    </button>
                  </div>
                  <div className="au-row au-sim-row">
                    <input
                      className="input au-sim-grow"
                      value={simText}
                      onChange={(e) => setSimText(e.target.value)}
                      placeholder="输入要键入的文本（支持中文 / IME）"
                    />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'typeText', text: simText })} disabled={busyNow || !simText}>
                      输入文本
                    </button>
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'typeText', text: simText })} disabled={!simText}>
                      + 加入文本
                    </button>
                  </div>
                  <div className="au-row au-sim-row">
                    <input
                      className="input au-key-input"
                      value={simKeys}
                      onChange={(e) => setSimKeys(e.target.value)}
                      placeholder="组合键如 ctrl+a"
                    />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'key', keys: simKeys })} disabled={busyNow}>
                      发送按键
                    </button>
                    {QUICK_KEYS.map((combo) => (
                      <button
                        key={combo}
                        type="button"
                        className="au-chip-btn"
                        onClick={() => void runInputAction({ kind: 'key', keys: combo })}
                        disabled={busyNow}
                      >
                        {combo}
                      </button>
                    ))}
                    <label className="au-inline-label">等待(ms)</label>
                    <input className="input au-num" type="number" min={0} value={simWaitMs} onChange={(e) => setSimWaitMs(e.target.value)} />
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'wait', waitMs: parsedWait })}>
                      + 等待
                    </button>
                  </div>

                  {macros.length > 0 ? (
                    <div className="au-macro-box">
                      <div className="au-macro-head">
                        <span>动作序列（{macros.length} 步）</span>
                        <div className="au-macro-actions">
                          <button type="button" className="btn btn-primary" onClick={() => void handleRunMacro()} disabled={busyNow}>
                            执行序列
                          </button>
                          <button type="button" className="btn" onClick={() => setMacros([])} disabled={busyNow}>
                            清空
                          </button>
                        </div>
                      </div>
                      <div className="au-macro-list">
                        {macros.map((step, index) => (
                          <div className="au-macro-item" key={step.id}>
                            <span className="au-macro-idx">{index + 1}</span>
                            <span className="au-macro-label">{step.label}</span>
                            <button type="button" className="au-chip-btn" onClick={() => void runInputAction(step.payload)} disabled={busyNow}>
                              单步
                            </button>
                            <button
                              type="button"
                              className="au-chip-btn"
                              onClick={() => setMacros((prev) => prev.filter((item) => item.id !== step.id))}
                              disabled={busyNow}
                            >
                              删
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="au-row au-row-1">
                  <input
                    className="input au-source"
                    value={sourcePath}
                    onChange={(event) => setSourcePath(event.target.value)}
                    placeholder="选择要拆镜的视频文件完整路径"
                    spellCheck={false}
                  />
                  <button type="button" className="btn au-btn-browse" onClick={() => void handlePickVideo()} disabled={busyNow}>
                    选择视频…
                  </button>
                  <button type="button" className="btn btn-primary au-btn-vision" onClick={() => void handleVision()} disabled={busyNow}>
                    开始拆镜
                  </button>
                  <label className="au-shot-label" htmlFor="au-shot-sec">拆镜间隔(秒)</label>
                  <input
                    id="au-shot-sec"
                    className="input au-shot-sec"
                    type="number"
                    min={1}
                    value={shotSec}
                    onChange={(event) => setShotSec(event.target.value)}
                  />
                  <label className="au-live-toggle" title="外部窗口全黑时勾选改用屏幕抓取（预留开关）">
                    <input type="checkbox" checked={screenGrab} onChange={(e) => setScreenGrab(e.target.checked)} />
                    <span>屏幕抓取</span>
                  </label>
                  <button type="button" className="btn au-btn-probe" onClick={() => void handleProbe()} disabled={busyNow}>
                    环境自检
                  </button>
                </div>

                <div className="au-preview">
                  {vision && vision.shots.length > 0 ? (
                    <div className="au-shots">
                      <div className="au-shots-head">
                        <span>序号</span><span>起 (s)</span><span>止 (s)</span><span>镜头</span>
                      </div>
                      {vision.shots.map((shot) => (
                        <div className="au-shot-row" key={shot.index}>
                          <span>{shot.index}</span>
                          <span>{shot.startSec}</span>
                          <span>{shot.endSec}</span>
                          <span>{shot.label}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="au-preview-empty">还没有拆镜结果 —— 选择视频并点「开始拆镜」</div>
                  )}
                </div>
              </>
            )}

            <p className={`au-probe ${probe && !probe.ok ? 'au-probe-err' : 'au-probe-ok'}`}>
              {probe
                ? `${probe.ok ? '环境自检通过：' : '环境自检未通过：'}${probe.message}${probe.error ? `（${probe.error}）` : ''}`
                : templateStatus || '默认模板将保存至 userData/auto_vision/bili/。'}
            </p>
          </div>

          <div className="card au-card au-card-2">
            <div className="card-title au-card-title">B 站投稿任务</div>
            <p className="au-note au-note-2">
              填任务（或点「从 视频信息.txt 读取」一键带入视频所在目录里的物料）→ 开始投稿。默认演练模式（只识别不真点），确认无误后再切「真跑」。
            </p>

            <div className="au-row au-row-video">
              <label className="au-label" htmlFor="au-video">视频</label>
              <input
                id="au-video"
                className="input au-video"
                value={videoPath}
                onChange={(event) => setVideoPath(event.target.value)}
                placeholder="视频文件完整路径"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-video" onClick={() => void handlePickVideo()} disabled={busyNow}>
                浏览…
              </button>
              <button type="button" className="btn au-btn-matdir" onClick={() => void handlePickMaterial()} disabled={busyNow}>
                从 视频信息.txt 读取
              </button>
            </div>

            <div className="au-row au-row-title">
              <label className="au-label" htmlFor="au-title">标题</label>
              <input
                id="au-title"
                className="input au-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="稿件标题"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-desc">
              <label className="au-label au-label-desc" htmlFor="au-desc">简介</label>
              <textarea
                id="au-desc"
                className="input au-desc"
                value={desc}
                onChange={(event) => setDesc(event.target.value)}
                placeholder="简介（可留空）"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-tags">
              <label className="au-label" htmlFor="au-tags">标签</label>
              <input
                id="au-tags"
                className="input au-tags"
                value={tagsText}
                onChange={(event) => setTagsText(event.target.value)}
                placeholder="标签，逗号分隔"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-tid">
              <label className="au-label" htmlFor="au-tid">分区</label>
              <input
                id="au-tid"
                className="input au-tid"
                type="number"
                min={0}
                value={tidText}
                onChange={(event) => setTidText(event.target.value)}
                placeholder="分区 tid"
              />
              <input
                className="input au-cover-status"
                value={cover}
                readOnly
                placeholder="（未检测）"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-cover2" onClick={() => void handlePickCover()} disabled={busyNow}>
                检测分区
              </button>
              <button type="button" className="btn au-btn-clear-form" onClick={handleClearForm}>
                清空表单
              </button>
            </div>

            <div className="au-row au-row-topic">
              <label className="au-label" htmlFor="au-topic">话题</label>
              <input
                id="au-topic"
                className="input au-topic"
                value={cover}
                onChange={(event) => setCover(event.target.value)}
                placeholder="封面路径（可选）"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-actions">
              <button type="button" className="btn au-btn-dry" onClick={() => void handleDryRun()} disabled={busyNow}>
                投稿演练
              </button>
              <button type="button" className="btn au-btn-clear" onClick={handleClearLogs}>
                清空日志
              </button>
              <button type="button" className="btn btn-primary au-btn-submit" onClick={() => void handleFakeSubmit()} disabled={busyNow}>
                假服务投稿
              </button>
              <span className="au-mode-caption">演练模式（只识别不真点）</span>
              <span className="au-switch"><span className="au-switch-dot" /><span>演练</span></span>
            </div>

            <div className="au-progress">
              <span className="au-progress-fill" style={{ width: plan && plan.ready ? '100%' : '0%' }} />
            </div>
            <p className="au-status">{statusText}</p>

            <div className="au-log">
              {logs.length === 0 ? (
                <div className="au-preview-empty">等待自检 / 抓帧 / 键鼠模拟 / 演练结果…</div>
              ) : (
                logs.map((entry, index) => (
                  <div className={`au-log-line au-${entry.tone}`} key={index}>
                    <span className="au-log-time">[{entry.at}]</span> {entry.text}
                  </div>
                ))
              )}
            </div>

            <button type="button" className="btn au-btn-clearlog2" onClick={handleClearLogs}>
              清空日志
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

export default AutomationPage
