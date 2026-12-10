// @version 4.22.5

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Agent Host 入口解析（与打包布局一一对应）。
 *
 * 优先级：
 * 1. `VT_AGENT_HOST_ENTRY`：测试 / 诊断显式覆盖；
 * 2. 打包：`<resources>/app.asar.unpacked/agent-host/agent-host.cjs`，其次 `<appPath>/agent-host/...`，兜底 `<resources>/app/agent-host/...`；
 * 3. 开发：`<appPath>/../agent-host/dist/agent-host.cjs`（apps/desktop → apps/agent-host）；
 * 4. 仓库根兜底：`<cwd>/apps/agent-host/dist/agent-host.cjs`。
 */
export interface HostPathOptions {
  appPath: string
  isPackaged: boolean
  resourcesPath?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export function hostEntryCandidates(options: HostPathOptions): string[] {
  const env = options.env ?? process.env
  const override = (env.VT_AGENT_HOST_ENTRY || '').trim()
  if (override) return [path.resolve(override)]

  const candidates: string[] = []
  if (options.isPackaged) {
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, 'app.asar.unpacked', 'agent-host', 'agent-host.cjs'))
    }
    candidates.push(path.join(options.appPath, 'agent-host', 'agent-host.cjs'))
    if (options.resourcesPath) {
      candidates.push(path.join(options.resourcesPath, 'app', 'agent-host', 'agent-host.cjs'))
    }
  } else {
    candidates.push(path.resolve(options.appPath, '..', 'agent-host', 'dist', 'agent-host.cjs'))
    candidates.push(path.resolve(options.cwd ?? process.cwd(), 'apps', 'agent-host', 'dist', 'agent-host.cjs'))
  }
  return candidates
}

export function resolveAgentHostEntry(options: HostPathOptions): string | null {
  for (const candidate of hostEntryCandidates(options)) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/** Host 哈希文件与入口同目录，固定名 `agent-host.sha256`（内容为小写 hex + 换行）。 */
export function hostHashPathOf(entry: string): string {
  return path.join(path.dirname(entry), 'agent-host.sha256')
}

export function sha256OfFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 校验入口完整性；哈希文件缺失或内容不匹配都返回 false（不静默放行）。 */
export function verifyHostEntry(entry: string): { ok: boolean; expected: string | null; actual: string | null } {
  const hashFile = hostHashPathOf(entry)
  if (!fs.existsSync(entry)) return { ok: false, expected: null, actual: null }
  if (!fs.existsSync(hashFile)) return { ok: false, expected: null, actual: sha256OfFile(entry) }
  const expected = fs.readFileSync(hashFile, 'utf8').trim().split(/\s+/)[0].toLowerCase()
  const actual = sha256OfFile(entry)
  return { ok: Boolean(expected) && expected === actual, expected: expected || null, actual }
}
