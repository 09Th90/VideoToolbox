// @version 4.24.0

/**
 * 渲染进程崩溃后的 GPU 自动降级状态（`<userData>/gpu-recovery.json`）。
 *
 * 背景：渲染进程原生崩溃（reason=crashed）无法被 JS 捕获，现有主进程自愈只能整页重载。
 * 日志与系统事件指向显卡 / 虚拟显示驱动不稳，因此把「10 分钟内非正常退出 ≥2 次」
 * 记为需要降级；下次启动在 app ready 之前关闭硬件加速（软件渲染）兜底。
 *
 * 优先级（见 resolveGpuMode）：
 *   1. VT_DISABLE_GPU=1 强制关闭硬件加速；
 *   2. VT_FORCE_GPU=1 强制开启（覆盖自动降级，排障用）；
 *   3. 状态文件 gpuDisabled=true 自动降级。
 * 恢复硬件加速：删除状态文件，或用 VT_FORCE_GPU=1 启动一次后删除文件。
 */
import fs from 'node:fs'
import path from 'node:path'

export const GPU_RECOVERY_FILE = 'gpu-recovery.json'
export const GPU_RECOVERY_VERSION = 1
/** 统计窗口：10 分钟内的非正常退出参与判定。 */
export const GPU_RECOVERY_WINDOW_MS = 10 * 60 * 1000
/** 同一窗口内累计 2 次即触发下次启动自动降级。 */
export const GPU_RECOVERY_THRESHOLD = 2
/** 状态文件里最多保留的崩溃时间戳数量，防止文件无限增长。 */
const MAX_STORED_CRASHES = 50

export interface GpuRecoveryState {
  version: 1
  crashes: number[]
  gpuDisabled: boolean
}

export interface GpuRecoveryCrashResult {
  /** 最近 10 分钟窗口内的崩溃次数（含本次）。 */
  count: number
  gpuDisabled: boolean
}

export type GpuMode =
  | { disableHardwareAcceleration: false; reason: 'default' | 'force-gpu' }
  | { disableHardwareAcceleration: true; reason: 'env' | 'auto' }

export function defaultGpuRecoveryState(): GpuRecoveryState {
  return { version: GPU_RECOVERY_VERSION, crashes: [], gpuDisabled: false }
}

export function gpuRecoveryFile(userDataDir: string): string {
  return path.join(userDataDir, GPU_RECOVERY_FILE)
}

/** 读取状态：文件缺失 / 损坏 / 字段非法时静默回退默认值，绝不抛异常。 */
export function readGpuRecoveryState(userDataDir: string): GpuRecoveryState {
  try {
    const raw = fs.readFileSync(gpuRecoveryFile(userDataDir), 'utf8')
    const parsed = JSON.parse(raw) as Partial<GpuRecoveryState> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultGpuRecoveryState()
    }
    const crashes = Array.isArray(parsed.crashes)
      ? parsed.crashes
          .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
          .slice(-MAX_STORED_CRASHES)
      : []
    return {
      version: GPU_RECOVERY_VERSION,
      crashes,
      gpuDisabled: parsed.gpuDisabled === true
    }
  } catch {
    return defaultGpuRecoveryState()
  }
}

/**
 * 记录一次渲染进程非正常退出。
 * 只保留 [now - 10min, now] 内的记录；窗口内达到阈值后置 gpuDisabled=true（永久保留，直到手动清除）。
 * 写盘失败不影响调用方（主进程日志仍会记录次数）。
 */
export function recordRendererCrash(
  userDataDir: string,
  now: number = Date.now()
): GpuRecoveryCrashResult {
  const state = readGpuRecoveryState(userDataDir)
  const kept = state.crashes.filter(
    (ts) => ts <= now && now - ts <= GPU_RECOVERY_WINDOW_MS
  )
  kept.push(now)
  const crashes = kept.slice(-MAX_STORED_CRASHES)
  const gpuDisabled = state.gpuDisabled || crashes.length >= GPU_RECOVERY_THRESHOLD
  const next: GpuRecoveryState = { version: GPU_RECOVERY_VERSION, crashes, gpuDisabled }
  try {
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.writeFileSync(gpuRecoveryFile(userDataDir), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch {
    /* 状态写盘失败：本次仍返回判定结果，下次启动不降级，但不阻断崩溃重载 */
  }
  return { count: crashes.length, gpuDisabled }
}

/** 解析启动时的硬件加速策略（必须在 app ready 之前调用）。 */
export function resolveGpuMode(
  userDataDir: string,
  env: NodeJS.ProcessEnv = process.env
): GpuMode {
  if (env['VT_DISABLE_GPU'] === '1') {
    return { disableHardwareAcceleration: true, reason: 'env' }
  }
  if (env['VT_FORCE_GPU'] === '1') {
    return { disableHardwareAcceleration: false, reason: 'force-gpu' }
  }
  if (readGpuRecoveryState(userDataDir).gpuDisabled) {
    return { disableHardwareAcceleration: true, reason: 'auto' }
  }
  return { disableHardwareAcceleration: false, reason: 'default' }
}