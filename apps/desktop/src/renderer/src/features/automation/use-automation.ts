/** 自动化页状态与动作控制器：集中管理内置浏览器、键鼠模拟、拆镜与投稿演练。 */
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
import {
  DEFAULT_BROWSER_URL,
  now,
  summarizeInput,
  type CanvasMode,
  type CropRect,
  type LogEntry,
  type LogTone,
  type MacroStep,
  type SourceMode
} from './model'

export function useAutomationController(active: boolean, api: FeaturePageProps['api']) {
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
  const handleSourceModeChange = useCallback(
    (mode: SourceMode) => {
      setSourceMode(mode)
      if (mode === 'vision' && browserVisible) {
        setBrowserVisible(false)
        void service.run({ action: 'browserControl', browserCommand: 'hide' })
      }
    },
    [browserVisible, service]
  )

  return {
    service,
    previewRef,
    imgRef,
    sourceMode,
    handleSourceModeChange,
    browserUrl,
    setBrowserUrl,
    browserVisible,
    setBrowserVisible,
    capture,
    canvasMode,
    setCanvasMode,
    cropRect,
    templateName,
    setTemplateName,
    templateStatus,
    liveInput,
    setLiveInput,
    simX,
    setSimX,
    simY,
    setSimY,
    simText,
    setSimText,
    simKeys,
    setSimKeys,
    simWaitMs,
    setSimWaitMs,
    macros,
    setMacros,
    sourcePath,
    setSourcePath,
    shotSec,
    setShotSec,
    screenGrab,
    setScreenGrab,
    probe,
    vision,
    materialDir,
    setMaterialDir,
    videoPath,
    setVideoPath,
    title,
    setTitle,
    desc,
    setDesc,
    tagsText,
    setTagsText,
    tidText,
    setTidText,
    cover,
    setCover,
    dryRun,
    submit,
    logs,
    busy,
    busyNow,
    plan,
    statusText,
    parsedX,
    parsedY,
    parsedWait,
    pushLog,
    handleBrowserControl,
    handleBrowserNavigate,
    handleBrowserCapture,
    runInputAction,
    handleAddMacro,
    handleRunMacro,
    handleSaveTemplate,
    handleCanvasMouseDown,
    handleCanvasMouseMove,
    handleCanvasMouseUp,
    handlePickVideo,
    handlePickMaterial,
    handlePickCover,
    handleProbe,
    handleVision,
    handleDryRun,
    handleFakeSubmit,
    handleClearLogs,
    handleClearForm
  }
}

export type AutomationController = ReturnType<typeof useAutomationController>
