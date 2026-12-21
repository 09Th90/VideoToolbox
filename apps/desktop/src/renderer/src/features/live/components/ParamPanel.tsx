
/**
 * 参数区：校准模式下拉（18 项，运行中走热更新）+ SRT 只读开关。
 * SRT 始终同步输出，关闭需改 data/live_config.json，本页不提供第二写回路径。
 */
import { Combo, Switch } from '../../../ui/primitives'
import { CALIB_MODES } from '../live-types'

interface ParamPanelProps {
  calibMode: string
  srtEnabled: boolean
  localModel: string
  localModelOptions: string[]
  localModelHint: string
  running: boolean
  busy: boolean
  onCalibChange: (mode: string) => void
  onLocalModelChange: (model: string) => void
}

export function ParamPanel({
  calibMode,
  srtEnabled,
  localModel,
  localModelOptions,
  localModelHint,
  running,
  busy,
  onCalibChange,
  onLocalModelChange
}: ParamPanelProps) {
  const modeOptions = CALIB_MODES.map((item) => ({
    value: item.value,
    label: `${item.label}（${item.value}）`
  }))

  const hasModels = localModelOptions.length > 0
  const modelDisabled = running || busy || !hasModels
  const modelOptions = hasModels
    ? localModelOptions.map((item) => ({ value: item, label: item }))
    : [{ value: localModel || '', label: localModel || '（未检测到本地模型）' }]

  return (
    <>
      <div className="lv-row">
        <span className="lv-label lv-label-297">校准</span>
        <div className="lv-combo-298">
          <Combo value={calibMode} options={modeOptions} onChange={onCalibChange} />
        </div>
        <Switch
          checked={srtEnabled}
          disabled
          onChange={() => undefined}
          title="SRT 始终同步输出；关闭请改 data/live_config.json"
        />
        <span className="lv-note">同步输出 SRT</span>
      </div>

      <div className="lv-row">
        <span className="lv-label lv-label-297">本地模型</span>
        <div className={`lv-combo-298${modelDisabled ? ' lv-disabled' : ''}`}>
          <Combo
            value={localModel}
            options={modelOptions}
            displayText={localModel || '（未检测到本地模型）'}
            onChange={onLocalModelChange}
            title={
              running
                ? '运行中不可切换模型，请先停止'
                : hasModels
                  ? '选择 faster-whisper 本地模型'
                  : '未在 tools/asr_model/faster-whisper 检测到完整模型'
            }
          />
        </div>
        <span className="lv-note lv-grow">{localModelHint}</span>
      </div>
    </>
  )
}
