// @version 4.22.5

/**
 * AI 托管页（底部导航）。
 *
 * 真实接线：
 * - 状态卡：window.agentHost.status() 拉取首帧，window.agentHost.onStatus 订阅状态变化；
 * - 启动 / 停止 / 重启：window.agentHost.control({ action })；
 * - 能力：control({ action: 'capabilities' }) 渲染 Host 已注册 methods；
 * - ping / 延迟：window.agentHost.ping()；
 * - 任务：control({ action: 'rpc', method, params }) 透传，失败如实显示 Host 返回的 error；
 * - 环境自检：经本页 api.ts 边界调用自动化命令通道 harnessProbe。
 *
 * 桥缺失、Host 未就绪或 RPC 方法不存在时，页面只显示真实返回，不写死成功文案。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type {
  AgentHostControlAction,
  AgentHostStatus,
  AutomationResult
} from '../../../../shared/types'
import { createHarnessApi, type HarnessApiBoundary } from './api'
import './styles/harness.css'

type LogTone = 'dim' | 'info' | 'ok' | 'warn' | 'err'

interface LogEntry {
  at: string
  tone: LogTone
  text: string
}

const STATE_LABEL: Record<AgentHostStatus['state'], string> = {
  stopped: '已停止',
  starting: '启动中',
  ready: '就绪',
  restarting: '重启中',
  failed: '失败'
}

const STATE_CLASS: Record<AgentHostStatus['state'], string> = {
  stopped: 'hs-state-stopped',
  starting: 'hs-state-running',
  ready: 'hs-state-ok',
  restarting: 'hs-state-running',
  failed: 'hs-state-err'
}

function now(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function summarizeResponse(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function HarnessPage({ active, api }: FeaturePageProps) {
  const serviceRef = useRef<HarnessApiBoundary | null>(null)
  if (serviceRef.current === null) {
    serviceRef.current = createHarnessApi(api)
  }
  const service = serviceRef.current

  const [status, setStatus] = useState<AgentHostStatus | null>(null)
  const [methods, setMethods] = useState<string[]>([])
  const [methodsLoaded, setMethodsLoaded] = useState(false)
  const [pingInfo, setPingInfo] = useState<{ uptimeMs: number | null; pid: number | null } | null>(null)
  const [probe, setProbe] = useState<AutomationResult | null>(null)
  const [task, setTask] = useState('')
  const [method, setMethod] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])

  const pushLog = useCallback((text: string, tone: LogTone = 'info') => {
    setLogs((previous) => [...previous, { at: now(), tone, text }])
  }, [])

  // 首帧状态 + 订阅状态事件；挂载时跑一次环境自检。
  useEffect(() => {
    let unsubscribe: (() => void) | null = null
    void (async () => {
      const current = await service.getStatus()
      setStatus(current)
      unsubscribe = service.onStatus((next) => setStatus(next))
      const probeResult = await service.probe()
      setProbe(probeResult)
      pushLog(
        probeResult.ok
          ? `环境自检：${probeResult.message}`
          : `环境自检失败：${probeResult.error ?? probeResult.message}`,
        probeResult.ok ? 'ok' : 'err'
      )
    })()
    return () => {
      unsubscribe?.()
    }
  }, [service, pushLog])

  const runControl = useCallback(
    async (action: AgentHostControlAction, label: string) => {
      setBusy(action)
      try {
        const result = await service.control({ action })
        if (result.status) setStatus(result.status)
        if (result.ok) {
          pushLog(`${label}：已下发`, 'ok')
        } else {
          pushLog(`${label}失败：${result.error ?? '未知错误'}`, 'err')
        }
        return result
      } finally {
        setBusy(null)
      }
    },
    [service, pushLog]
  )

  const handleStart = useCallback(() => void runControl('start', '启动控制台'), [runControl])
  const handleStop = useCallback(() => void runControl('stop', '停止控制台'), [runControl])
  const handleRestart = useCallback(() => void runControl('restart', '重新检测'), [runControl])

  const handleCapabilities = useCallback(async () => {
    setBusy('capabilities')
    try {
      const result = await service.control({ action: 'capabilities' })
      if (result.status) setStatus(result.status)
      if (result.ok && Array.isArray(result.methods)) {
        setMethods(result.methods)
        setMethodsLoaded(true)
        pushLog(`能力查询：Host 提供 ${result.methods.length} 个方法`, 'ok')
      } else {
        pushLog(`能力查询失败：${result.error ?? 'Host 未返回方法列表'}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handlePing = useCallback(async () => {
    setBusy('ping')
    try {
      const result = await service.ping()
      setPingInfo({ uptimeMs: result.uptimeMs ?? null, pid: result.pid ?? null })
      pushLog(`ping：pong，pid=${result.pid ?? '未知'}，uptime=${result.uptimeMs ?? '?'}ms`, 'ok')
    } catch (error) {
      pushLog(`ping 失败：${error instanceof Error ? error.message : String(error)}`, 'err')
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleProbe = useCallback(async () => {
    setBusy('probe')
    try {
      const result = await service.probe()
      setProbe(result)
      pushLog(
        result.ok ? `环境自检：${result.message}` : `环境自检失败：${result.error ?? result.message}`,
        result.ok ? 'ok' : 'err'
      )
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleSubmit = useCallback(async () => {
    const targetMethod = method.trim()
    const payload = task.trim()
    if (!targetMethod) {
      pushLog('任务未提交：请填写要调用的 Host 方法名。', 'warn')
      return
    }
    setBusy('rpc')
    try {
      const result = await service.control({ action: 'rpc', method: targetMethod, params: payload })
      if (result.status) setStatus(result.status)
      if (result.ok) {
        pushLog(`RPC ${targetMethod} 成功：${summarizeResponse(result.result) || '无返回值'}`, 'ok')
      } else {
        pushLog(`RPC ${targetMethod} 失败：${result.error ?? 'Host 返回错误'}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, method, task, pushLog])

  const state = status?.state ?? 'stopped'
  const stateLabel = status ? STATE_LABEL[state] : '检测中 …'
  const busyNow = busy !== null

  return (
    <section className={`page${active ? ' active' : ''}`} id="page-harness" data-feature="harness">
      <div className="page-scroll hs-scroll">
        <div className="hs-stack">
          <div className="card hs-card hs-card-1">
            <div className="card-title hs-card-title">AI 托管 · 状态</div>
            <div className={`hs-status-line ${STATE_CLASS[state]}`}>
              <span className="hs-dot" />
              <span className="hs-state-text">{stateLabel}</span>
            </div>
            <div className="hs-status-meta">
              <span>PID：{status?.pid ?? '—'}</span>
              <span>重启：{status?.restarts ?? 0}</span>
              <span>延迟：{status?.lastPingMs != null ? `${status.lastPingMs} ms` : '—'}</span>
              <span className="hs-entry">入口：{status?.entry ?? '—'}</span>
            </div>

            <div className="hs-actions">
              <button type="button" className="btn btn-primary hs-btn-start" onClick={handleStart} disabled={busyNow}>
                打开交互控制台
              </button>
              <button type="button" className="btn hs-btn-stop" onClick={handleStop} disabled={busyNow}>
                停止控制台
              </button>
              <button type="button" className="btn hs-btn-restart" onClick={handleRestart} disabled={busyNow}>
                重新检测
              </button>
              <button type="button" className="btn hs-btn-extra" onClick={handlePing} disabled={busyNow}>
                ping / 延迟
              </button>
              <button type="button" className="btn hs-btn-extra" onClick={handleProbe} disabled={busyNow}>
                环境自检
              </button>
              <button type="button" className="btn hs-btn-extra" onClick={handleCapabilities} disabled={busyNow}>
                获取能力
              </button>
            </div>

            <div className="hs-side">
              {status?.lastError ? <div className="hs-error">最近错误：{status.lastError}</div> : null}
              {methodsLoaded ? (
                methods.length > 0 ? (
                  <div className="hs-methods">
                    {methods.map((name) => (
                      <span key={name} className="hs-chip">{name}</span>
                    ))}
                  </div>
                ) : (
                  <div className="hs-hint">Host 当前未注册额外方法。</div>
                )
              ) : (
                <div className="hs-hint">点击「获取能力」读取 Host 方法列表。</div>
              )}
              {probe ? (
                <div className={`hs-probe ${probe.ok ? 'hs-probe-ok' : 'hs-probe-err'}`}>
                  {probe.ok ? '环境自检通过：' : '环境自检未通过：'}
                  {probe.message}
                  {probe.error ? `（${probe.error}）` : ''}
                </div>
              ) : null}
            </div>
          </div>

          <div className="card hs-card hs-card-2">
            <div className="card-title hs-card-title">任务（与首页任务框同一个入口）</div>
            <p className="hs-note">
              在首页任务框输入纯文本（不是文件、也不是链接）并回车，会自动跳到本页执行；也可以直接在这里输入。AI 的模型 / 密钥 / 接口地址全部取自「设置」页，harness 工作目录 = 程序根目录，AI 可读写文件、执行命令来托管本程序。
            </p>
            <textarea
              className="input hs-textarea"
              value={task}
              onChange={(event) => setTask(event.target.value)}
              placeholder="描述要让 AI 完成的任务，例如：把 downloads 里最新的视频转录并翻译成中文 SRT"
              spellCheck={false}
            />
            <div className="hs-submit-row">
              <button type="button" className="btn btn-primary hs-submit" onClick={handleSubmit} disabled={busyNow}>
                交给 AI 托管
              </button>
              <input
                id="hs-rpc-method"
                className="input hs-method-input"
                list="hs-method-list"
                value={method}
                onChange={(event) => setMethod(event.target.value)}
                placeholder="RPC 方法（可选，host.ping）"
                spellCheck={false}
              />
              <datalist id="hs-method-list">
                {methods.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              {pingInfo ? (
                <span className="hs-ping-meta">
                  上次 ping：{pingInfo.pid != null ? `pid=${pingInfo.pid}，` : ''}
                  {pingInfo.uptimeMs != null ? `运行 ${pingInfo.uptimeMs} ms` : '延迟未回传'}
                </span>
              ) : null}
            </div>
          </div>

          <div className="card hs-card hs-output">
            <div className="card-title hs-card-title">运行输出</div>
            <div className="hs-log">
              {logs.length === 0 ? (
                <div className="hs-log-line hs-hint">等待 Host 状态与任务结果…</div>
              ) : (
                logs.map((entry, index) => (
                  <div className={`hs-log-line hs-${entry.tone}`} key={index}>
                    <span className="hs-log-time">[{entry.at}]</span> {entry.text}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default HarnessPage
