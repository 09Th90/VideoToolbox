
/**
 * 运行期路径收口：数据目录解析 / 旧配置迁移 / Electron 路径设置。
 * 纯函数 + 假 app，不启动 Electron。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  applyPortablePaths,
  migrateLegacyUserData,
  resolvePluginsDir,
  resolvePortableBase,
  type PortablePathApp
} from '../../apps/desktop/src/main/services/portable-paths'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function write(file: string, text = 'x'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

function fakeApp(options: {
  legacyUserData: string
  appPath: string
  exePath: string
  isPackaged: boolean
}): PortablePathApp & { current: () => Record<string, string> } {
  const paths: Record<string, string> = { userData: options.legacyUserData }
  return {
    isPackaged: options.isPackaged,
    getAppPath: () => options.appPath,
    getPath: (name: 'exe' | 'userData') => {
      if (name === 'exe') return options.exePath
      return paths.userData
    },
    setPath: (name: string, value: string) => {
      paths[name] = value
    },
    current: () => paths
  }
}

test('数据基目录：VT_DATA_ROOT 优先', () => {
  const root = resolvePortableBase({
    isPackaged: true,
    appPath: 'D:/app',
    exePath: 'D:/app/视频工具箱.exe',
    env: { VT_DATA_ROOT: 'E:/portable-data' } as NodeJS.ProcessEnv
  })
  assert.equal(root, path.resolve('E:/portable-data'))
})

test('数据基目录：打包态取 exe 所在目录', () => {
  const root = resolvePortableBase({
    isPackaged: true,
    appPath: 'D:/app/resources/app.asar',
    exePath: 'D:/app/视频工具箱.exe',
    env: {} as NodeJS.ProcessEnv
  })
  assert.equal(root, path.resolve('D:/app'))
})

test('数据基目录：开发态从 apps/desktop 回到仓库根', () => {
  const root = resolvePortableBase({
    isPackaged: false,
    appPath: 'D:/repo/apps/desktop',
    exePath: 'D:/repo/node_modules/electron/dist/electron.exe',
    env: {} as NodeJS.ProcessEnv
  })
  assert.equal(root, path.resolve('D:/repo'))
})

test('旧用户数据迁移：只搬配置与小 JSON，不搬媒体作业和缩略图缓存', () => {
  const base = tempDir('vt-paths-migrate-')
  const legacy = path.join(base, 'legacy')
  const target = path.join(base, 'userData')
  try {
    write(path.join(legacy, 'config.json'), '{"v":1}')
    write(path.join(legacy, 'settings.json'), '{"s":1}')
    write(path.join(legacy, 'calib-jobs', 'job1', 'meta.json'), '{}')
    write(path.join(legacy, 'data', 'live_overlay.json'), '{}')
    write(path.join(legacy, 'data', 'media_jobs', 'job1', 'huge.bin'), 'x')
    write(path.join(legacy, 'data', 'thumb_cache', 'a.jpg'), 'x')
    write(path.join(legacy, 'Cache', 'junk.bin'), 'x')

    const migrated = migrateLegacyUserData(target, legacy)

    assert.deepEqual(
      [...migrated].sort(),
      ['calib-jobs', 'config.json', path.join('data', 'live_overlay.json'), 'settings.json'].sort()
    )
    assert.equal(fs.readFileSync(path.join(target, 'config.json'), 'utf8'), '{"v":1}')
    assert.ok(fs.existsSync(path.join(target, 'calib-jobs', 'job1', 'meta.json')))
    assert.ok(fs.existsSync(path.join(target, 'data', 'live_overlay.json')))
    assert.ok(!fs.existsSync(path.join(target, 'data', 'media_jobs')))
    assert.ok(!fs.existsSync(path.join(target, 'data', 'thumb_cache')))
    assert.ok(!fs.existsSync(path.join(target, 'Cache')))
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('已存在的目标文件不被旧配置覆盖', () => {
  const base = tempDir('vt-paths-no-overwrite-')
  const legacy = path.join(base, 'legacy')
  const target = path.join(base, 'userData')
  try {
    write(path.join(legacy, 'config.json'), '{"old":true}')
    write(path.join(target, 'config.json'), '{"new":true}')
    const migrated = migrateLegacyUserData(target, legacy)
    assert.deepEqual(migrated, [])
    assert.equal(fs.readFileSync(path.join(target, 'config.json'), 'utf8'), '{"new":true}')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('applyPortablePaths：程序目录的 data_dir.txt 把数据根改到别的盘', () => {
  const base = tempDir('vt-paths-pointer-')
  const repo = path.join(base, 'repo')
  const target = path.join(base, 'other-disk')
  write(path.join(repo, 'data_dir.txt'), `${target}\n`)
  const app = fakeApp({
    legacyUserData: path.join(base, 'legacy'),
    appPath: path.join(repo, 'apps', 'desktop'),
    exePath: path.join(repo, 'electron.exe'),
    isPackaged: false
  })
  const env = {} as NodeJS.ProcessEnv
  try {
    const result = applyPortablePaths(app, env)
    assert.equal(result.baseRoot, target)
    assert.equal(result.userData, path.join(target, 'userData'))
    assert.equal(env.VT_DATA_ROOT, target)
    assert.ok(fs.existsSync(path.join(target, 'data')))
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('applyPortablePaths：显式 VT_DATA_ROOT 优先于 data_dir.txt', () => {
  const base = tempDir('vt-paths-pointer-env-')
  const repo = path.join(base, 'repo')
  const pointed = path.join(base, 'pointed')
  const explicit = path.join(base, 'explicit')
  write(path.join(repo, 'data_dir.txt'), `${pointed}\n`)
  const app = fakeApp({
    legacyUserData: path.join(base, 'legacy'),
    appPath: path.join(repo, 'apps', 'desktop'),
    exePath: path.join(repo, 'electron.exe'),
    isPackaged: false
  })
  const env = { VT_DATA_ROOT: explicit } as NodeJS.ProcessEnv
  try {
    const result = applyPortablePaths(app, env)
    assert.equal(result.baseRoot, path.resolve(explicit))
    assert.equal(env.VT_DATA_ROOT, path.resolve(explicit))
    assert.equal(fs.existsSync(pointed), false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('applyPortablePaths：userData/sessionData/temp 全部改道，并同步 TEMP 环境变量', () => {
  const base = tempDir('vt-paths-apply-')
  const legacy = path.join(base, 'legacy')
  write(path.join(legacy, 'config.json'), '{"v":1}')
  const app = fakeApp({
    legacyUserData: legacy,
    appPath: path.join(base, 'repo', 'apps', 'desktop'),
    exePath: path.join(base, 'repo', 'electron.exe'),
    isPackaged: false
  })
  const env = { TEMP: path.join(base, 'system-temp') } as NodeJS.ProcessEnv
  try {
    fs.mkdirSync(env.TEMP as string, { recursive: true })
    const result = applyPortablePaths(app, env)

    assert.equal(result.baseRoot, path.join(base, 'repo'))
    assert.equal(result.userData, path.join(base, 'repo', 'userData'))
    assert.equal(app.current().userData, result.userData)
    assert.equal(app.current().sessionData, result.userData)
    assert.equal(app.current().temp, result.temp)
    assert.equal(env.TEMP, result.temp)
    assert.equal(env.TMP, result.temp)
    assert.equal(env.TMPDIR, result.temp)
    assert.equal(env.VT_DATA_ROOT, path.join(base, 'repo'))
    assert.ok(fs.existsSync(path.join(result.baseRoot, 'data')))
    assert.ok(fs.existsSync(path.join(result.baseRoot, 'logs')))
    assert.ok(fs.existsSync(path.join(result.baseRoot, '.cache')))
    assert.ok(fs.existsSync(path.join(result.userData, 'config.json')))
    assert.ok(fs.existsSync(result.temp))
    assert.ok(fs.existsSync(result.crashDumps))
    assert.equal(result.plugins, path.join(result.userData, 'plugins'))
    assert.ok(fs.existsSync(result.plugins))
    assert.equal(result.legacyTemp, path.join(base, 'system-temp'))
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('plugins 目录：默认落在 userData/plugins，VT_PLUGINS_DIR 可覆盖并自动创建', () => {
  const base = tempDir('vt-paths-plugins-')
  const userData = path.join(base, 'userData')
  const override = path.join(base, 'dev-plugins')
  try {
    const defaultDir = resolvePluginsDir(userData, {} as NodeJS.ProcessEnv)
    assert.equal(defaultDir, path.join(userData, 'plugins'))
    assert.ok(fs.existsSync(defaultDir))

    const explicitDir = resolvePluginsDir(userData, {
      VT_PLUGINS_DIR: override
    } as NodeJS.ProcessEnv)
    assert.equal(explicitDir, path.resolve(override))
    assert.ok(fs.existsSync(explicitDir))
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
