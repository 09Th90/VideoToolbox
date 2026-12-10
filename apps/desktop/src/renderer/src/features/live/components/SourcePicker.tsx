// @version 4.22.5

/**
 * 音源选择器：loopback / mic / wav 三选，设备下拉 + 刷新，WAV 路径回填。
 * 所有动作由页面转交 workspace hook，组件本身不接触 IPC。
 */
import { useMemo } from 'react'
import { Btn, Combo } from '../../../ui/primitives'
import type { LiveSourceKind } from '../../../../../shared/types'
import type { DeviceNote, LiveDeviceEntry } from '../live-types'
import { SOURCE_OPTIONS } from '../live-types'

interface SourcePickerProps {
  sourceKind: LiveSourceKind
  device: string
  devices: LiveDeviceEntry[]
  deviceNote: DeviceNote
  wavPath: string
  running: boolean
  busy: boolean
  onSourceChange: (kind: LiveSourceKind) => void
  onDeviceChange: (name: string) => void
  onRefresh: () => void
  onBrowseWav: () => void
  onWavChange: (path: string) => void
}

export function SourcePicker({
  sourceKind,
  device,
  devices,
  deviceNote,
  wavPath,
  running,
  busy,
  onSourceChange,
  onDeviceChange,
  onRefresh,
  onBrowseWav,
  onWavChange
}: SourcePickerProps) {
  const isWav = sourceKind === 'wav'
  const deviceDisabled = running || isWav
  const sourceDisabled = running

  const deviceOptions = useMemo(() => {
    if (deviceNote === 'failed') return [{ value: '', label: '（设备枚举失败）' }]
    if (deviceNote === 'na') return [{ value: '', label: '（WAV 模式不选设备）' }]
    if (deviceNote === 'empty' || devices.length === 0) return [{ value: '', label: '（无可用设备）' }]
    return devices.map((entry) => ({
      value: entry.name,
      label: entry.default ? `${entry.name}（默认）` : entry.name
    }))
  }, [deviceNote, devices])

  return (
    <>
      <div className="lv-row">
        <span className="lv-label lv-label-221">音源</span>
        <div className={`lv-combo-221${sourceDisabled ? ' lv-disabled' : ''}`}>
          <Combo
            value={sourceKind}
            options={SOURCE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) => onSourceChange(value as LiveSourceKind)}
          />
        </div>
        <div className={`lv-combo-221${deviceDisabled ? ' lv-disabled' : ''}`}>
          <Combo
            value={device}
            options={deviceOptions}
            onChange={onDeviceChange}
            title={deviceNote === 'failed' ? '设备枚举失败，请查看日志' : undefined}
          />
        </div>
        <Btn icon="sync" className="lv-btn-221" disabled={deviceDisabled || busy} onClick={onRefresh}>
          刷新设备
        </Btn>
      </div>

      <div className="lv-row">
        <span className="lv-label lv-label-29">WAV</span>
        <input
          className="lv-input lv-grow"
          value={wavPath}
          placeholder="选择 16 kHz / 单声道 / 16-bit WAV"
          spellCheck={false}
          disabled={running || !isWav}
          onChange={(event) => onWavChange(event.target.value)}
        />
        <Btn icon="folder" className="lv-btn-88" disabled={running || !isWav} onClick={onBrowseWav}>
          浏览…
        </Btn>
      </div>
    </>
  )
}
