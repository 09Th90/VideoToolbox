/**
 * 校准设置的单一真源 hook（字幕校准页使用）。
 *
 * - 初载、页面重新激活、设置页保存 calib 分组（settings.groupSaved）三路重读；
 * - 保存以服务端返回的 settings 快照为准：失败保留旧值并暴露错误，不翻转 UI；
 * - 保存成功后广播 calib.settingsChanged，让设置页同步未脏字段。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  AiSettingsView,
  CalibSettingsPatch,
  CalibSettingsView,
  HermesSettingsView
} from '../../../../../shared/contracts/settings'
import type { FeatureEventsApi } from '../../../app/feature-types'
import { calibReadSettings, calibSaveSettings } from '../api'

export type CalibSettingsStatus = 'loading' | 'ready' | 'error'
export type CalibPatchKey = keyof CalibSettingsPatch

export interface UseCalibSettingsResult {
  status: CalibSettingsStatus
  calib: CalibSettingsView | null
  ai: AiSettingsView | null
  hermes: HermesSettingsView | null
  /** 最近一次读取或保存失败的可读原因（成功保存/重读后清空）。 */
  error: string
  saving: boolean
  reload: () => Promise<void>
  patch: (key: CalibPatchKey, value: CalibSettingsPatch[CalibPatchKey]) => Promise<boolean>
}

function savedGroupOf(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const group = (payload as { group?: unknown }).group
  return typeof group === 'string' ? group : ''
}

export function useCalibSettings({
  api,
  events,
  active
}: {
  api: SubtitleApi
  events?: FeatureEventsApi
  active: boolean
}): UseCalibSettingsResult {
  const [status, setStatus] = useState<CalibSettingsStatus>('loading')
  const [calib, setCalib] = useState<CalibSettingsView | null>(null)
  const [ai, setAi] = useState<AiSettingsView | null>(null)
  const [hermes, setHermes] = useState<HermesSettingsView | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const aliveRef = useRef(true)
  const readSeqRef = useRef(0)
  const prevActiveRef = useRef(active)

  const reload = useCallback(async (): Promise<void> => {
    const seq = ++readSeqRef.current
    const result = await calibReadSettings(api)
    if (!aliveRef.current || seq !== readSeqRef.current) return
    if (result.ok) {
      setCalib(result.calib)
      setAi(result.ai)
      setHermes(result.hermes ?? null)
      setStatus('ready')
      setError('')
      return
    }
    setStatus('error')
    setError(result.error)
  }, [api])

  useEffect(() => {
    aliveRef.current = true
    void reload()
    return () => {
      aliveRef.current = false
    }
  }, [reload])

  // 页面从后台切回校准页时重读：设置页可能改过 calib / AI 字段。
  useEffect(() => {
    if (active && !prevActiveRef.current) void reload()
    prevActiveRef.current = active
  }, [active, reload])

  // 设置页保存 calib 分组后重读（含自动保存的布尔开关）。
  useEffect(() => {
    if (!events || typeof events.on !== 'function') return
    return events.on('settings.groupSaved', (payload) => {
      if (savedGroupOf(payload) === 'calib') void reload()
    })
  }, [events, reload])

  const patch = useCallback(
    async (key: CalibPatchKey, value: CalibSettingsPatch[CalibPatchKey]): Promise<boolean> => {
      setSaving(true)
      setError('')
      try {
        const body = { [key]: value } as CalibSettingsPatch
        const result = await calibSaveSettings(api, body)
        if (!aliveRef.current) return false
        if (!result.ok) {
          setError(result.error)
          return false
        }
        readSeqRef.current += 1
        setCalib(result.calib)
        setStatus('ready')
        events?.emit('calib.settingsChanged', { calib: result.calib })
        return true
      } finally {
        if (aliveRef.current) setSaving(false)
      }
    },
    [api, events]
  )

  return { status, calib, ai, hermes, error, saving, reload, patch }
}
