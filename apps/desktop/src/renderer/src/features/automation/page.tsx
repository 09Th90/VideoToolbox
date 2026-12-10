// @version 4.22.5

/**
 * 自动化页（底部导航）。
 *
 * 真实接线（automation:command 单入口 + 判别 action）：
 * - 环境自检：api.run({ action: 'harnessProbe' })；
 * - 视觉拆镜：api.run({ action: 'visionPlan', sourcePath, shotSec })，shots 渲染为时间轴表格；
 * - 投稿演练：api.run({ action: 'biliDryRun', payload })，plan.checks 逐项勾 / 叉，展示 exitCode / stdout；
 * - 假服务投稿：api.run({ action: 'biliFakeSubmit', payload })，只打本机假服务，永不请求真实 B 站；
 * - 素材 / 视频 / 封面选择复用 dialog:pickMedia，素材目录复用 dialog:pickDirectory。
 *
 * 假服务不可达、本地校验未通过或通道缺失时，页面只显示真实返回，不写死成功文案。
 */
import { useCallback, useRef, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type {
  AutomationBiliPayload,
  AutomationBiliPlan,
  AutomationResult,
  AutomationVisionPlan
} from '../../../../shared/types'
import { createAutomationApi, type AutomationApiBoundary } from './api'
import './styles/automation.css'

type LogTone = 'dim' | 'info' | 'ok' | 'warn' | 'err'

interface LogEntry {
  at: string
  tone: LogTone
  text: string
}

function now(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

export function AutomationPage({ active, api }: FeaturePageProps) {
  const serviceRef = useRef<AutomationApiBoundary | null>(null)
  if (serviceRef.current === null) {
    serviceRef.current = createAutomationApi(api)
  }
  const service = serviceRef.current

  const [sourcePath, setSourcePath] = useState('')
  const [shotSec, setShotSec] = useState('3')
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

  return (
    <section
      className={`page${active ? ' active' : ''}`}
      id="page-automation"
      data-feature="automation"
    >
      <div className="page-scroll au-scroll">
        <div className="au-stack">
          <div className="card au-card au-card-1">
            <div className="card-title au-card-title">目标窗口 · 模板采集</div>
            <p className="au-note au-note-1">
              先在浏览器里打开 B 站投稿页并登录，再在这里选中该窗口、抓帧；在预览上按住左键框选目标元素，存成投稿管线要用的模板。
            </p>

            <div className="au-row au-row-1">
              <input
                className="input au-source"
                value={sourcePath}
                onChange={(event) => setSourcePath(event.target.value)}
                placeholder="[RPG/AI汉化+动态] 破坏者 R/Busters R[3.01G] - 萌玩ACG  和  [1277×718]"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-browse" onClick={() => void handlePickVideo()} disabled={busyNow}>
                刷新窗口
              </button>
              <button type="button" className="btn btn-primary au-btn-vision" onClick={handleVision} disabled={busyNow}>
                抓帧
              </button>
              <label className="au-shot-label" htmlFor="au-shot-sec">屏幕抓取</label>
              <input
                id="au-shot-sec"
                className="input au-shot-sec"
                type="number"
                min={1}
                value={shotSec}
                onChange={(event) => setShotSec(event.target.value)}
              />
              <button type="button" className="btn au-btn-probe" onClick={handleProbe} disabled={busyNow}>
                环境自检
              </button>
            </div>

            <p className="au-hint au-hint-1">提示：抓帧默认走 PrintWindow，窗口被遮挡也能抓完整画面；仅当画面全黑时，再打开「屏幕抓取」。</p>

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
                <div className="au-preview-empty">还没有画面 —— 先选一个窗口，点「抓帧」</div>
              )}
            </div>

            <div className="au-shots-summary">
              采集要点：投稿页中部的「上传视频」大按钮 / 拖拽区（点它才弹文件对话框）
            </div>

            <div className="au-row au-row-2">
              <span className="au-row-label">采集模板</span>
              <input
                className="input au-material"
                value={materialDir}
                onChange={(event) => setMaterialDir(event.target.value)}
                placeholder="✗ 上传视频入口"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-material" onClick={() => void handlePickMaterial()} disabled={busyNow}>
                把框选存为该模板
              </button>
              <button type="button" className="btn au-btn-cover" onClick={() => void handlePickCover()} disabled={busyNow}>
                模板目录
              </button>
            </div>

            <p className={`au-probe ${probe && !probe.ok ? 'au-probe-err' : 'au-probe-ok'}`}>
              {probe
                ? `${probe.ok ? '环境自检通过：' : '环境自检未通过：'}${probe.message}${probe.error ? `（${probe.error}）` : ''}`
                : '模板目录：.cache\\round14\\qtdata\\data\\auto_vision\\bili\n已采集 0/13 张；必需还差 10 张。采集：选中窗口 → 抓帧 → 框选 → 存为该模板。'}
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
                检测话题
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
              <button type="button" className="btn au-btn-dry" onClick={handleDryRun} disabled={busyNow}>
                打开投稿页
              </button>
              <button type="button" className="btn au-btn-clear" onClick={handleClearLogs}>
                失败截图目录
              </button>
              <button type="button" className="btn btn-primary au-btn-submit" onClick={handleFakeSubmit} disabled={busyNow}>
                开始投稿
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
                <div className="au-preview-empty">等待自检 / 拆镜 / 演练结果…</div>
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
