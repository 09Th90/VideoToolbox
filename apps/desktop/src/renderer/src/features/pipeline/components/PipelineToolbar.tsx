// @version 4.22.5

/**
 * 流水线工具条：新建任务、自动流水线、阶段顺序。
 * 所有动作由页面转交 workspace hook，组件本身不接触 IPC。
 */
import { useState } from 'react'
import { Btn, Spin, Switch } from '../../../ui/primitives'
import { PIPELINE_WORKERS_MAX, PIPELINE_WORKERS_MIN } from '../types'

interface PipelineToolbarProps {
  link: string
  onLinkChange: (value: string) => void
  auto: boolean
  onAutoChange: (flag: boolean) => void
  workers: number
  onWorkersChange: (value: number) => void
  asrWorkers: number
  onAsrWorkersChange: (value: number) => void
  calibWorkers: number
  onCalibWorkersChange: (value: number) => void
  downloadWorkers: number
  onDownloadWorkersChange: (value: number) => void
  publishWorkers: number
  onPublishWorkersChange: (value: number) => void
  outputWorkers: number
  onOutputWorkersChange: (value: number) => void
  busy: boolean
  failedCount: number
  onAddLink: () => void
  onPickFile: () => void
  onPickFolder: () => void
  onDropFiles: (files: File[]) => void
  onScan: () => void
  onRetryFailed: () => void
  onOpenDir: () => void
}

const FLOW = [
  '下载完成',
  '智能合并',
  '语音转录',
  '字幕翻译',
  '字幕校准',
  '二次校准',
  '发布素材',
  '成品输出'
]

export function PipelineToolbar({
  link,
  onLinkChange,
  auto,
  onAutoChange,
  workers,
  onWorkersChange,
  asrWorkers,
  onAsrWorkersChange,
  calibWorkers,
  onCalibWorkersChange,
  downloadWorkers,
  onDownloadWorkersChange,
  publishWorkers,
  onPublishWorkersChange,
  outputWorkers,
  onOutputWorkersChange,
  busy,
  failedCount,
  onAddLink,
  onPickFile,
  onPickFolder,
  onDropFiles,
  onScan,
  onRetryFailed,
  onOpenDir
}: PipelineToolbarProps) {
  const [dragOver, setDragOver] = useState(false)

  return (
    <>
      <section
        className={`pp-section pp-intake${dragOver ? ' pp-intake-drag' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDragOver(false)
          onDropFiles(Array.from(event.dataTransfer.files))
        }}
      >
        <div className="pp-section-title">新建任务</div>
        <div className="pp-inline">
          <textarea
            className="pp-input pp-link-input"
            value={link}
            placeholder="粘贴视频链接或逐行链接文本；也可拖入视频、音频、字幕、txt 或文件夹"
            spellCheck={false}
            rows={2}
            onChange={(event) => onLinkChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) onAddLink()
            }}
          />
          <Btn primary icon="download" disabled={busy} onClick={onAddLink}>
            添加链接 / 文本
          </Btn>
        </div>
        <div className="pp-inline pp-buttons">
          <Btn icon="folder" disabled={busy} onClick={onPickFile}>选择文件</Btn>
          <Btn icon="folder" disabled={busy} onClick={onPickFolder}>选择文件夹</Btn>
          <span className="pp-state">支持递归接管 · 已有字幕自动跳过转录 · 双语字幕自动跳过翻译</span>
        </div>
      </section>

      <section className="pp-section">
        <div className="pp-section-title">自动流水线</div>
        <div className="pp-inline">
          <span className="pp-label">自动执行后续阶段</span>
          <Switch checked={auto} disabled={busy} onChange={onAutoChange} title="自动开关持久化到全局配置" />
          <span className="pp-state">{auto ? 'On' : 'Off'}</span>
        </div>
        <div className="pp-inline">
          <span className="pp-label">字幕翻译并发</span>
          <Spin
            value={workers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onWorkersChange}
          />
          <span className="pp-state">各阶段独立排队，互不占槽</span>
        </div>
        <div className="pp-inline">
          <span className="pp-label">ASR 转录并发</span>
          <Spin
            value={asrWorkers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onAsrWorkersChange}
          />
          <span className="pp-label">字幕校准并发</span>
          <Spin
            value={calibWorkers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onCalibWorkersChange}
          />
        </div>
        <div className="pp-inline">
          <span className="pp-label">下载/合并并发</span>
          <Spin
            value={downloadWorkers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onDownloadWorkersChange}
          />
          <span className="pp-label">发布素材并发</span>
          <Spin
            value={publishWorkers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onPublishWorkersChange}
          />
          <span className="pp-label">成品输出并发</span>
          <Spin
            value={outputWorkers}
            min={PIPELINE_WORKERS_MIN}
            max={PIPELINE_WORKERS_MAX}
            step={1}
            onChange={onOutputWorkersChange}
          />
        </div>
        <div className="pp-inline pp-buttons">
          <Btn icon="sync" disabled={busy} onClick={onScan}>
            刷新任务
          </Btn>
          <Btn icon="redo" disabled={busy || failedCount === 0} onClick={onRetryFailed}>
            重试失败项
          </Btn>
          <Btn icon="folder" disabled={busy} onClick={onOpenDir}>
            打开下载目录
          </Btn>
        </div>
      </section>

      <section className="pp-section">
        <div className="pp-section-title">阶段顺序</div>
        <div className="pp-section-caption">单个任务按下列顺序推进；跳过项会标灰显示</div>
        <div className="pp-flow">
          {FLOW.map((stage, index) => (
            <span key={stage}>
              {index > 0 ? <span className="pp-flow-arrow">→</span> : null}
              <span className="pp-flow-stage">{stage}</span>
            </span>
          ))}
        </div>
      </section>
    </>
  )
}
