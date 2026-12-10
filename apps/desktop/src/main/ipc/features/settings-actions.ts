// @version 4.22.5

/**
 * 功能：设置页一次性动作（settings:action）。
 *
 * 这里只负责把 Electron 能力（对话框 / 资源管理器 / 文件系统 / 网络）注入
 * services/settings-actions，业务判断全部留在那个纯函数模块里，便于单测。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app, dialog, shell } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { PYTHON_ROOT_ENV } from '../../services/python-cli'
import { resolveDependencyPaths } from '../../services/dependency-resolver'
import { probeDependencies } from '../../services/dependency-probe'
import { programRoot } from '../../services/portable-paths'
import { createSettingsActions, type SettingsActionDeps, type SettingsActions } from '../../services/settings-actions'
import { getSyncService } from '../../services/sync-runtime'
import type { FeatureIpcHandlers } from '../registry'
import { revealPath } from './reveal'

function dataRootOf(): string {
  const fromEnv = (process.env.VT_DATA_ROOT ?? '').trim()
  if (fromEnv) return path.resolve(fromEnv)
  return path.join(app.getPath('userData'), 'data')
}

function pythonRootOf(): string {
  return (process.env[PYTHON_ROOT_ENV] ?? '').trim()
}

function browserCookiePaths(): SettingsActionDeps['browserCookiePaths'] extends () => infer R ? R : never {
  const local = process.env.LOCALAPPDATA ?? ''
  const roaming = process.env.APPDATA ?? ''
  const list: { browser: 'edge' | 'chrome' | 'firefox'; path: string }[] = []
  if (local) {
    list.push({ browser: 'edge', path: path.join(local, 'Microsoft', 'Edge', 'User Data', 'Default', 'Network', 'Cookies') })
    list.push({ browser: 'chrome', path: path.join(local, 'Google', 'Chrome', 'User Data', 'Default', 'Network', 'Cookies') })
  }
  if (roaming) {
    list.push({ browser: 'firefox', path: path.join(roaming, 'Mozilla', 'Firefox', 'Profiles') })
  }
  return list
}

const defaultDeps: SettingsActionDeps = {
  dataRoot: dataRootOf,
  engineWorkdir: () => path.join(dataRootOf(), 'VideoCaptioner', 'work-dir'),
  pythonRoot: pythonRootOf,
  programRoot,
  currentVersion: () => app.getVersion(),
  pickDirectory: async (title) => {
    const result = await dialog.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  },
  showInFolder: async (target) => {
    // 设置页会先写文件再定位（如 cookies.txt），同样要走「新文件缓冲」。
    const result = await revealPath(target, {
      showItemInFolder: (path) => shell.showItemInFolder(path),
      openPath: (path) => shell.openPath(path)
    })
    return result === 'ok' ? '' : '目标不存在，无法定位：' + target
  },
  readText: (target) => {
    try {
      return fs.readFileSync(target, 'utf8')
    } catch {
      return null
    }
  },
  writeText: (target, text) => {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text, 'utf8')
  },
  ensureDir: (target) => {
    fs.mkdirSync(target, { recursive: true })
  },
  copyFile: (from, to) => {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  },
  exists: (target) => fs.existsSync(target),
  fetchJson: async (url) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { accept: 'application/json', 'user-agent': 'video-toolbox-update-check' }
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } finally {
      clearTimeout(timer)
    }
  },
  updateFeed: () => (process.env.VT_UPDATE_FEED ?? '').trim(),
  browserCookiePaths,
  // 环境体检：只读路径 + --version，不改任何东西。
  probeDependencies: async () => {
    const paths = resolveDependencyPaths({
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      explicit: { dataRoot: programRoot() }
    })
    return probeDependencies({ paths })
  },
  // 同步通道：真实实现是子进程桥；这里只暴露 status / pull 两个窄口。
  sync: {
    status: () => getSyncService().status(),
    pull: (channel) => getSyncService().pull(channel)
  }
}

export interface SettingsActionFeatureDeps {
  readonly actions?: SettingsActions
}

export function createSettingsActionHandlers(deps: SettingsActionFeatureDeps = {}): FeatureIpcHandlers {
  const actions = deps.actions ?? createSettingsActions(defaultDeps)
  return {
    [IPC_CHANNELS.settingsAction]: (_event, request) => actions.run(request)
  } satisfies FeatureIpcHandlers
}

export const settingsActionHandlers = createSettingsActionHandlers()
