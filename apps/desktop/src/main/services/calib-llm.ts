
import { spawn } from 'node:child_process'
import path from 'node:path'
import { LlmProposer, type CalibProposer } from '@vt/calib/workflow'
import type { LlmChatMessage } from '@vt/shared'
import { CALIB_OUTPUT_MAX } from '../../shared/ai-model-caps'

export interface CalibLlmOptions {
  pythonRoot?: string | null
  pythonExe: string
  pythonArgsPrefix?: readonly string[]
  serverPath: string
  dataDir?: string
  env?: NodeJS.ProcessEnv
}

export interface CalibLlmSettings {
  style: 'rewrite' | 'term'
  maxTokens: number
  temperature: number
  timeoutMs: number
  dataDir: string
}

interface BridgeResponse {
  ok?: boolean
  content?: string
  error?: string
  /** 桥接真正使用的模型名（日志以此为准）。 */
  model?: string
  /** 本次请求是否开启了思考；端点拒绝思考参数时会被桥接降级为 false。 */
  thinking?: boolean
  /** 模型返回的思考链（reasoning_content）。 */
  reasoning?: string
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null
}

export interface CalibReasoningPayload {
  reasoning: string
  thinking: boolean
  fallback: boolean
}

type ReasoningSink = (payload: CalibReasoningPayload) => void

let reasoningSink: ReasoningSink | null = null

/** 主进程把「思考链」接到 UI 事件流；不注册时静默丢弃，不影响作业。 */
export function setCalibReasoningSink(sink: ReasoningSink | null): void {
  reasoningSink = sink
}

const MAX_BRIDGE_OUTPUT = 16 * 1024 * 1024

/**
 * 孤立代理字符（U+D800–U+DFFF 落单）会让 Python 侧 `str.encode('utf-8')` 直接抛
 * `'utf-8' codec can't encode character '\udcXX'`，把整个校准作业打断。
 * 桥接两端都做一次替换式清洗：合法代理对原样保留，落单的换成 U+FFFD。
 */
export function sanitizeLoneSurrogates(text: string): string {
  if (!/[\uD800-\uDFFF]/.test(text)) return text
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[index] + text[index + 1]
        index += 1
      } else {
        out += '\uFFFD'
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD'
    } else {
      out += text[index]
    }
  }
  return out
}

function positiveInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

/**
 * CalibAgent 的 LLM 配置只保留“进程参数 + 非敏感开关”。
 * API 地址、模型与密钥由 Python 侧设置服务读取和执行；主进程不解析旧配置 JSON，
 * 也不把密钥放进 argv、stdout 或渲染层。
 */
export function resolveCalibLlmSettings(options: CalibLlmOptions): CalibLlmSettings {
  const env = options.env ?? process.env
  const dataDir =
    (env.VT_CALIB_LLM_DATA_DIR ?? '').trim() ||
    options.dataDir ||
    (options.pythonRoot ? path.join(options.pythonRoot, 'data') : '')
  const style = (env.VT_CALIB_LLM_STYLE ?? '').toLowerCase().includes('term') ? 'term' : 'rewrite'
  return {
    style,
    maxTokens: positiveInt(env.VT_CALIB_LLM_MAX_TOKENS, 16_384, 512, CALIB_OUTPUT_MAX),
    temperature: Math.max(0, Math.min(1, Number(env.VT_CALIB_LLM_TEMPERATURE ?? 0.2) || 0)),
    timeoutMs: positiveInt(env.VT_CALIB_LLM_TIMEOUT_MS, 180000, 30000, 300000),
    dataDir
  }
}

function bridgeArgs(options: CalibLlmOptions, settings: CalibLlmSettings): string[] {
  const args = [...(options.pythonArgsPrefix ?? []), options.serverPath, '--llm-chat']
  if (settings.dataDir) args.push('--data-dir', settings.dataDir)
  return args
}

/** 单次 LLM 调用走独立的 Python 桥接进程；stdin 传消息，stdout 只回 JSON。 */
function completeViaBridge(
  options: CalibLlmOptions,
  settings: CalibLlmSettings,
  messages: LlmChatMessage[],
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('作业已取消'))
      return
    }

    const child = spawn(options.pythonExe, bridgeArgs(options, settings), {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...options.env,
        // Windows 默认按 ANSI 码页（cp936）解码 stdin：中文提示词会被读成乱码，
        // 偶发落单代理字符还会让 Python 在 encode('utf-8') 时直接崩溃。
        // 桥接协议固定 UTF-8，不继承外部可能存在的非 UTF-8 PYTHONIOENCODING。
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        VT_CALIB_LLM_TIMEOUT_MS: String(settings.timeoutMs)
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const finish = (error: Error | null, content?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(content ?? '')
    }
    const onAbort = (): void => {
      child.kill()
      finish(new Error('作业已取消'))
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, settings.timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => finish(new Error(`LLM 桥接进程启动失败：${error.message}`)))
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > MAX_BRIDGE_OUTPUT) {
        child.kill()
        finish(new Error('LLM 桥接输出超过 16 MiB'))
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8')
    })
    child.on('close', (code) => {
      if (timedOut) {
        finish(new Error(`LLM 请求超时（${settings.timeoutMs}ms）`))
        return
      }
      let payload: BridgeResponse
      try {
        payload = JSON.parse(stdout.trim()) as BridgeResponse
      } catch {
        const detail = stderr.trim().slice(0, 300) || stdout.trim().slice(0, 300)
        finish(new Error(`LLM 桥接返回非 JSON（exit=${code}）：${detail}`))
        return
      }
      if (payload.ok !== true || typeof payload.content !== 'string' || !payload.content.trim()) {
        finish(new Error(sanitizeLoneSurrogates(payload.error || `LLM 桥接失败（exit=${code}）`)))
        return
      }
      // 日志模型名以桥接回包为准（桥接才知道自己真正用了哪个模型），不信本地配置快照。
      const usedModel = typeof payload.model === 'string' ? payload.model.trim() : ''
      if (usedModel) process.env.VT_CALIB_MODEL_LABEL = usedModel
      const reasoning = sanitizeLoneSurrogates(typeof payload.reasoning === 'string' ? payload.reasoning : '').trim()
      if (reasoningSink && (reasoning || payload.thinking === false)) {
        reasoningSink({ reasoning, thinking: payload.thinking === true, fallback: payload.thinking === false })
      }
      finish(null, sanitizeLoneSurrogates(payload.content).trim())
    })

    const request = JSON.stringify({
      messages: messages.map((message) => ({
        role: message.role,
        content: sanitizeLoneSurrogates(message.content)
      })),
      maxTokens: settings.maxTokens,
      temperature: settings.temperature
    })
    child.stdin.end(request)
  })
}

/** 单次 LLM 调用（供校准之外的总结等轻量场景复用）；配置错误由桥接转成可读失败。 */
export function completeLlmChat(
  options: CalibLlmOptions,
  messages: LlmChatMessage[],
  overrides: { maxTokens?: number; temperature?: number; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<string> {
  const base = resolveCalibLlmSettings(options)
  const settings: CalibLlmSettings = {
    style: base.style,
    maxTokens: Math.max(512, Math.min(CALIB_OUTPUT_MAX, overrides.maxTokens ?? base.maxTokens)),
    temperature: Math.max(0, Math.min(1, overrides.temperature ?? base.temperature)),
    timeoutMs: Math.max(30000, Math.min(300000, overrides.timeoutMs ?? base.timeoutMs)),
    dataDir: base.dataDir
  }
  return completeViaBridge(options, settings, messages, overrides.signal)
}

/** 构造真实 API proposer；配置错误由 Python 桥接转成明确的作业失败原因。 */
export function createCalibProposer(options: CalibLlmOptions): CalibProposer {
  const settings = resolveCalibLlmSettings(options)
  return new LlmProposer({
    style: settings.style,
    complete: ({ messages, signal }) => completeViaBridge(options, settings, messages, signal)
  })
}
