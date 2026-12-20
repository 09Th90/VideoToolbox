
/**
 * 字幕工作区 · 声纹筛选子域 Hook。
 * 真值在 selection.json（与 Python 引擎同一份），config 同名字段仅作旧快照回填。
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  LogLevel,
  LogScope
} from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import {
  pickMediaPath,
  voiceprintDelete as deleteVoiceprintRequest,
  voiceprintEnroll as enrollVoiceprintRequest,
  voiceprintSelect as selectVoiceprintRequest,
  voiceprintSetAutoFilter,
  voiceprintStatus
} from '../api'

export interface UseSubtitleVoiceprintOptions {
  api: SubtitleApi
  pushLog: (scope: LogScope, text: string, level?: LogLevel) => void
  initialAutoFilter: boolean
}

export function useSubtitleVoiceprint(options: UseSubtitleVoiceprintOptions) {
  const { api, pushLog, initialAutoFilter } = options
  const [voiceprintAutoFilter, setVoiceprintAutoFilterState] = useState(initialAutoFilter)
  // 声纹真值以 selection.json 为准；config 里的同名字段只作旧快照兼容。
  const [vpTemplates, setVpTemplates] = useState<string[]>([])
  const [vpSelection, setVpSelection] = useState<string[]>([])
  const [vpDir, setVpDir] = useState('')
  const [voiceprintBusy, setVoiceprintBusy] = useState(false)
  const [voiceprintNote, setVoiceprintNote] = useState('')
  const [voiceSource, setVoiceSource] = useState('')
  const [voiceAutoSegment, setVoiceAutoSegment] = useState(true)
  const [voiceStartAt, setVoiceStartAt] = useState(0)
  const [voiceDuration, setVoiceDuration] = useState(20)
  const [voiceSpeaker, setVoiceSpeaker] = useState('主播')
  const [voiceAppend, setVoiceAppend] = useState(false)

  /** 读声纹真值（selection.json）：模板、启用名单、筛选开关一起回填。 */
  const refreshVoiceprints = useCallback(async () => {
    const result = await voiceprintStatus(api)
    if (!result.ok || !result.status) {
      setVoiceprintNote(result.error ?? '声纹服务不可用')
      return
    }
    setVpTemplates(result.status.templates)
    setVpSelection(result.status.selection)
    setVpDir(result.status.dir)
    setVoiceprintAutoFilterState(result.status.autoFilter)
    setVoiceprintNote('')
  }, [api])

  useEffect(() => {
    void refreshVoiceprints()
  }, [refreshVoiceprints])

  /** 声纹筛选开关：写 selection.json 的 auto_filter（Python 引擎读的就是它）。 */
  const setVoiceprintAutoFilter = useCallback(
    async (enabled: boolean) => {
      const previous = voiceprintAutoFilter
      setVoiceprintAutoFilterState(enabled)
      const result = await voiceprintSetAutoFilter(api, enabled)
      if (!result.ok) {
        setVoiceprintAutoFilterState(previous)
        pushLog('transcribe', `声纹筛选开关未保存：${result.error ?? '未知原因'}`, 'err')
        return
      }
      if (result.status) setVoiceprintAutoFilterState(result.status.autoFilter)
      pushLog('transcribe', enabled ? '已开启声纹筛选（只保留匹配字幕）' : '已关闭声纹筛选', 'info')
    },
    [api, pushLog, voiceprintAutoFilter]
  )

  /** 勾选 / 取消勾选一个声纹：整份名单落盘，失败回滚。 */
  const selectVoiceprint = useCallback(
    async (name: string, checked: boolean) => {
      const previous = vpSelection
      const next = checked
        ? Array.from(new Set([...vpSelection, name]))
        : vpSelection.filter((item) => item !== name)
      setVpSelection(next)
      const result = await selectVoiceprintRequest(api, next)
      if (!result.ok || !result.status) {
        setVpSelection(previous)
        pushLog('transcribe', `声纹名单未保存：${result.error ?? '未知原因'}`, 'err')
        return
      }
      setVpSelection(result.status.selection)
    },
    [api, pushLog, vpSelection]
  )

  const deleteVoiceprint = useCallback(
    async (name: string) => {
      const result = await deleteVoiceprintRequest(api, name)
      if (!result.ok || !result.status) {
        pushLog('transcribe', `删除声纹失败：${result.error ?? '未知原因'}`, 'err')
        return
      }
      setVpTemplates(result.status.templates)
      setVpSelection(result.status.selection)
      pushLog('transcribe', `已删除声纹「${name}」`, 'info')
    },
    [api, pushLog]
  )

  const pickVoiceSource = useCallback(async () => {
    const picked = await pickMediaPath(api, '选择主播人声素材')
    if (!picked.ok || picked.canceled || !picked.path) return
    setVoiceSource(picked.path)
  }, [api])

  /** 录入：自动选段走 Python `enroll_auto`（含素材体检），手工则传起止秒。 */
  const enrollVoiceprint = useCallback(async () => {
    if (!voiceSource.trim()) {
      pushLog('transcribe', '请先选择含主播人声的音视频。', 'warn')
      return
    }
    setVoiceprintBusy(true)
    setVoiceprintNote('正在录入声纹（解码 + 推理，可能需要几十秒）…')
    pushLog(
      'transcribe',
      `开始声纹录入：${voiceSource}（${voiceAutoSegment ? '自动选段' : `起点 ${voiceStartAt}s / ${voiceDuration}s`}）`,
      'info'
    )
    const result = await enrollVoiceprintRequest(api, {
      src: voiceSource.trim(),
      auto: voiceAutoSegment,
      start: voiceStartAt,
      duration: voiceDuration,
      name: voiceSpeaker.trim() || '主播',
      append: voiceAppend
    })
    setVoiceprintBusy(false)
    if (!result.ok) {
      const message = result.error ?? '声纹录入失败'
      setVoiceprintNote(message)
      pushLog('transcribe', message, 'err')
      return
    }
    if (result.status) {
      setVpTemplates(result.status.templates)
      setVpSelection(result.status.selection)
      setVoiceprintAutoFilterState(result.status.autoFilter)
    }
    setVoiceprintNote(result.detail ?? '')
    pushLog(
      'transcribe',
      `声纹录入完成：${result.enrolledName ?? voiceSpeaker}${result.detail ? `（${result.detail}）` : ''}`,
      'ok'
    )
  }, [api, pushLog, voiceAppend, voiceAutoSegment, voiceDuration, voiceSource, voiceSpeaker, voiceStartAt])

  return {
    voiceprintAutoFilter,
    vpTemplates,
    vpSelection,
    vpDir,
    voiceprintBusy,
    voiceprintNote,
    voiceSource,
    setVoiceSource,
    voiceAutoSegment,
    setVoiceAutoSegment,
    voiceStartAt,
    setVoiceStartAt,
    voiceDuration,
    setVoiceDuration,
    voiceSpeaker,
    setVoiceSpeaker,
    voiceAppend,
    setVoiceAppend,
    refreshVoiceprints,
    setVoiceprintAutoFilter,
    selectVoiceprint,
    deleteVoiceprint,
    pickVoiceSource,
    enrollVoiceprint
  }
}