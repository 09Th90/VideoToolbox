/**
 * AI 托管页（底部导航）。
 *
 * 主通道（外部 DeepSeek Harness / dsh，通过 window.harness 独立平面）：
 * - 自动探测：VT_HARNESS_DIR > data/harness_config.json > <程序根>\harness > ../视频工具箱/harness；
 * - 打开交互控制台 / 停止控制台：启动或停止 `dsh web --no-open --host 127.0.0.1 --port <port>` 并用默认浏览器打开带令牌地址；
 * - 交给 AI 托管：调用 `dsh --profile headless <任务>`，实时把 reasoning 流推到「运行输出」；
 *
 * 折叠诊断区（底层校准 RPC Host，window.agentHost）：保留 ping / 获取能力 / 手动 RPC 透传。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type {
  AgentHostStatus,
  AutomationResult
} from '../../../../shared/contracts/app'
import type {
  HarnessLogTone,
  HarnessState,
  HarnessStatus
} from '../../../../shared/harness-contract'
import { createHarnessApi, type HarnessApiBoundary } from './api'
import './styles/harness.css'

interface LogEntry {
  at: string
  tone: HarnessLogTone
  text: string
}

const HARNESS_STATE_LABEL: Record<HarnessState, string> = {
  ready: '就绪',
  missing: '未找到',
  no_node: '缺少 Node',
  not_installed: '未安装依赖',
  no_launcher: '未构建',
  disabled: '已禁用'
}

const HARNESS_STATE_CLASS: Record<HarnessState, string> = {
  ready: 'hs-state-ok',
  missing: 'hs-state-err',
  no_node: 'hs-state-err',
  not_installed: 'hs-state-err',
  no_launcher: 'hs-state-err',
  disabled: 'hs-state-stopped'
}

const SOURCE_LABEL: Record<HarnessStatus['source'], string> = {
  env: '环境变量 VT_HARNESS_DIR',
  config: 'harness_config.json',
  appRoot: '软件目录自动链接',
  sibling: '同级目录自动回退',
  missing: '未定位'
}

const HOST_STATE_LABEL: Record<AgentHostStatus['state'], string> = {
  stopped: '已停止',
  starting: '启动中',
  ready: '就绪',
  restarting: '重启中',
  failed: '失败'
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

  // 防止 React StrictMode 双挂载导致重复跑环境自检、打印两条相同日志
  const didInitRef = useRef(false)

  const [harness, setHarness] = useState<HarnessStatus | null>(null)
  const [hostStatus, setHostStatus] = useState<AgentHostStatus | null>(null)
  const [methods, setMethods] = useState<string[]>([])
  const [methodsLoaded, setMethodsLoaded] = useState(false)
  const [pingInfo, setPingInfo] = useState<{ uptimeMs: number | null; pid: number | null } | null>(null)
  const [probe, setProbe] = useState<AutomationResult | null>(null)
  const [task, setTask] = useState('')
  const [method, setMethod] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])

  const pushLog = useCallback((text: string, tone: HarnessLogTone = 'info') => {
    setLogs((previous) => [...previous, { at: now(), tone, text }])
  }, [])

  useEffect(() => {
    const unsubHarnessStatus = service.onHarnessStatus((next) => setHarness(next))
    const unsubHarnessLog = service.onHarnessLog((event) => {
      setLogs((previous) => [...previous, event])
    })
    const unsubHostStatus = service.onStatus((next) => setHostStatus(next))

    if (!didInitRef.current) {
      didInitRef.current = true
      void (async () => {
        const [harnessRes, currentHost, probeResult] = await Promise.all([
          service.harnessCommand({ action: 'probe' }),
          service.getStatus(),
          service.probe()
        ])
        setHarness(harnessRes.status)
        setHostStatus(currentHost)
        setProbe(probeResult)
        pushLog(
          harnessRes.ok
            ? `外部 harness：${harnessRes.status.detail}（${SOURCE_LABEL[harnessRes.status.source]}）`
            : `外部 harness：${harnessRes.status.detail}`,
          harnessRes.ok ? 'ok' : 'warn'
        )
        pushLog(
          probeResult.ok
            ? `环境自检：${probeResult.message}`
            : `环境自检失败：${probeResult.error ?? probeResult.message}`,
          probeResult.ok ? 'ok' : 'err'
        )
      })()
    }

    return () => {
      unsubHarnessStatus()
      unsubHarnessLog()
      unsubHostStatus()
    }
  }, [service, pushLog])

  const handleOpenWeb = useCallback(async () => {
    setBusy('openWeb')
    try {
      const res = await service.harnessCommand({ action: 'openWeb' })
      setHarness(res.status)
      if (res.ok) {
        pushLog(`交互控制台已就绪：${res.url ?? res.status.webUrl}`, 'ok')
      } else {
        pushLog(`打开交互控制台失败：${res.error ?? res.status.detail}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleStopWeb = useCallback(async () => {
    setBusy('stopWeb')
    try {
      const res = await service.harnessCommand({ action: 'stopWeb' })
      setHarness(res.status)
      if (!res.ok) pushLog(`停止控制台失败：${res.error ?? '未知错误'}`, 'err')
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleReprobe = useCallback(async () => {
    setBusy('probeHarness')
    try {
      const res = await service.harnessCommand({ action: 'probe' })
      setHarness(res.status)
      pushLog(
        `重新检测：${res.status.detail}（${SOURCE_LABEL[res.status.source]}）`,
        res.ok ? 'ok' : 'warn'
      )
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleProbeEnv = useCallback(async () => {
    setBusy('probeEnv')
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

  const handleRunTask = useCallback(async () => {
    const payload = task.trim()
    if (!payload) {
      pushLog('任务未提交：请输入要交给 AI 托管的任务内容。', 'warn')
      return
    }
    setBusy('runTask')
    try {
      const res = await service.harnessCommand({ action: 'runTask', task: payload })
      setHarness(res.status)
      if (!res.ok) {
        pushLog(`任务失败：${res.error ?? '未知错误'}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, task, pushLog])

  const handleStopTask = useCallback(async () => {
    const res = await service.harnessCommand({ action: 'stopTask' })
    setHarness(res.status)
  }, [service])

  const handleHostPing = useCallback(async () => {
    setBusy('ping')
    try {
      const result = await service.ping()
      setPingInfo({ uptimeMs: result.uptimeMs ?? null, pid: result.pid ?? null })
      pushLog(`Host ping：pong，pid=${result.pid ?? '未知'}，uptime=${result.uptimeMs ?? '?'}ms`, 'ok')
    } catch (error) {
      pushLog(`Host ping 失败：${error instanceof Error ? error.message : String(error)}`, 'err')
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleHostCapabilities = useCallback(async () => {
    setBusy('capabilities')
    try {
      const result = await service.control({ action: 'capabilities' })
      if (result.status) setHostStatus(result.status)
      if (result.ok && Array.isArray(result.methods)) {
        setMethods(result.methods)
        setMethodsLoaded(true)
        pushLog(`Host 能力查询：提供 ${result.methods.length} 个方法`, 'ok')
      } else {
        pushLog(`Host 能力查询失败：${result.error ?? '未返回方法列表'}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, pushLog])

  const handleHostRpc = useCallback(async () => {
    const targetMethod = method.trim()
    if (!targetMethod) {
      pushLog('RPC 未提交：请填写要调用的 Host 方法名。', 'warn')
      return
    }
    setBusy('rpc')
    try {
      const result = await service.control({ action: 'rpc', method: targetMethod, params: task.trim() })
      if (result.status) setHostStatus(result.status)
      if (result.ok) {
        pushLog(`RPC ${targetMethod} 成功：${summarizeResponse(result.result) || '无返回值'}`, 'ok')
      } else {
        pushLog(`RPC ${targetMethod} 失败：${result.error ?? 'Host 返回错误'}`, 'err')
      }
    } finally {
      setBusy(null)
    }
  }, [service, method, task, pushLog])

  const hState = harness?.state ?? 'missing'
  const hLabel = harness ? HARNESS_STATE_LABEL[hState] : '检测中…'
  const busyNow = busy !== null
  const isTaskRunning = Boolean(harness?.runningTask) || busy === 'runTask'

  return (
    <section className={`page${active ? ' active' : ''}`} id="page-harness" data-feature="harness">
      <div className="page-scroll hs-scroll">
        <div className="hs-stack">
          <div className="card hs-card hs-card-1">
            <div className="card-title hs-card-title">AI 托管 · 外部 Harness 状态</div>
            <div className={`hs-status-line ${HARNESS_STATE_CLASS[hState]}`}>
              <span className="hs-dot" />
              <span className="hs-state-text">{hLabel}</span>
              {harness?.webAlive ? (
                <span className="hs-badge-ok">控制台运行中{harness.webPid ? `（PID ${harness.webPid}）` : ''}</span>
              ) : (
                <span className="hs-badge-dim">控制台未启动</span>
              )}
            </div>
            <div className="hs-status-meta">
              <span>来源：{harness ? SOURCE_LABEL[harness.source] : '—'}</span>
              <span className="hs-entry" title={harness?.dir ?? ''}>目录：{harness?.dir || '—'}</span>
              {harness?.webUrl ? (
                <span className="hs-entry" title={harness.webUrl}>地址：{harness.webUrl}</span>
              ) : null}
            </div>

            <div className="hs-actions">
              <button type="button" className="btn btn-primary hs-btn-start" onClick={handleOpenWeb} disabled={busyNow}>
                打开交互控制台
              </button>
              <button type="button" className="btn hs-btn-stop" onClick={handleStopWeb} disabled={busyNow}>
                停止控制台
              </button>
              <button type="button" className="btn hs-btn-restart" onClick={handleReprobe} disabled={busyNow}>
                重新检测
              </button>
              <button type="button" className="btn hs-btn-extra" onClick={handleProbeEnv} disabled={busyNow}>
                环境自检
              </button>
            </div>

            <div className="hs-side">
              {harness?.lastError ? <div className="hs-error">最近错误：{harness.lastError}</div> : null}
              {harness ? <div className="hs-hint">{harness.detail}</div> : null}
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
            <div className="card-title hs-card-title">任务（直接调用外部 harness）</div>
            <p className="hs-note">
              将软件目录下的 <code>harness</code> 文件夹（或同级目录）自动链接，调用 <code>dsh --profile headless</code> 执行自然语言任务。模型 / 密钥 / 接口地址全部同步自「设置」页，不修改 <code>harness</code> 目录。
            </p>
            <textarea
              className="input hs-textarea"
              value={task}
              onChange={(event) => setTask(event.target.value)}
              placeholder="描述要让 AI 完成的任务，例如：检查 downloads 里最新的视频并生成中文 SRT"
              spellCheck={false}
            />
            <div className="hs-submit-row">
              <button type="button" className="btn btn-primary hs-submit" onClick={handleRunTask} disabled={busyNow || isTaskRunning}>
                {isTaskRunning ? '执行中…' : '交给 AI 托管'}
              </button>
              {isTaskRunning ? (
                <button type="button" className="btn hs-btn-extra" onClick={handleStopTask}>
                  停止任务
                </button>
              ) : null}
            </div>
          </div>

          <div className="card hs-card hs-output">
            <div className="card-title hs-card-title">运行输出</div>
            <div className="hs-log">
              {logs.length === 0 ? (
                <div className="hs-log-line hs-hint">等待 harness 状态与任务结果…</div>
              ) : (
                logs.map((entry, index) => (
                  <div className={`hs-log-line hs-${entry.tone}`} key={index}>
                    <span className="hs-log-time">[{entry.at}]</span> {entry.text}
                  </div>
                ))
              )}
            </div>
          </div>

          <details className="card hs-card hs-diag">
            <summary className="hs-diag-summary">
              底层校准 Host 诊断（vt-agent-host：{hostStatus ? HOST_STATE_LABEL[hostStatus.state] : '—'}
              {hostStatus?.pid ? ` · PID ${hostStatus.pid}` : ''}）
            </summary>
            <div className="hs-diag-body">
              <div className="hs-actions">
                <button type="button" className="btn hs-btn-extra" onClick={handleHostPing} disabled={busyNow}>
                  ping / 延迟
                </button>
                <button type="button" className="btn hs-btn-extra" onClick={handleHostCapabilities} disabled={busyNow}>
                  获取能力
                </button>
                <input
                  id="hs-rpc-method"
                  className="input hs-method-input"
                  list="hs-method-list"
                  value={method}
                  onChange={(event) => setMethod(event.target.value)}
                  placeholder="RPC 方法（如 host.ping）"
                  spellCheck={false}
                />
                <datalist id="hs-method-list">
                  {methods.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <button type="button" className="btn hs-btn-extra" onClick={handleHostRpc} disabled={busyNow}>
                  调用 RPC
                </button>
                {pingInfo ? (
                  <span className="hs-ping-meta">
                    上次 ping：{pingInfo.pid != null ? `pid=${pingInfo.pid}，` : ''}
                    {pingInfo.uptimeMs != null ? `运行 ${pingInfo.uptimeMs} ms` : '延迟未回传'}
                  </span>
                ) : null}
              </div>
              {methodsLoaded && methods.length > 0 ? (
                <div className="hs-methods">
                  {methods.map((name) => (
                    <span key={name} className="hs-chip">{name}</span>
                  ))}
                </div>
              ) : null}
            </div>
          </details>
        </div>
      </div>
    </section>
  )
}

export default HarnessPage
