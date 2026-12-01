import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import type { LibraryVideoItem } from '../../../../shared/types'
import { createLibraryApi } from './api'
import { createLibraryConfig } from './config'
import { formatSize } from './format'
import type { LibraryEntry, LibraryNotice, LibraryStatus } from './types'
import { LibraryEmpty } from './components/LibraryEmpty'
import { LibraryGrid } from './components/LibraryGrid'
import { LibraryToolbar } from './components/LibraryToolbar'
import { PageNotice } from './components/PageNotice'
import './styles/library.css'

/** 缩略图分批预算：每批 10 条（落在 8~12 区间）。 */
const THUMB_BATCH = 10

function toEntry(video: LibraryVideoItem): LibraryEntry {
  return { ...video, thumbState: 'pending', thumbUrl: null }
}

/**
 * 视频库积木页面（默认导出即被自动发现）。
 *
 * 只使用 FeaturePageProps 的 api / config / events 三个口子：
 * - api     ：preload 白名单，在本积木 api.ts 内再包一层，页面不碰通道名；
 * - config  ：values / ready / error / save，页面只读 dirs.download；
 * - events  ：壳层事件总线；页内提示同时 emit 一份 library:notice。
 */
export function LibraryPage({ active, api, config, events }: FeaturePageProps) {
  const blockConfig = useMemo(
    () => createLibraryConfig({ folder: config.values.dirs.download }),
    [config.values.dirs.download]
  )

  const libraryApi = useMemo(() => createLibraryApi(api), [api])

  const [folder, setFolder] = useState(blockConfig.folder)
  const [status, setStatus] = useState<LibraryStatus>('idle')
  const [entries, setEntries] = useState<LibraryEntry[]>([])
  const [summary, setSummary] = useState('尚未扫描')
  const [notice, setNotice] = useState<LibraryNotice | null>(null)
  const [busy, setBusy] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(THUMB_BATCH)

  const folderEdited = useRef(false)
  const scanRunId = useRef(0)
  const thumbsInFlight = useRef(false)
  const requestedThumbs = useRef<Set<string>>(new Set())
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  /** 全局配置异步加载完成后同步目录，但用户已手动编辑时不覆盖。 */
  useEffect(() => {
    if (!folderEdited.current) setFolder(blockConfig.folder)
  }, [blockConfig.folder])

  /** 页内提示 4.2 秒后自动消失；新提示会重置计时。 */
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  const notify = useCallback((input: LibraryNotice): void => {
    const next: LibraryNotice = { ...input, kind: input.kind ?? 'info' }
    setNotice(next)
    events.emit('library:notice', next)
  }, [events])

  const scan = useCallback(async (targetFolder: string): Promise<void> => {
    const target = targetFolder.trim()
    if (!target) {
      notify({ title: '未选择文件夹', message: '请先输入或浏览选择视频库目录。', kind: 'warning' })
      return
    }

    const runId = ++scanRunId.current
    setBusy(true)
    setStatus('scanning')
    setErrorMessage(null)
    setEntries([])
    setVisibleCount(THUMB_BATCH)
    requestedThumbs.current = new Set()

    const result = await libraryApi.scan(target)
    if (runId !== scanRunId.current) return

    if (!result.ok) {
      const code = result.error.code
      const invalid = code === 'dir-not-found'
      setStatus(invalid ? 'invalid' : 'failed')
      setErrorMessage(result.error.message)
      setSummary(invalid ? '文件夹不存在' : '扫描失败')
      notify({
        title: invalid ? '文件夹不存在' : '扫描失败',
        message: result.error.message,
        kind: invalid ? 'warning' : 'error'
      })
      setBusy(false)
      return
    }

    const videos = result.result.videos
    const nextEntries = videos.map(toEntry)
    setEntries(nextEntries)
    if (videos.length === 0) {
      setStatus('empty')
      setSummary('该文件夹下没有找到视频文件')
    } else {
      setStatus('success')
      setSummary(`共 ${videos.length} 个视频 · ${formatSize(result.result.totalBytes)}`)
    }
    setBusy(false)
  }, [libraryApi, notify])

  /** 首次进入：配置带了目录就自动加载（对齐 Qt auto_load）。 */
  const autoScanned = useRef(false)
  useEffect(() => {
    if (autoScanned.current) return
    autoScanned.current = true
    if (blockConfig.folder) void scan(blockConfig.folder)
  }, [blockConfig.folder, scan])

  /** 分批懒加载缩略图：只请求当前可视窗口内、尚未请求过的条目。 */
  useEffect(() => {
    if (status !== 'success' || entries.length === 0 || thumbsInFlight.current) return
    const pending = entries
      .filter((item) => item.thumbState === 'pending' && !requestedThumbs.current.has(item.path))
      .slice(0, visibleCount)
    if (pending.length === 0) return

    thumbsInFlight.current = true
    for (const item of pending) requestedThumbs.current.add(item.path)
    const paths = pending.map((item) => item.path)

    void libraryApi.thumbs(paths).then((result) => {
      thumbsInFlight.current = false
      if (!result.ok) {
        setEntries((prev) =>
          prev.map((item) =>
            paths.includes(item.path) ? { ...item, thumbState: 'error' } : item
          )
        )
        return
      }
      const byPath = new Map(result.result.items.map((item) => [item.path, item]))
      setEntries((prev) =>
        prev.map((item) => {
          const thumb = byPath.get(item.path)
          if (!thumb) return item
          if (!thumb.ok) return { ...item, thumbState: 'error', thumbUrl: null }
          return { ...item, thumbState: 'loaded', thumbUrl: thumb.dataUrl ?? null }
        })
      )
    }).catch(() => {
      thumbsInFlight.current = false
      setEntries((prev) =>
        prev.map((item) => (paths.includes(item.path) ? { ...item, thumbState: 'error' } : item))
      )
    })
  }, [entries, status, visibleCount, libraryApi])

  /** 滚动接近底部时放开下一批缩略图。 */
  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || status !== 'success') return
    const observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) {
        setVisibleCount((count) => count + THUMB_BATCH)
      }
    }, { rootMargin: '240px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [status, entries.length])

  const browse = async (): Promise<void> => {
    if (busy) return
    const result = await libraryApi.browse(folder)
    if (result.canceled) return
    if (!result.ok || !result.path) {
      notify({ title: '目录选择失败', message: result.error || '服务未返回路径。', kind: 'warning' })
      return
    }
    folderEdited.current = true
    setFolder(result.path)
    void scan(result.path)
  }

  const syncDownloadDir = (): void => {
    folderEdited.current = true
    setFolder(blockConfig.folder)
    void scan(blockConfig.folder)
  }

  const openFolder = async (): Promise<void> => {
    if (busy) return
    const target = folder.trim()
    if (!target) {
      notify({ title: '未选择文件夹', message: '请先输入或浏览选择视频库目录。', kind: 'warning' })
      return
    }
    const result = await libraryApi.revealPath(target)
    if (!result.ok) {
      notify({ title: '打开文件夹失败', message: result.error.message, kind: 'warning' })
    }
  }

  const activate = (item: LibraryEntry): void => {
    void libraryApi.openFile(item.path).then((result) => {
      if (!result.ok) {
        notify({ title: '打开失败', message: result.error.message, kind: 'warning' })
      }
    })
  }

  const reveal = (item: LibraryEntry): void => {
    void libraryApi.revealPath(item.path).then((result) => {
      if (!result.ok) {
        notify({ title: '定位失败', message: result.error.message, kind: 'warning' })
      }
    })
  }

  const showGrid = status === 'success' && entries.length > 0

  return (
    <section className={`page lb-page${active ? ' active' : ''}`} id="page-library" data-feature="library">
      <div className="lb-head">
        <div className="lb-title">{blockConfig.title}</div>
        <div className="lb-caption">{blockConfig.caption}</div>
      </div>

      <div className="lb-scroll">
        <div className="lb-stack">
          <LibraryToolbar
            folder={folder}
            summary={summary}
            busy={busy}
            onFolderChange={(value) => {
              folderEdited.current = true
              setFolder(value)
            }}
            onBrowse={() => void browse()}
            onSyncDownload={syncDownloadDir}
            onRefresh={() => void scan(folder)}
            onOpenFolder={() => void openFolder()}
          />

          <PageNotice notice={notice} />

          {showGrid ? (
            <>
              <LibraryGrid items={entries} onActivate={activate} onReveal={reveal} />
              <div ref={sentinelRef} className="lb-sentinel" />
            </>
          ) : (
            <LibraryEmpty status={status} message={errorMessage} busy={busy} onScan={() => void scan(folder)} />
          )}
        </div>
      </div>
    </section>
  )
}

export default LibraryPage
