// @version 4.22.5

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export interface ScriptSyncItem {
  term: string
  official: string
  confidence?: string
  evidence?: string
}

export interface ScriptSyncOptions {
  scriptPath: string
  pythonRoot: string
  /** 显式覆盖 monolith 路径（VT_CALIB_SCRIPT）。 */
  monolithPath?: string
  sourcePath?: string
  builderPath?: string
  pythonExe?: string
  pythonArgsPrefix?: string[]
  runId?: string
  timeoutMs?: number
  /** 测试用：只改 source 真值，不重建 monolith。 */
  rebuild?: boolean
}

export interface ScriptSyncResult {
  ok: boolean
  added?: number
  skipped?: number
  conflicts?: number
  backup?: string
  error?: string
}

/** R2 完成后把高置信术语回灌权威脚本（source 真值 + 重建 monolith，带备份/回滚）。 */
export function syncCalibScript(items: ScriptSyncItem[], options: ScriptSyncOptions): Promise<ScriptSyncResult> {
  const high = items.filter((item) => (item.confidence ?? '').toLowerCase() === 'high')
  if (!high.length) return Promise.resolve({ ok: true, added: 0, skipped: items.length, conflicts: 0 })

  const args = [
    ...(options.pythonArgsPrefix ?? []),
    options.scriptPath,
    '--items-json',
    JSON.stringify(high),
    '--source',
    options.sourcePath ?? path.join(options.pythonRoot, 'src/calib_core/data/bilingual.py'),
    '--monolith',
    options.monolithPath ?? path.join(options.pythonRoot, 'subtitle_calib_merged.py'),
    '--builder',
    options.builderPath ?? path.join(options.pythonRoot, 'scripts/dev/build_calib_monolith.py'),
    '--run-id',
    options.runId ?? ''
  ]
  if (options.rebuild === false) args.push('--no-rebuild')
  const lockPath = path.join(options.pythonRoot, 'subtitle_calib_merged.py.r2sync.lock')
  let lockFd: number
  try {
    lockFd = fs.openSync(lockPath, 'wx')
  } catch {
    return Promise.resolve({ ok: false, error: `脚本回灌被占用：${lockPath}` })
  }
  const release = (): void => {
    try {
      fs.closeSync(lockFd)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
  return new Promise((resolve) => {
    const finish = (result: ScriptSyncResult): void => {
      release()
      resolve(result)
    }
    const child = spawn(options.pythonExe ?? process.env.VT_PYTHON_EXE ?? 'py', args, {
      cwd: options.pythonRoot,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', VT_NO_SYNC: '1' }
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, error: '脚本回灌超时' })
    }, options.timeoutMs ?? 15 * 60_000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      finish({ ok: false, error: error.message })
    })
    child.on('close', () => {
      clearTimeout(timer)
      const line = stdout
        .split(/\r?\n/)
        .reverse()
        .find((item) => item.startsWith('__SYNC_RESULT__'))
      if (!line) {
        finish({ ok: false, error: (stderr || stdout).trim().slice(-800) || '脚本回灌无结果' })
        return
      }
      try {
        const parsed = JSON.parse(line.slice('__SYNC_RESULT__'.length)) as ScriptSyncResult
        finish({ ...parsed, ok: parsed.ok === true })
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })
  })
}
