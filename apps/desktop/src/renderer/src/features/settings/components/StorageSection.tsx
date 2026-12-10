// @version 4.22.5

/**
 * 下载与存储：目录（下载目录 / 并发上限 / 数据根 / 引擎工作目录）+ 下载 Cookie。
 *
 * 落盘口径：
 *   - dirs.* 走 Python 设置服务（settings:patch / dataRoot 指针）；
 *   - downloads.* / update.engineWorkdir 走 config.save；
 *   - Cookie 检测 / 导入 / 模板 / 定位、目录选择、数据根应用、工作目录选择走 settings:action。
 * 所有按钮都有真实调用，成功 / 失败都显示后端返回的 message。
 */
import { useEffect, useState } from 'react'
import type { FeatureConfigApi } from '../../../app/feature-types'
import type { DependencyReport, SettingsSnapshot } from '../../../../../shared/types'
import {
  COOKIE_BROWSERS,
  COOKIE_MODE_LABELS,
  type CookieBrowser,
  type CookieMode
} from '../../../../../shared/settings-v2'
import { Btn, Card, Combo, FieldRow, Spin, useToast } from '../../../ui/primitives'
import type { SettingsApi } from '../api'

interface StorageSectionProps {
  service: SettingsApi
  config: FeatureConfigApi
  snapshot: SettingsSnapshot | null
}

const BROWSER_OPTIONS = COOKIE_BROWSERS.map((value) => ({
  value,
  label: value === 'chrome' ? 'Chrome' : value === 'edge' ? 'Edge' : value === 'firefox' ? 'Firefox' : value
}))

const MODE_OPTIONS = COOKIE_MODE_LABELS.map(({ value, label }) => ({ value, label }))

type NoticeLevel = 'ok' | 'err' | 'info'

export function StorageSection({ service, config, snapshot }: StorageSectionProps) {
  const toast = useToast()

  const dirs = snapshot?.dirs
  const dataRootView = snapshot?.dataRoot
  const downloads = config.values.downloads
  const update = config.values.update

  const [downloadDraft, setDownloadDraft] = useState(dirs?.download ?? '')
  const [dataRootDraft, setDataRootDraft] = useState(dirs?.dataRoot ?? dataRootView?.pending ?? '')
  const [concurrency, setConcurrency] = useState(downloads.maxConcurrent)
  const [cookieMode, setCookieMode] = useState<CookieMode>(downloads.cookieMode)
  const [cookieBrowser, setCookieBrowser] = useState<CookieBrowser>(downloads.cookieBrowser)
  const [cookieFile, setCookieFile] = useState(downloads.cookieFile)
  const [workdir, setWorkdir] = useState(update.engineWorkdir ?? '')

  const [notice, setNotice] = useState<{ level: NoticeLevel; text: string } | null>(null)
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [deps, setDeps] = useState<DependencyReport | null>(null)

  useEffect(() => {
    setDownloadDraft(dirs?.download ?? '')
    setDataRootDraft(dirs?.dataRoot ?? dataRootView?.pending ?? '')
  }, [dirs?.download, dirs?.dataRoot, dataRootView?.pending])

  useEffect(() => {
    setConcurrency(downloads.maxConcurrent)
    setCookieMode(downloads.cookieMode)
    setCookieBrowser(downloads.cookieBrowser)
    setCookieFile(downloads.cookieFile)
  }, [downloads.maxConcurrent, downloads.cookieMode, downloads.cookieBrowser, downloads.cookieFile])

  useEffect(() => {
    setWorkdir(update.engineWorkdir ?? '')
  }, [update.engineWorkdir])

  const markBusy = (key: string, on: boolean): void =>
    setBusy((previous) => ({ ...previous, [key]: on }))

  const showResult = (op: string, message: string, ok: boolean): void => {
    setNotice({ level: ok ? 'ok' : 'err', text: `【${op}】${message}` })
    toast('下载与存储', message, ok ? 'success' : 'error')
  }

  const persistDownloads = async (patch: Partial<typeof downloads>): Promise<boolean> => {
    try {
      await config.save({ downloads: { ...downloads, ...patch } })
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      showResult('保存', message, false)
      return false
    }
  }

  const browseDownload = async (): Promise<void> => {
    markBusy('download', true)
    const result = await service.pickDirectory({
      title: '选择下载目录',
      defaultPath: downloadDraft || undefined
    })
    markBusy('download', false)
    if (result.canceled) {
      setNotice({ level: 'info', text: '已取消选择下载目录。' })
      return
    }
    if (!result.ok || !result.path) {
      showResult('选择下载目录', result.error || '未返回路径', false)
      return
    }
    setDownloadDraft(result.path)
    const patch = { dirs: { download: result.path } }
    const saved = await service.patch(patch)
    if (saved.ok) showResult('下载目录', `已保存：${result.path}`, true)
    else showResult('下载目录', saved.error || '保存失败', false)
  }

  const pickDataRoot = async (): Promise<void> => {
    const result = await service.action({ op: 'dataRootPick' })
    if (!result.ok) {
      showResult('选择数据根目录', result.message, false)
      return
    }
    if (result.path) setDataRootDraft(result.path)
    showResult('选择数据根目录', result.message, true)
  }

  const applyDataRoot = async (): Promise<void> => {
    const path = dataRootDraft.trim()
    if (!path) {
      setNotice({ level: 'err', text: '请先选择数据根目录。' })
      return
    }
    markBusy('dataRoot', true)
    const result = await service.action({ op: 'dataRootApply', path })
    markBusy('dataRoot', false)
    if (result.ok) {
      showResult('应用数据根', `${result.message}；重启程序后完全生效。`, true)
      // 同步写设置服务目录分区，保持快照一致。
      await service.patch({ dirs: { dataRoot: path } })
    } else {
      showResult('应用数据根', result.message, false)
    }
  }

  const probeEnv = async (): Promise<void> => {
    markBusy('env', true)
    const result = await service.action({ op: 'envProbe' })
    markBusy('env', false)
    setDeps(result.dependencies ?? null)
    showResult('运行环境', result.message, result.ok)
  }

  const resetDataRoot = async (): Promise<void> => {
    setDataRootDraft('')
    const saved = await service.patch({ dataRoot: { reset: true } })
    if (saved.ok) showResult('还原默认', '已还原默认数据根目录，重启后生效。', true)
    else showResult('还原默认', saved.error || '还原失败', false)
  }

  const pickWorkdir = async (): Promise<void> => {
    markBusy('workdir', true)
    const result = await service.action({ op: 'engineWorkdirPick' })
    markBusy('workdir', false)
    if (!result.ok) {
      showResult('引擎工作目录', result.message, false)
      return
    }
    if (result.path) {
      setWorkdir(result.path)
      try {
        await config.save({ update: { ...update, engineWorkdir: result.path } })
        showResult('引擎工作目录', `${result.message}：${result.path}`, true)
      } catch (error) {
        showResult('引擎工作目录', error instanceof Error ? error.message : String(error), false)
      }
    }
  }

  const detectCookies = async (withBrowser: boolean): Promise<void> => {
    const browser =
      cookieBrowser === 'edge' || cookieBrowser === 'chrome' || cookieBrowser === 'firefox'
        ? cookieBrowser
        : undefined
    markBusy('detect', true)
    const result = await service.action({
      op: 'cookieDetect',
      ...(withBrowser ? { browser } : {})
    })
    markBusy('detect', false)
    showResult('Cookie 检测', result.message, result.ok)
  }

  const importFromBrowser = async (): Promise<void> => {
    markBusy('browser', true)
    const browser =
      cookieBrowser === 'edge' || cookieBrowser === 'chrome' || cookieBrowser === 'firefox'
        ? cookieBrowser
        : undefined
    const result = await service.action({ op: 'cookieDetect', browser })
    markBusy('browser', false)
    if (result.ok) {
      showResult('浏览器登录态', `${result.message}；请在浏览器扩展里导出 cookies.txt 后用「导入」落盘。`, true)
    } else {
      showResult('浏览器登录态', result.message, false)
    }
  }

  const chooseCookieFile = async (): Promise<void> => {
    const result = await service.pickDirectory({ title: '选择 cookies.txt 所在目录' })
    if (result.canceled) return
    if (!result.ok || !result.path) {
      showResult('选择 cookies.txt', result.error || '未返回路径', false)
      return
    }
    const next = `${result.path.replace(/[\\/]+$/, '')}/cookies.txt`
    setCookieFile(next)
    await persistDownloads({ cookieFile: next })
    showResult('选择 cookies.txt', `已记录路径：${next}`, true)
  }

  const importCookieFile = async (): Promise<void> => {
    const path = cookieFile.trim()
    if (!path) {
      setNotice({ level: 'err', text: '请先选择或填写 cookies.txt 文件路径。' })
      return
    }
    markBusy('import', true)
    const result = await service.action({ op: 'cookieImport', path })
    markBusy('import', false)
    showResult('导入 cookies.txt', result.message, result.ok)
  }

  const openCookieFile = async (): Promise<void> => {
    const result = await service.action({ op: 'cookiesOpen' })
    showResult('打开 cookies.txt', result.message, result.ok)
  }

  const writeCookieTemplate = async (): Promise<void> => {
    const result = await service.action({ op: 'cookiesTemplate' })
    showResult('生成模板', result.message, result.ok)
  }

  const effectiveDataRoot = dataRootView?.current || dataRootDraft || '程序目录'
  const effectiveWorkdir =
    workdir || `${effectiveDataRoot.replace(/[\\/]+$/, '')}/VideoCaptioner/work-dir`

  return (
    <>
      <Card title="目录" caption="所有默认位置都落在软件文件夹，不写系统盘（C 盘）" className="stg-card stg-storage-1">
        <FieldRow label="下载目录">
          <input className="input grow" value={downloadDraft} placeholder="留空使用程序目录下的 downloads" onChange={(e) => setDownloadDraft(e.target.value)} />
          <Btn icon="folder" disabled={busy.download} onClick={() => void browseDownload()}>浏览…</Btn>
        </FieldRow>

        <FieldRow label="下载并发上限">
          <Spin
            value={concurrency}
            min={1}
            max={6}
            step={1}
            onChange={(next) => {
              setConcurrency(next)
              void persistDownloads({ maxConcurrent: next })
            }}
          />
        </FieldRow>

        <FieldRow label="数据根目录">
          <input className="input grow" value={dataRootDraft} placeholder="留空使用程序目录" onChange={(e) => setDataRootDraft(e.target.value)} />
          <Btn icon="folder" onClick={() => void pickDataRoot()}>选择…</Btn>
          <Btn icon="save" primary onClick={() => void applyDataRoot()}>应用</Btn>
          <Btn icon="sync" onClick={() => void resetDataRoot()}>还原默认</Btn>
        </FieldRow>
        <div className="field-note stg-sub-note">
          当前：{dataRootView?.source ? `环境变量 ${dataRootView.source}` : '程序根目录'}　·　{effectiveDataRoot}
          {dataRootView?.restartRequired ? '　·　需重启程序生效' : ''}
        </div>

        <FieldRow label="引擎工作目录">
          <input className="input grow" readOnly value={effectiveWorkdir} placeholder="派生自数据根目录" />
          <Btn icon="folder" disabled={busy.workdir} onClick={() => void pickWorkdir()}>浏览…</Btn>
        </FieldRow>
      </Card>

      <Card title="运行环境" caption="引擎、解释器、ffmpeg 与数据根是否就绪：随包安装时应当全绿，缺失项按提示补" className="stg-card stg-storage-1">
        <div className="hrow stg-actions">
          <Btn icon="search" disabled={busy.env} onClick={() => void probeEnv()}>检测运行环境</Btn>
          {deps ? <span className="field-note">{deps.ok ? '全部就绪' : `缺少：${deps.missing.join('、')}`}</span> : null}
        </div>
        {deps ? (
          <div className="field-note stg-sub-note">
            {deps.items.map((item) => (
              <div key={item.id}>
                {item.found ? '✓' : item.required ? '✗' : '○'} {item.label}
                {item.version ? ` · ${item.version}` : ''}
                {item.path ? ` · ${item.path}` : ''}
                {!item.found && item.detail ? ` · ${item.detail}` : ''}
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      <Card title="下载 Cookie（反风控）" caption="YouTube 已不再放行游客 cookie —— 需要登录态：从浏览器读取，或导入浏览器扩展导出的 cookies.txt" className="stg-card stg-storage-2">
        <FieldRow label="Cookie 来源">
          <Combo
            value={cookieMode}
            options={MODE_OPTIONS}
            onChange={(next) => {
              const value = next as CookieMode
              setCookieMode(value)
              void persistDownloads({ cookieMode: value })
            }}
          />
        </FieldRow>

        {cookieMode === 'browser' || cookieMode === 'auto' ? (
          <FieldRow label="浏览器">
            <Combo
              value={cookieBrowser}
              options={BROWSER_OPTIONS}
              onChange={(next) => {
                const value = next as CookieBrowser
                setCookieBrowser(value)
                void persistDownloads({ cookieBrowser: value })
              }}
            />
            <Btn icon="search" disabled={busy.detect} onClick={() => void detectCookies(true)}>检测</Btn>
            <Btn icon="paste" disabled={busy.browser} onClick={() => void importFromBrowser()}>导入浏览器登录态</Btn>
          </FieldRow>
        ) : null}

        {cookieMode === 'file' || cookieMode === 'auto' ? (
          <FieldRow label="cookies.txt">
            <input className="input grow" value={cookieFile} placeholder="选择浏览器扩展导出的 cookies.txt" onChange={(e) => setCookieFile(e.target.value)} />
            <Btn icon="folder" onClick={() => void chooseCookieFile()}>选择…</Btn>
            <Btn icon="search" disabled={busy.detect} onClick={() => void detectCookies(false)}>检测</Btn>
          </FieldRow>
        ) : null}

        <div className="hrow stg-actions">
          <Btn icon="paste" onClick={() => void importCookieFile()}>导入 cookies.txt</Btn>
          <Btn icon="folder" onClick={() => void openCookieFile()}>打开 cookies.txt</Btn>
          <Btn icon="document" onClick={() => void writeCookieTemplate()}>生成模板</Btn>
        </div>

        <div className="field-note stg-sub-note">
          ⚠️ cookies.txt 不可用（文件不存在）→ 将回退自动游客 cookie；点「检测」实测浏览器登录态
        </div>
      </Card>

      {notice ? <div className={`stg-notice is-${notice.level === 'ok' ? 'ok' : notice.level === 'err' ? 'error' : 'info'}`}>{notice.text}</div> : null}
    </>
  )
}
