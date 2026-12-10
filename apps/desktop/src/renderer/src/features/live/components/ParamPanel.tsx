// @version 4.22.5

/**
 * 参数区：校准模式下拉（18 项，运行中走热更新）+ SRT 只读开关。
 * SRT 始终同步输出，关闭需改 data/live_config.json，本页不提供第二写回路径。
 */
import { Combo, Switch } from '../../../ui/primitives'
import { CALIB_MODES } from '../live-types'

interface ParamPanelProps {
  calibMode: string
  srtEnabled: boolean
  onCalibChange: (mode: string) => void
}

export function ParamPanel({ calibMode, srtEnabled, onCalibChange }: ParamPanelProps) {
  const modeOptions = CALIB_MODES.map((item) => ({
    value: item.value,
    label: `${item.label}（${item.value}）`
  }))

  return (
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
  )
}
