
/**
 * 编辑积木入口（features/edit，id=edit）。
 *
 * - 页面只装配；宿主能力全部经 api.ts（唯一 IPC 出口）；
 * - live 播放器已接通：视频区承载原生 mpv 子窗（libmpv daemon，经
 *   player:command / player:state / player:rect 平面）；
 * - 快捷键全集见 hooks/useEditorShortcuts（焦点在输入框时让位）；
 * - 拖拽视频 / 字幕进窗口：路径由壳层 filePathForDroppedFile 注入。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { getCloseGuardSnapshot, subscribeCloseGuard } from '../../app/close-guard'
import { Btn, Modal } from '../../ui/primitives'
import { useEditorWorkspace } from './hooks/useEditorWorkspace'
import { usePlayerRect } from './hooks/usePlayerRect'
import { useEditorShortcuts } from './hooks/useEditorShortcuts'
import { useStylePresets } from './hooks/useStylePresets'
import { Timeline } from './components/Timeline'
import { CueTable } from './components/CueTable'
import { PropsPanel } from './components/PropsPanel'
import { Toolbar } from './components/Toolbar'
import { StatusBar } from './components/StatusBar'
import { ExportModal } from './components/ExportModal'
import { ComposePanel } from './components/ComposePanel'
import { SubtitleOverlay } from './components/SubtitleOverlay'
import { indexAtMs, nearestCueIndex } from './model'
import { getPlayerControls } from './api'
import './styles/edit.css'

export function EditFeaturePage({
  active,
  api,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useEditorWorkspace({ api, events, shell })
  const onKeyDown = useEditorShortcuts(workspace)
  const stylePresets = useStylePresets(api)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [composeOpen, setComposeOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLElement>(null)
  // 关窗确认框在壳层渲染；订阅一份以便模态弹出时收起原生播放子窗（否则 mpv 画面压在确认框上）。
  const closeGuardOpen = useSyncExternalStore(subscribeCloseGuard, getCloseGuardSnapshot, getCloseGuardSnapshot)
  /**
   * 快捷键挂在 section 的 onKeyDown 上，只有页面拿到焦点才会冒泡到这里。
   * 从侧边栏点进来时焦点留在导航按钮上，空格 / ← → / Del 全部沉底——
   * 这就是「快捷键好像没生效」的来源。切到本页且焦点不在页内时补一次焦点；
   * 已在页内（表格输入框、按钮）就不抢，避免打断正在编辑的单元格。
   */
  useEffect(() => {
    if (!active) return
    const node = pageRef.current
    if (!node) return
    if (node.contains(document.activeElement)) return
    node.focus({ preventScroll: true })
  }, [active])
  usePlayerRect({
    hostRef,
    active,
    live: workspace.playerStatus === 'ready',
    // 模态是 DOM 层，压不住原生子窗，只能让子窗暂时消失（见 usePlayerRect 注释）。
    obscured: Boolean(workspace.exportOpen) || composeOpen || workspace.discardOpen || closeGuardOpen !== null,
    aspect: workspace.aspect
  })

  // live 态：播放器 ready 且有视频路径。此时 host 底色切透明，把原生 mpv 子窗透出；
  // 非 live（idle / loading / failed / unavailable / 无视频）保留 #000 底色兜底。
  const isLive = workspace.playerStatus === 'ready' && Boolean(workspace.videoPath)
  /** DOM 单击 → 播放/暂停的 220ms 防抖定时器（双击到达时撤销，避免翻转三次）。 */
  const domClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (domClickTimer.current) clearTimeout(domClickTimer.current)
    },
    []
  )

  /**
   * 字幕「从无到有」时把视图适配一次。
   *
   * 默认 pxPerSec=100 → 一屏只有 9.6 秒；片源动辄几小时，打开后大概率落在没有
   * 字幕的空档里，时间轴看起来就是「一条字幕都没有」。这里按片长把整片塞进一屏
   * （下限仍是 ZOOM_MIN，否则块会窄到点不中），用户再按 Ctrl+0 / Ctrl+= 自己调。
   */
  const prevCueCountRef = useRef(0)
  useEffect(() => {
    const count = workspace.cues.length
    const prev = prevCueCountRef.current
    prevCueCountRef.current = count
    if (prev > 0 || count === 0) return
    const span = Math.max(workspace.durationMs, workspace.cues[count - 1]?.endMs ?? 0)
    if (span <= 0 || workspace.viewportWidth <= 0) return
    const pps = Math.min(20000, Math.max(4, (workspace.viewportWidth / span) * 1000))
    workspace.setView({ pxPerSec: pps, offsetMs: 0 })
  }, [workspace.cues, workspace.durationMs, workspace.viewportWidth, workspace.setView])

  // 当前 cue 同源计算：overlay / 表格 / 时间轴 / PropsPanel 都消费这一个 currentIndex。
  const currentIndex = useMemo(
    () => indexAtMs(workspace.cues, workspace.positionMs),
    [workspace.cues, workspace.positionMs]
  )
  const currentCue = currentIndex >= 0 ? workspace.cues[currentIndex] ?? null : null
  const activeTrack = workspace.tracks.find((track) => track.id === workspace.activeTrackId) ?? null

  /**
   * 视频区点击的主链路（`player:pointer`）。
   *
   * mpv 是 daemon 进程建的原生子窗，永远盖在 Chromium 之上，鼠标由它独占；跨进程的
   * `HTTRANSPARENT` 系统不认，Chromium 也拿不到确定的命中结果——所以 DOM 层的
   * `onPointerDown` / `onDoubleClick` 在 live 时**根本不会触发**，这正是「点视频没
   * 反应」的原因。daemon 把子窗收到的鼠标换成 `player:pointer` 帧送回，这里按语义
   * 处理：单击 = 聚焦页面 + 选中播放头那一条，双击 = 播放/暂停。
   *
   * 用 ref 读最新状态：订阅只建立一次，不必因每次渲染换闭包而重连。
   *
   * 手势口径（4.22.5 起）：单击 = 聚焦页面 + 选中播放头字幕 + 播放/暂停；
   * 双击同样只算一次播放/暂停——单击用 220ms 防抖，双击到达时撤销单击的定时器，
   * 否则一次双击会连发两个 down + 一个 dblclick，状态被翻转三次。
   */
  const clickStateRef = useRef({ index: -1, live: false, workspace })
  clickStateRef.current = { index: currentIndex, live: isLive, workspace }
  useEffect(() => {
    const controls = getPlayerControls()
    if (!controls?.onPlayerPointer) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const toggle = (): void => {
      const state = clickStateRef.current
      if (state.live) state.workspace.playPause()
    }
    const off = controls.onPlayerPointer((payload) => {
      const state = clickStateRef.current
      if (payload.kind === 'dblclick') {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        toggle()
        return
      }
      if (payload.kind !== 'down') return
      document.getElementById('page-edit')?.focus()
      if (state.index >= 0) state.workspace.selectOnly(state.index)
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        toggle()
      }, 220)
    })
    return () => {
      if (timer) clearTimeout(timer)
      off?.()
    }
  }, [])

  /**
   * 视频区原生拖放（`player:drop`）：mpv 子窗盖在视频区上时 DOM 收不到 drop，
   * daemon 在子窗 WndProc（WM_DROPFILES）读路径发上来，这里交给 workspace 按扩展名分发。
   */
  const dropStateRef = useRef({ active, workspace, shell })
  dropStateRef.current = { active, workspace, shell }
  useEffect(() => {
    const controls = getPlayerControls()
    if (!controls?.onPlayerDrop) return
    const off = controls.onPlayerDrop((payload) => {
      const state = dropStateRef.current
      if (!state.active) return
      state.workspace.handleDropPaths(payload.paths)
    })
    return () => off?.()
  }, [])

  /**
   * 窗口捕获阶段兜底：文件拖到页面任何位置（section 之外的边栏/子元素
   * stopPropagation 等）都能接管；只在 active 且是文件拖拽时拦截，
   * 不影响页面内文本/控件拖拽。拦截后停止传播，避免与 section 的 onDrop 双触发。
   */
  useEffect(() => {
    const isFileDrag = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types
      return !!types && Array.from(types).includes('Files')
    }
    const onWindowDragOver = (event: DragEvent): void => {
      if (!dropStateRef.current.active || !isFileDrag(event)) return
      event.preventDefault()
    }
    const onWindowDrop = (event: DragEvent): void => {
      if (!dropStateRef.current.active) return
      // preload 捕获可用时由 preload 统一处理（经 player:drop 回投），这里不再重复处理。
      if (dropStateRef.current.shell?.setEditDropCapture) return
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      void dropStateRef.current.workspace.handleDrop(Array.from(files))
    }
    window.addEventListener('dragover', onWindowDragOver, true)
    window.addEventListener('drop', onWindowDrop, true)
    return () => {
      window.removeEventListener('dragover', onWindowDragOver, true)
      window.removeEventListener('drop', onWindowDrop, true)
    }
  }, [])

  /**
   * 编辑页激活期间把文件拖放交给 preload 隔离世界：preload 直接拿原生 File 调
   * webUtils.getPathForFile（不经 contextBridge 传 File），取路径后经主进程以
   * `player:drop` 回投。失活 / 卸载立即关闭，不影响其它页面自己的拖放。
   */
  useEffect(() => {
    shell?.setEditDropCapture?.(active)
    return () => {
      shell?.setEditDropCapture?.(false)
    }
    // 只在激活状态切换时开关；壳层函数稳定，不随 shell 对象身份变化重连。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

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
    if (shell?.setEditDropCapture) return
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
      ref={pageRef}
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
                onPointerDown={() => {
                  document.getElementById('page-edit')?.focus()
                  // 点画面 = 选中播放头所在的这一条（字幕由 mpv 渲染，DOM 层点不到
                  // 文本节点，只能按时间点反查）。空档处保持原选中不动。
                  if (currentIndex >= 0) workspace.selectOnly(currentIndex)
                }}
                onClick={(event) => {
                  // 单击 = 播放/暂停。mpv 子窗开了 HTTRANSPARENT 时点击会穿透到这一层，
                  // 此时 daemon 收不到鼠标、不会发 player:pointer，必须在这里处理；
                  // detail>1 是双击的第二下，不能重复计数。
                  if (event.detail > 1) return
                  document.getElementById('page-edit')?.focus()
                  if (currentIndex >= 0) workspace.selectOnly(currentIndex)
                  if (domClickTimer.current) clearTimeout(domClickTimer.current)
                  domClickTimer.current = setTimeout(() => {
                    domClickTimer.current = null
                    if (isLive) workspace.playPause()
                  }, 220)
                }}
                onDoubleClick={() => {
                  // 不再比对 event.target：画面中心永远是 .ed-content，那样等于永不触发。
                  if (domClickTimer.current) {
                    clearTimeout(domClickTimer.current)
                    domClickTimer.current = null
                  }
                  if (isLive) workspace.playPause()
                }}
              >
                <div className="ed-content">
                  {!workspace.videoPath ? (
                    <div className="ed-video-empty">
                      <span className="dim">尚未打开视频</span>
                    </div>
                  ) : (
                    <>
                      <SubtitleOverlay
                        cue={currentCue}
                        style={workspace.style}
                        aspect={workspace.aspect}
                        selected={workspace.selection.includes(currentIndex)}
                        onStyleChange={workspace.updateStyle}
                        coveredByPlayer={isLive}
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
              key={workspace.activeTrackId ?? 'none'}
              trackName={activeTrack?.name ?? ''}
              trackKind={activeTrack?.kind ?? null}
              style={workspace.style}
              cues={workspace.cues}
              selection={workspace.selection}
              positionMs={workspace.positionMs}
              stats={workspace.stats}
              currentCue={currentCue}
              presets={stylePresets.presets}
              presetFonts={stylePresets.fonts}
              presetDir={stylePresets.dir}
              presetBusy={stylePresets.busy}
              presetMessage={stylePresets.message}
              onImportPresets={() => void stylePresets.importNow()}
              onSelectPrev={gotoPrev}
              onSelectNext={gotoNext}
              onExport={() => workspace.openExport('choice')}
              onStyleChange={workspace.updateStyle}
            />
          </div>

          <Timeline
            tracks={workspace.tracks}
            activeTrackId={workspace.activeTrackId}
            onSelectTrack={workspace.selectTrack}
            onToggleTrackVisible={workspace.toggleTrackVisible}
            onRemoveTrack={workspace.removeTrack}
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

          {drawerOpen && workspace.cues.length > 0 ? (
          <div className={`ed-cue-drawer open`} id="cueDrawer">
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
          ) : null}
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

      <ExportModal
        open={workspace.exportOpen}
        workspace={workspace}
        api={api}
        onClose={workspace.closeExport}
        onOpenCompose={() => setComposeOpen(true)}
      />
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
