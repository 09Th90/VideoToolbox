/**
 * 字幕积木入口（五段工作台）。
 *
 * - 页面只组合，不直接调用任何 IPC；宿主能力全部经 api.ts；
 * - 拖拽路径由 App 壳层注入的 filePathForDroppedFile 解析；
 * - 新增第五段「字幕合成」，既有四段 DOM id 与预览 / 导出流程保留；
 * - 设置页入口经 shell.navigate('settings')，不 import 兄弟页面。
 */
import type { FeaturePageProps } from '../../app/feature-types'
import { Segmented } from '../../ui/primitives'
import { useSubtitleWorkspace } from './hooks/useSubtitleWorkspace'
import { TaskPane } from './components/TaskPane'
import { TranscribePane } from './components/TranscribePane'
import { TranslatePane } from './components/TranslatePane'
import { CalibPane } from './components/CalibPane'
import { ComposePane } from './components/ComposePane'
import type { SubtitlePaneId } from './types'
import './styles/subtitle.css'

const PANES = [
  { value: 'task', label: '任务创建' },
  { value: 'transcribe', label: '语音转录' },
  { value: 'translate', label: '字幕翻译' },
  { value: 'calib', label: '字幕校准' },
  { value: 'compose', label: '字幕合成' }
]

export function SubtitleFeaturePage({
  active,
  api,
  config,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useSubtitleWorkspace({ api, config, events, shell })
  const openSettings = shell
    ? () => {
        shell.navigate('settings')
      }
    : undefined

  return (
    <section className={`page${active ? ' active' : ''}`} id="page-subtitle" data-feature="subtitle">
      <div className="seg-top">
        <Segmented
          value={workspace.pane}
          items={PANES}
          onChange={(value) => workspace.setPane(value as SubtitlePaneId)}
        />
      </div>

      <div className="stack-host">
        <div className={`seg-pane${workspace.pane === 'task' ? ' active' : ''}`} id="pane-task">
          <div className="tab-scroll">
            <div className="tab-stack">
              <TaskPane workspace={workspace} onStart={() => void workspace.startTask()} />
            </div>
          </div>
        </div>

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
          <div className="tab-scroll">
            <div className="tab-stack">
              <TranslatePane workspace={workspace} />
            </div>
          </div>
        </div>

        <div className={`seg-pane${workspace.pane === 'calib' ? ' active' : ''}`} id="pane-calib">
          <div className="tab-scroll">
            <div className="tab-stack">
              <CalibPane workspace={workspace} />
            </div>
          </div>
        </div>

        <div className={`seg-pane${workspace.pane === 'compose' ? ' active' : ''}`} id="pane-compose">
          <div className="tab-scroll">
            <div className="tab-stack">
              <ComposePane workspace={workspace} />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default SubtitleFeaturePage
