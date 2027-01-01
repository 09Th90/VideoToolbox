
/**
 * 字幕处理宿主页（三段工作台，对齐原版 v3）：
 * 任务创建已提为应用首页；字幕合成已并入「字幕编辑」页的内嵌字幕入口。
 *
 * - 页面只组合，不直接调用任何 IPC；宿主能力全部经 api.ts；
 * - 首页带入的文件经 app/intake 交给 hooks，自动切到语音转录并开跑；
 * - 设置页入口经 shell.navigate('settings')，不 import 兄弟页面。
 */
import { useState } from 'react'
import type { DragEvent } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { Segmented } from '../../ui/primitives'
import { useSubtitleWorkspace } from './hooks/useSubtitleWorkspace'
import { TranscribePane } from './components/TranscribePane'
import { TranslatePane } from './components/TranslatePane'
import { CalibPane } from './components/CalibPane'
import type { SubtitlePaneId } from './types'
import './styles/subtitle.css'

const PANES = [
  { value: 'transcribe', label: '语音转录' },
  { value: 'translate', label: '字幕翻译' },
  { value: 'calib', label: '字幕校准' }
]

export function SubtitleFeaturePage({
  active,
  api,
  config,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useSubtitleWorkspace({ api, config, events, shell })
  // 拖拽由宿主页统一接管：整页都接住文件，未处理的落点也不会让窗口跳去 file://。
  const [dragging, setDragging] = useState(false)

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    setDragging(false)
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    if (workspace.pane === 'translate') void workspace.dropSubtitleFiles(files, 'translate')
    else if (workspace.pane === 'calib') void workspace.dropSubtitleFiles(files, 'calib')
    else if (workspace.pane === 'transcribe') void workspace.dropTranscribeFiles(files)
  }

  const openSettings = shell
    ? () => {
        shell.navigate('settings')
      }
    : undefined

  return (
    <section
      className={`page${active ? ' active' : ''}${dragging ? ' is-drop' : ''}`}
      id="page-subtitle"
      data-feature="subtitle"
      onDragOver={(event) => {
        event.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={(event) => {
        // dragleave 会从子元素冒泡上来，按边界判断才不会刚进入就灭掉高亮。
        const rect = event.currentTarget.getBoundingClientRect()
        const { clientX: x, clientY: y } = event
        if (x <= rect.left || y <= rect.top || x >= rect.right || y >= rect.bottom) setDragging(false)
      }}
      onDrop={handleDrop}
    >
      <div className="sub-sheet">
        <div className="engine-host">
          <div className="seg-top">
            <Segmented
              value={workspace.pane}
              items={PANES}
              onChange={(value) => workspace.setPane(value as SubtitlePaneId)}
            />
          </div>

          <div className="stack-host">
            <div className={`seg-pane${workspace.pane === 'transcribe' ? ' active' : ''}`} id="pane-transcribe">
              <div className="tab-scroll">
                <div className="tab-stack">
                  <TranscribePane
                    workspace={workspace}
                    asr={config.values.asr}
                    onOpenSettings={openSettings}
                  />
                </div>
              </div>
            </div>

            <div className={`seg-pane${workspace.pane === 'translate' ? ' active' : ''}`} id="pane-translate">
              <TranslatePane workspace={workspace} dragging={dragging} onOpenSettings={openSettings} />
            </div>

            <div className={`seg-pane${workspace.pane === 'calib' ? ' active' : ''}`} id="pane-calib">
              <div className="tab-scroll">
                <div className="tab-stack">
                  <CalibPane
                    workspace={workspace}
                    api={api}
                    events={events}
                    active={Boolean(active) && workspace.pane === 'calib'}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default SubtitleFeaturePage
