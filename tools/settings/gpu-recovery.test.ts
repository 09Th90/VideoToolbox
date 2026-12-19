// @version 4.24.0

/**
 * 渲染进程崩溃后的 GPU 自动降级状态模块。
 * 纯逻辑 + 临时目录，不启动 Electron。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  GPU_RECOVERY_FILE,
  GPU_RECOVERY_THRESHOLD,
  GPU_RECOVERY_WINDOW_MS,
  gpuRecoveryFile,
  readGpuRecoveryState,
  recordRendererCrash,
  resolveGpuMode
} from '../../apps/desktop/src/main/services/gpu-recovery'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-gpu-recovery-'))
}

test('状态文件不存在：返回默认值，不抛异常', () => {
  const dir = tempDir()
  const state = readGpuRecoveryState(dir)
  assert.deepEqual(state, { version: 1, crashes: [], gpuDisabled: false })
})

test('状态文件损坏 / 字段非法：回退默认值', () => {
  const dir = tempDir()
  fs.writeFileSync(gpuRecoveryFile(dir), '{not json', 'utf8')
  assert.deepEqual(readGpuRecoveryState(dir), { version: 1, crashes: [], gpuDisabled: false })

  fs.writeFileSync(
    gpuRecoveryFile(dir),
    JSON.stringify({ version: 1, crashes: [1, 'x', null, 2], gpuDisabled: 'yes' }),
    'utf8'
  )
  const state = readGpuRecoveryState(dir)
  assert.deepEqual(state.crashes, [1, 2])
  assert.equal(state.gpuDisabled, false)
})

test('单次崩溃不降级，10 分钟内第二次崩溃触发 gpuDisabled', () => {
  const dir = tempDir()
  const t0 = 1_800_000_000_000
  const first = recordRendererCrash(dir, t0)
  assert.equal(first.count, 1)
  assert.equal(first.gpuDisabled, false)
  assert.equal(readGpuRecoveryState(dir).gpuDisabled, false)

  const second = recordRendererCrash(dir, t0 + 60_000)
  assert.equal(second.count, GPU_RECOVERY_THRESHOLD)
  assert.equal(second.gpuDisabled, true)
  const state = readGpuRecoveryState(dir)
  assert.equal(state.gpuDisabled, true)
  assert.deepEqual(state.crashes, [t0, t0 + 60_000])
})

test('超过 10 分钟的旧崩溃会被裁剪，不累计到阈值', () => {
  const dir = tempDir()
  const t0 = 1_800_000_000_000
  recordRendererCrash(dir, t0)
  const later = t0 + GPU_RECOVERY_WINDOW_MS + 1
  const result = recordRendererCrash(dir, later)
  assert.equal(result.count, 1)
  assert.equal(result.gpuDisabled, false)
  assert.deepEqual(readGpuRecoveryState(dir).crashes, [later])
})

test('降级标记一旦置位会持久保留（即使窗口内次数已过期）', () => {
  const dir = tempDir()
  const t0 = 1_800_000_000_000
  recordRendererCrash(dir, t0)
  recordRendererCrash(dir, t0 + 1)
  const later = t0 + GPU_RECOVERY_WINDOW_MS * 2
  const result = recordRendererCrash(dir, later)
  assert.equal(result.gpuDisabled, true)
  assert.equal(readGpuRecoveryState(dir).gpuDisabled, true)
})

test('resolveGpuMode 优先级：VT_DISABLE_GPU > VT_FORCE_GPU > 持久降级', () => {
  const dir = tempDir()
  assert.equal(resolveGpuMode(dir, {}).reason, 'default')
  assert.equal(resolveGpuMode(dir, {}).disableHardwareAcceleration, false)

  recordRendererCrash(dir, 1000)
  recordRendererCrash(dir, 1001)
  const auto = resolveGpuMode(dir, {})
  assert.deepEqual(auto, { disableHardwareAcceleration: true, reason: 'auto' })

  const forcedGpu = resolveGpuMode(dir, { VT_FORCE_GPU: '1' })
  assert.deepEqual(forcedGpu, { disableHardwareAcceleration: false, reason: 'force-gpu' })

  const forcedDisable = resolveGpuMode(dir, { VT_DISABLE_GPU: '1', VT_FORCE_GPU: '1' })
  assert.deepEqual(forcedDisable, { disableHardwareAcceleration: true, reason: 'env' })
})

test('写入失败不抛异常，仍返回判定结果', () => {
  const root = tempDir()
  const fileAsDir = path.join(root, 'not-a-dir')
  fs.writeFileSync(fileAsDir, 'x', 'utf8')
  const result = recordRendererCrash(fileAsDir, 1_800_000_000_000)
  assert.equal(result.count, 1)
  assert.equal(result.gpuDisabled, false)
  assert.equal(fs.existsSync(path.join(fileAsDir, GPU_RECOVERY_FILE)), false)
  assert.equal(resolveGpuMode(fileAsDir, {}).reason, 'default')
})