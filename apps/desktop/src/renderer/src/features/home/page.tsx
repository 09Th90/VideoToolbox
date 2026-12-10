// @version 4.22.5

/**
 * 首页 = 「任务创建」（对齐原 PyQt 版 vt_app/home_page.py）。
 *
 * 一个输入框承接链接、文件路径或一句话：
 *   - 视频链接 → 视频处理（下载），并带入链接；
 *   - 本地视频 / 音频 / SRT → 字幕处理，并带入文件自动转录；
 *   - 一句话 → 字幕处理（AI 托管未迁移时不伪造执行）；
 * 页面本身不展开队列、不展示统计，队列与运行状态留在对应页面。
 */
import { useEffect, useMemo, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { Icon } from '../../ui/Icon'
import { useToast } from '../../ui/primitives'
import { createHomeApi } from './api'
import type { HomePickedFile } from './types'
import {
  emitDownloadUrl,
  emitSubtitleFiles,
} from '../../app/intake'
import './styles/home.css'

const URL_RE = /^(https?:\/\/|www\.)\S+$/i
const MEDIA_EXTS = new Set([
  '.mp4', '.mkv', '.mov', '.avi', '.flv', '.wmv', '.webm', '.ts', '.m4v',
  '.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wma'
])
const SUBTITLE_EXTS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.smi', '.sbv', '.lrc'])

function extOf(path: string): string {
  const index = path.lastIndexOf('.')
  return index >= 0 ? path.slice(index).toLowerCase() : ''
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

const ROUTES = [
  { num: '1', title: '视频链接', desc: '分派到视频处理 / 下载，先检查画质' },
  { num: '2', title: '本地视频 / 音频', desc: '分派到字幕处理 / 语音转录' },
  { num: '3', title: 'SRT 字幕', desc: '分派到字幕编辑；不在本页翻译或校准' },
  { num: '4', title: '一句话指令', desc: '交给 AI 托管；在 AI 托管页执行' }
] as const

/** 原版首页四个常用入口：视频下载 / 字幕处理 / 流水线 / 视频库。 */
const QUICK_IDS = ['download', 'subtitle', 'pipeline', 'library'] as const
const QUICK_LABELS: Record<string, string> = {
  download: '视频下载',
  subtitle: '字幕处理',
  pipeline: '流水线',
  library: '视频库'
}

export function HomeFeaturePage({ active, api, shell = null }: FeaturePageProps) {
  const toast = useToast()
  const service = useMemo(() => createHomeApi(api), [api])
  const quickPages = useMemo(() => {
    const pages = shell?.listPages() ?? []
    return QUICK_IDS.map((id) => pages.find((page) => page.showInNav && page.id === id)).filter(
      (page): page is NonNullable<typeof page> => Boolean(page)
    )
  }, [shell])
  const [value, setValue] = useState('')
  const [files, setFiles] = useState<HomePickedFile[]>([])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [status, setStatus] = useState('空闲 · 等待输入')

  const hasContent = value.trim().length > 0
  const canSubmit = hasContent || files.length > 0

  useEffect(() => {
    if (!active) return
    setStatus(files.length > 0 ? `已选择 ${files.length} 个文件 · 等待开始` : '空闲 · 等待输入')
  }, [active, files.length])

  const addPaths = (paths: string[]): void => {
    const next = paths
      .map((path) => path.trim())
      .filter(Boolean)
      .filter((path) => {
        const ext = extOf(path)
        return MEDIA_EXTS.has(ext) || SUBTITLE_EXTS.has(ext)
      })
      .filter((path) => !files.some((file) => file.path === path))
      .map((path) => ({ path, name: baseName(path) }))
    if (next.length === 0) {
      toast('未识别到可用文件', '支持视频、音频与 SRT / ASS / VTT 字幕', 'warning')
      return
    }
    setFiles((previous) => [...previous, ...next])
    setStatus(`已选择 ${files.length + next.length} 个文件 · 等待开始`)
  }

  const pick = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const result = await service.pickMedia()
    setBusy(false)
    if (result.state === 'picked') {
      addPaths([result.file.path])
      return
    }
    if (result.state === 'canceled') {
      setStatus('已取消选择')
      return
    }
    setStatus('无法打开文件选择器')
    toast('选择文件失败', 'reason' in result ? result.reason : '服务不可用', 'error')
  }

  const submit = (): void => {
    if (files.length > 0) {
      emitSubtitleFiles(files.map((file) => file.path))
      setStatus('已交给字幕处理 · 正在转录')
      setFiles([])
      setValue('')
      shell?.navigate('subtitle')
      return
    }

    const text = value.trim()
    if (!text) {
      void pick()
      return
    }

    if (URL_RE.test(text)) {
      emitDownloadUrl(text)
      setStatus('已交给视频处理 · 等待检测画质')
      setValue('')
      shell?.navigate('download')
      return
    }

    const ext = extOf(text)
    if (MEDIA_EXTS.has(ext) || SUBTITLE_EXTS.has(ext)) {
      emitSubtitleFiles([text])
      setStatus('已交给字幕处理 · 正在转录')
      setValue('')
      shell?.navigate('subtitle')
      return
    }

    setStatus('一句话指令暂由字幕处理页承接')
    shell?.navigate('subtitle')
    toast('已转到字幕处理', 'AI 托管尚未迁移到本版本；不会伪造执行结果', 'info')
  }

  const onDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragging(false)
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => shell?.filePathForDroppedFile?.(file) || '')
      .filter(Boolean)
    if (paths.length === 0) {
      toast('未能读取拖入文件', '请从资源管理器拖入视频、音频或字幕文件', 'warning')
      return
    }
    addPaths(paths)
  }

  const openRoute = (target: string): void => {
    shell?.navigate(target)
  }

  return (
    <section
      className={`page home-page${active ? ' active' : ''}`}
      id="page-home"
      data-feature="home"
    >
      <div className="page-scroll">
        <div className="home-stack">
          <header className="home-head">
            <div className="home-head-text">
              <h1 className="page-title">任务创建</h1>
              <p className="page-caption">
                一个输入框承接链接、文件路径或一句话；不预置任务列表与虚构队列
              </p>
            </div>
            <span className="home-badge">单任务入口</span>
          </header>

          <div className="home-body">
            <div className="surface home-create home-card">
              <div className="hc-hero">把链接、文件或一句话交给我</div>
              <p className="hc-hint">
                输入框内有内容时按钮变为开始处理；为空时保持文件入口。
              </p>
              <div className="hc-chips">
                <span>MP4&nbsp;&nbsp;MKV&nbsp;&nbsp;MOV&nbsp;&nbsp;MP3&nbsp;&nbsp;SRT</span>
                <i />
                <span>整段分享文案自动识别</span>
                <i />
                <span>支持拖放</span>
              </div>

              <div
                className={`hc-input${dragging ? ' is-drag' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <input
                  className="hc-field"
                  type="text"
                  value={value}
                  spellCheck={false}
                  placeholder="请拖拽文件、粘贴视频链接，或输入要做的事（AI 托管）"
                  onChange={(event) => setValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') submit()
                  }}
                />
                <button
                  type="button"
                  className={`hc-go${canSubmit ? ' is-ready' : ''}`}
                  title={canSubmit ? '开始处理' : '选择文件'}
                  aria-label={canSubmit ? '开始处理' : '选择文件'}
                  onClick={submit}
                >
                  <Icon name={canSubmit ? 'arrowRight' : 'folderAdd'} size={16} />
                </button>
              </div>

              {files.length > 0 ? (
                <div className="hc-files">
                  {files.map((file) => (
                    <span key={file.path} className="hc-file" title={file.path}>
                      <Icon name={SUBTITLE_EXTS.has(extOf(file.path)) ? 'font' : 'media'} size={13} />
                      <span className="hc-file-name">{file.name}</span>
                      <button
                        type="button"
                        className="hc-file-x"
                        aria-label={`移除 ${file.name}`}
                        onClick={() =>
                          setFiles((previous) => previous.filter((item) => item.path !== file.path))
                        }
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="hc-status">
                <span className="hc-status-text">{busy ? '正在打开文件选择器…' : status}</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => shell?.navigate('pipeline')}
                >
                  查看日志
                </button>
              </div>
            </div>

            <aside className="surface home-route home-card">
              <div className="hr-title">输入后会发生什么</div>
              <div className="hr-caption">按内容类型分派 · 不在这里展开队列</div>
              <div className="hr-rows">
                {ROUTES.map((row) => (
                  <div key={row.num} className="hr-row">
                    <span className="hr-num">{row.num}</span>
                    <div className="hr-text">
                      <div className="hr-name">{row.title}</div>
                      <div className="hr-desc">{row.desc}</div>
                    </div>
                  </div>
                ))}
              </div>
              <p className="hr-note">
                任务创建页不提供批量队列、运行环境或统计；那些属于流水线、设置与视频库。
              </p>
            </aside>
          </div>

          <div className="surface home-quick home-card">
            <div className="hq-head">
              <span className="hq-title">常用入口</span>
              <span className="hq-caption">首页只创建单个任务；批量队列、运行状态与历史都在对应页</span>
            </div>
            <div className="hq-grid">
              {quickPages.map((page) => (
                <button
                  key={page.id}
                  type="button"
                  className="hq-btn home-launch"
                  onClick={() => openRoute(page.id)}
                >
                  <Icon name={page.icon} size={15} />
                  <span className="home-launch-label">{QUICK_LABELS[page.id] ?? page.navLabel}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default HomeFeaturePage
