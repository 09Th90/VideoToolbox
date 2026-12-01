/**
 * 编辑积木入口（features/edit，id=edit）。
 *
 * - 页面只装配；宿主能力全部经 api.ts（唯一 IPC 出口）；
 * - live 播放器已接通：视频区承载原生 mpv 子窗（libmpv daemon，经
 *   player:command / player:state / player:rect 平面）；
 * - 快捷键全集见 hooks/useEditorShortcuts（焦点在输入框时让位）；
 * - 拖拽视频 / 字幕进窗口：路径由壳层 filePathForDroppedFile 注入。
 */
import { useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { Btn, Modal } from '../../ui/primitives'
import { useEditorWorkspace } from './hooks/useEditorWorkspace'
import { usePlayerRect } from './hooks/usePlayerRect'
import { useEditorShortcuts } from './hooks/useEditorShortcuts'
import { Timeline } from './components/Timeline'
import { CueTable } from './components/CueTable'
import { PropsPanel } from './components/PropsPanel'
import { Toolbar } from './components/Toolbar'
import { StatusBar } from './components/StatusBar'
import { ExportModal } from './components/ExportModal'
import { ComposePanel } from './components/ComposePanel'
import { SubtitleOverlay } from './components/SubtitleOverlay'
import { indexAtMs, nearestCueIndex } from './model'
import './styles/edit.css'

export function EditFeaturePage({
  active,
  api,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useEditorWorkspace({ api, events, shell })
  const onKeyDown = useEditorShortcuts(workspace)
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [composeOpen, setComposeOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  usePlayerRect({
    hostRef,
    active,
    live: workspace.playerStatus === 'ready',
    aspect: workspace.aspect
  })

  // live 态：播放器 ready 且有视频路径。此时 host 底色切透明，把原生 mpv 子窗透出；
  // 非 live（idle / loading / failed / unavailable / 无视频）保留 #000 底色兜底。
  const isLive = workspace.playerStatus === 'ready' && Boolean(workspace.videoPath)

  // 当前 cue 同源计算：overlay / 表格 / 时间轴 / PropsPanel 都消费这一个 currentIndex。
  const currentIndex = useMemo(
    () => indexAtMs(workspace.cues, workspace.positionMs),
    [workspace.cues, workspace.positionMs]
  )
  const currentCue = currentIndex >= 0 ? workspace.cues[currentIndex] ?? null : null

  const gotoPrev = (): void => {
    if (!workspace.cues.length) return
    const index = workspace.selection.length
      ? Math.max(0, workspace.selection[0] - 1)
      : nearestCueIndex(workspace.cues, workspace.positionMs)
    workspace.gotoCue(Math.max(0, index))
  }
  const gotoNext = (): void => {
    if (!workspace.cues.length) return
    const base = workspace.selection.length
      ? workspace.selection[workspace.selection.length - 1]
      : nearestCueIndex(workspace.cues, workspace.positionMs)
    workspace.gotoCue(Math.min(workspace.cues.length - 1, base + 1))
  }

  const onDrop = (event: ReactDragEvent<HTMLElement>): void => {
    event.preventDefault()
    void workspace.handleDrop(Array.from(event.dataTransfer.files))
  }
  const onDragOver = (event: ReactDragEvent<HTMLElement>): void => {
    event.preventDefault()
  }

  return (
    <section
      className={`page ed-page${active ? ' active' : ''}`}
      id="page-edit"
      data-feature="edit"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onDrop={onDrop}
      onDragOver={onDragOver}
    >
      {/* 页面级四向遮罩：页面相对 --stage-* 挖 stage 洞；非 live 铺满整页等效不透明。 */}
      <div className="ed-shield" aria-hidden="true">
        <i className="ed-shield-t" />
        <i className="ed-shield-b" />
        <i className="ed-shield-l" />
        <i className="ed-shield-r" />
      </div>
      <div className="page-head">
        <div className="page-title">字幕编辑</div>
        <div className="page-caption">
          拖波形改起止时间，双击切分，[ ] 取起止点，空格播放暂停；
          视频预览 Phase 3 接入（当前占位，编辑 / 打轴能力完整）
        </div>
      </div>

      {!workspace.editorReady ? (
        <div className="ed-host-banner" data-testid="edit-host-waiting">
          宿主未提供 edit 服务（等待 preload / main 白名单）；文件读写与权威变换不可用，
          本页面不会伪造成功。播放器 / 波形在服务就绪后自动可用。
        </div>
      ) : null}

      <div className="ed-body">
        <div className="ed-vsplit">
          <div className="ed-hsplit">
            <div className="ed-video-col">
              <div
                className={`ed-video-host${isLive ? ' is-live' : ''}`}
                id="videoHost"
                data-testid="edit-video-host"
                ref={hostRef}
                onPointerDown={() => document.getElementById('page-edit')?.focus()}
                onDoubleClick={(event) => {
                  if (event.target === hostRef.current) workspace.playPause()
                }}
              >
                <div className="ed-content">
                  {!workspace.videoPath ? (
                    <div className="ed-video-empty">
                      <span className="dim">尚未打开视频</span>
                      <Btn icon="video" onClick={() => void workspace.openVideo()}>
                        打开视频（Ctrl+O）
                      </Btn>
                      <span className="field-note">也可以把视频或字幕文件直接拖进本页</span>
                    </div>
                  ) : (
                    <>
                      <SubtitleOverlay
                        cue={currentCue}
                        style={workspace.style}
                        aspect={workspace.aspect}
                        selected={workspace.selection.includes(currentIndex)}
                        onStyleChange={workspace.updateStyle}
                      />
                      <div className="ed-video-tag mono">{workspace.videoPath}</div>
                      {workspace.playerStatus !== 'ready' ? (
                        <div className="ed-wave-progress">
                          {workspace.playerStatus === 'failed' || workspace.playerStatus === 'unavailable'
                            ? workspace.playerError ?? '播放器不可用'
                            : '播放器加载中…'}
                        </div>
                      ) : null}
                    </>
                  )}
                  {workspace.busy.wave ? (
                    <div className="ed-wave-progress">{workspace.waveProgress.label}</div>
                  ) : null}
                </div>
                {/* 1px 内框 + 4 个 8px 圆角补片（盖住 host 圆角接缝） */}
                <div className="ed-stage-frame" aria-hidden="true">
                  <i className="ed-corner ed-corner-tl" />
                  <i className="ed-corner ed-corner-tr" />
                  <i className="ed-corner ed-corner-bl" />
                  <i className="ed-corner ed-corner-br" />
                </div>
              </div>
              <Toolbar
                workspace={workspace}
                drawerOpen={drawerOpen}
                onToggleDrawer={() => setDrawerOpen((value) => !value)}
                onOpenCompose={() => setComposeOpen(true)}
              />
            </div>

            <PropsPanel
              style={workspace.style}
              cues={workspace.cues}
              selection={workspace.selection}
              positionMs={workspace.positionMs}
              stats={workspace.stats}
              currentCue={currentCue}
              onSelectPrev={gotoPrev}
              onSelectNext={gotoNext}
              onExport={() => workspace.openExport('export-srt')}
              onStyleChange={workspace.updateStyle}
            />
          </div>

          <Timeline
            cues={workspace.cues}
            selection={workspace.selection}
            anchor={workspace.anchor}
            currentIndex={currentIndex}
            positionMs={workspace.positionMs}
            durationMs={workspace.durationMs}
            pxPerSec={workspace.pxPerSec}
            offsetMs={workspace.offsetMs}
            waveform={workspace.waveform}
            hasVideo={Boolean(workspace.videoPath)}
            fps={workspace.fps}
            follow={workspace.follow}
            onSeek={workspace.seek}
            onView={workspace.setView}
            onFollowChange={workspace.setFollow}
            onSelectOnly={workspace.selectOnly}
            onCtrlSelect={workspace.ctrlSelect}
            onRangeSelect={workspace.rangeSelect}
            onBandSelect={workspace.bandSelect}
            onBeginDrag={workspace.beginDrag}
            onCommitDrag={workspace.commitDrag}
            onDragCommit={(commit) => void workspace.applyDragCommit(commit)}
            onSplitRequest={(ms) => void workspace.splitAt(ms)}
            onWidthChange={workspace.setViewportWidth}
          />

          <div className={`ed-cue-drawer${drawerOpen ? ' open' : ''}`} id="cueDrawer">
            <CueTable
              cues={workspace.cues}
              selection={workspace.selection}
              currentIndex={currentIndex}
              onSelectOnly={workspace.selectOnly}
              onCtrlSelect={workspace.ctrlSelect}
              onRangeSelect={workspace.rangeSelect}
              onSetBoundary={(index, which, ms) => void workspace.setCueBoundary(index, which, ms)}
              onSetText={workspace.setCueText}
            />
          </div>
        </div>

        <StatusBar workspace={workspace} />
      </div>

      <Modal
        open={workspace.discardOpen}
        title="有未保存的改动"
        onClose={workspace.cancelDiscard}
        footer={
          <>
            <Btn onClick={workspace.cancelDiscard}>取消</Btn>
            <Btn primary onClick={workspace.confirmDiscard}>
              放弃改动
            </Btn>
          </>
        }
      >
        <p className="field-note">{workspace.discardLabel}，确定要放弃吗？此操作不可撤销。</p>
      </Modal>

      <ExportModal open={workspace.exportOpen} workspace={workspace} onClose={workspace.closeExport} />
      <ComposePanel
        open={composeOpen}
        api={api}
        workspace={workspace}
        onClose={() => setComposeOpen(false)}
      />
    </section>
  )
}

export default EditFeaturePage
