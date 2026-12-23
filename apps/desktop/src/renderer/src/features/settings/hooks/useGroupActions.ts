
/**
 * 设置分组编辑动作：草稿改写、自动保存、保存 / 还原 / 测试、目录浏览。
 *
 * 从 page.tsx 原样搬出，页面入口只保留状态装配与布局（隔离门禁 page-too-large）。
 * 动作在渲染期重新创建，闭包读到的是本次渲染的最新 state；
 * 自动保存读 draftRef —— 拖动滑杆时 state 尚未提交，只有 ref 是最新值。
 */
import type { Dispatch, SetStateAction } from 'react'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  SettingsSnapshot,
  SettingsTestResult
} from '../../../../../shared/contracts/settings'
import type { FeatureConfigApi, FeatureEventsApi } from '../../../app/feature-types'
import { useToast } from '../../../ui/primitives'
import { buildTestDraft, saveSettingsGroup } from '../api'
import type { SettingsApi } from '../api'
import type { SchemaGroupNotice } from '../components/SchemaGroupCard'
import {
  buildEffectiveValues,
  countDirtyRestartFields,
  defaultsOf,
  mergeGroupValues
} from '../runtime/config'
import { SETTINGS_GROUPS } from '../schema/registry'
import type { SettingsField, SettingsGroup, SettingsValue } from '../schema/types'

/** 界面 / 外观两组：改一下就写盘，不用再点「保存并应用」。 */
const AUTO_APPLY_GROUPS: ReadonlySet<string> = new Set(['appearance', 'ui'])

/** 这些组里的布尔开关改动后立即防抖写盘，避免用户误以为开关本身会自动固化。 */
const AUTO_SAVE_BOOLEAN_GROUPS: ReadonlySet<string> = new Set(['calib'])

/** 拖动滑杆会连续触发 change，合并成一次写盘，避免每 1% 都打一次 IPC。 */
const AUTO_APPLY_DELAY = 220

export interface GroupActionsContext {
  service: SettingsApi
  bridge: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  snapshot: SettingsSnapshot | null
  setSnapshot: Dispatch<SetStateAction<SettingsSnapshot | null>>
  /** 当前生效值（服务端快照 + 配置合并），用于判断脏值与重启项。 */
  effective: Record<string, SettingsValue>
  draft: Record<string, SettingsValue>
  draftRef: { current: Record<string, SettingsValue> }
  setDraft: Dispatch<SetStateAction<Record<string, SettingsValue>>>
  clears: Record<string, boolean>
  setClears: Dispatch<SetStateAction<Record<string, boolean>>>
  setAcknowledged: Dispatch<SetStateAction<Record<string, boolean>>>
  migrations: Record<string, boolean>
  setMigrations: Dispatch<SetStateAction<Record<string, boolean>>>
  setTestResults: Dispatch<SetStateAction<Record<string, SettingsTestResult>>>
  setBrowsingKey: Dispatch<SetStateAction<string | null>>
  setSavedRestart: Dispatch<SetStateAction<Record<string, number>>>
  setNotices: Dispatch<SetStateAction<Record<string, SchemaGroupNotice>>>
  setSavingGroup: Dispatch<SetStateAction<string | null>>
  setTestingGroup: Dispatch<SetStateAction<string | null>>
  autoSaveTimers: { current: Record<string, number> }
  /** 每组一条串行队列：连续拖动时后一次写盘必须排在前一次之后。 */
  saveChains: { current: Record<string, Promise<void>> }
  isGroupLocked: (group: SettingsGroup) => boolean
}

export function useGroupActions(context: GroupActionsContext) {
  const {
    service,
    bridge,
    config,
    events,
    snapshot,
    setSnapshot,
    effective,
    draft,
    draftRef,
    setDraft,
    clears,
    setClears,
    setAcknowledged,
    migrations,
    setMigrations,
    setTestResults,
    setBrowsingKey,
    setSavedRestart,
    setNotices,
    setSavingGroup,
    setTestingGroup,
    autoSaveTimers,
    saveChains,
    isGroupLocked
  } = context
  const toast = useToast()

  const saveGroup = async (
    group: SettingsGroup,
    draftOverride?: Record<string, SettingsValue>,
    options?: { silent?: boolean }
  ): Promise<void> => {
    if (isGroupLocked(group)) return
    // 手动点「保存并应用」时先取消排队中的自动保存，避免两次写入同一组。
    const queued = autoSaveTimers.current[group.id]
    if (queued) {
      window.clearTimeout(queued)
      delete autoSaveTimers.current[group.id]
    }
    const silent = options?.silent === true
    const currentDraft = draftOverride ?? draftRef.current
    const restartChanged = countDirtyRestartFields(group.fields, currentDraft, effective)
    if (!silent) setSavingGroup(group.id)
    const result = await saveSettingsGroup(
      service,
      config,
      group,
      currentDraft,
      effective,
      migrations,
      clears
    )
    if (!silent) setSavingGroup(null)

    if (!result.ok) {
      // 自动保存时「没有可提交的改动」是正常情况（值已经落盘），不要弹错误。
      if (result.code === 'empty-patch' && (silent || AUTO_APPLY_GROUPS.has(group.id))) {
        if (!silent) toast(group.title, '当前没有待保存的改动，界面已即时生效。', 'info')
        return
      }
      if (result.snapshot) setSnapshot(result.snapshot)
      const message = result.error ?? '保存失败'
      toast(group.title, message, 'error')
      setNotice(group.id, { level: 'error', text: message })
      return
    }

    if (result.snapshot) setSnapshot(result.snapshot)
    const nextValues = buildEffectiveValues(
      SETTINGS_GROUPS,
      result.configValues ?? config.values,
      result.snapshot ?? snapshot
    )
    setDraft((previous) => mergeGroupValues(previous, nextValues, group.fields))
    const needsRestart = result.restartRequired === true || restartChanged > 0
    const restartCountForBanner = needsRestart ? (restartChanged > 0 ? restartChanged : 1) : 0
    setSavedRestart((previous) => ({ ...previous, [group.id]: restartCountForBanner }))
    setMigrations((previous) => {
      const next = { ...previous }
      for (const field of group.fields) {
        if (field.migrateLabel) delete next[field.key]
      }
      return next
    })
    setAcknowledged((previous) => {
      const next = { ...previous }
      for (const field of group.fields) {
        if (field.confirm) delete next[field.key]
      }
      return next
    })
    setClears((previous) => {
      const next = { ...previous }
      for (const field of group.fields) {
        if (field.type === 'secret') delete next[field.key]
      }
      return next
    })
    setTestResults((previous) => {
      if (!(group.id in previous)) return previous
      const next = { ...previous }
      delete next[group.id]
      return next
    })

    // 只广播分组与 key，不带任何值（密钥也不例外）。
    events.emit('settings.groupSaved', {
      group: group.id,
      keys: group.fields.map((field) => field.key)
    })

    const base = needsRestart
      ? `已保存；${restartCountForBanner} 项需重启程序才完全生效。`
      : '已保存并即时生效。'
    const message = result.warning ? `${base} ${result.warning}` : base
    if (!silent) toast(group.title, message, result.warning ? 'warning' : 'success')
    setNotice(group.id, {
      level: result.warning ? 'warning' : needsRestart ? 'warning' : 'ok',
      // 自动保存不弹提示，只留一行「已即时生效」，避免拖一次滑杆弹十次窗。
      text: silent && !result.warning ? '已即时生效并保存。' : message
    })
  }

  /** 立刻把某组的最新草稿写盘（清掉待触发的防抖计时器，再挂到串行队列尾部）。 */
  function flushAutoSave(group: SettingsGroup): void {
    const timer = autoSaveTimers.current[group.id]
    if (timer) {
      window.clearTimeout(timer)
      delete autoSaveTimers.current[group.id]
    }
    const previous = saveChains.current[group.id] ?? Promise.resolve()
    saveChains.current[group.id] = previous
      .then(() => saveGroup(group, draftRef.current, { silent: true }))
      .catch(() => undefined)
  }

  /** 界面 / 外观字段或校准布尔开关改动后防抖合并，再走一次静默保存。 */
  function scheduleAutoSave(group: SettingsGroup, field?: SettingsField): void {
    const autoApply =
      AUTO_APPLY_GROUPS.has(group.id) ||
      (field?.type === 'boolean' && AUTO_SAVE_BOOLEAN_GROUPS.has(group.id))
    if (!autoApply || isGroupLocked(group)) return
    const timer = autoSaveTimers.current[group.id]
    if (timer) window.clearTimeout(timer)
    autoSaveTimers.current[group.id] = window.setTimeout(() => {
      delete autoSaveTimers.current[group.id]
      flushAutoSave(group)
    }, AUTO_APPLY_DELAY)
  }

  const changeField = (key: string, value: SettingsValue): void => {
    const nextDraft = { ...draftRef.current, [key]: value }
    draftRef.current = nextDraft
    setDraft(nextDraft)
    // 重新输入内容意味着放弃「清除服务端密钥」的待保存标记。
    setClears((previous) => {
      if (!previous[key]) return previous
      const next = { ...previous }
      delete next[key]
      return next
    })
    const owner = SETTINGS_GROUPS.find((group) => group.fields.some((field) => field.key === key))
    const field = owner?.fields.find((item) => item.key === key)
    // 一旦重新编辑数据根路径，迁移开关回到默认关闭，避免沿用上一次的勾选。
    if (field?.migrateLabel) {
      setMigrations((previous) => ({ ...previous, [key]: false }))
    }
    // 确认框同样不持久化：值再次变化后必须重新勾选，不能沿用上一次的确认。
    if (field?.confirm) {
      setAcknowledged((previous) => (previous[key] ? { ...previous, [key]: false } : previous))
    }
    if (owner) {
      setTestResults((previous) => {
        if (!(owner.id in previous)) return previous
        const next = { ...previous }
        delete next[owner.id]
        return next
      })
      setSavedRestart((previous) => {
        if (!(owner.id in previous)) return previous
        const next = { ...previous }
        delete next[owner.id]
        return next
      })
      // 界面 / 外观 / 校准布尔开关：改一下就写盘，不用再点「保存并应用」。
      scheduleAutoSave(owner, field)
    }
  }

  const acknowledge = (key: string, checked: boolean): void => {
    setAcknowledged((previous) => ({ ...previous, [key]: checked }))
  }

  /**
   * 清除服务端密钥只在内存里标记，点「保存并应用」才下发 clearSecret。
   * 再点一次可撤销标记；输入新密钥会自动撤销。
   */
  const toggleClearSecret = (key: string): void => {
    const owner = SETTINGS_GROUPS.find((group) => group.fields.some((field) => field.key === key))
    const field = owner?.fields.find((item) => item.key === key)
    if (!field || field.type !== 'secret') return

    setClears((previous) => {
      const next = { ...previous }
      if (next[key]) delete next[key]
      else next[key] = true
      return next
    })
    if (!clears[key]) {
      setDraft((previous) => ({ ...previous, [key]: '' }))
    }
    if (owner) {
      setTestResults((previous) => {
        if (!(owner.id in previous)) return previous
        const next = { ...previous }
        delete next[owner.id]
        return next
      })
    }
  }

  const setMigration = (key: string, checked: boolean): void => {
    setMigrations((previous) => ({ ...previous, [key]: checked }))
  }

  const setNotice = (groupId: string, notice: SchemaGroupNotice | null): void => {
    setNotices((previous) => {
      const next = { ...previous }
      if (notice) next[groupId] = notice
      else delete next[groupId]
      return next
    })
  }

  const resetGroup = (group: SettingsGroup): void => {
    const nextDraft = { ...draftRef.current, ...defaultsOf(group.fields) }
    draftRef.current = nextDraft
    setDraft(nextDraft)
    setAcknowledged((previous) => {
      const next = { ...previous }
      for (const field of group.fields) delete next[field.key]
      return next
    })
    setMigrations((previous) => {
      const next = { ...previous }
      for (const field of group.fields) delete next[field.key]
      return next
    })
    setClears((previous) => {
      const next = { ...previous }
      for (const field of group.fields) delete next[field.key]
      return next
    })
    setSavedRestart((previous) => {
      const next = { ...previous }
      delete next[group.id]
      return next
    })
    // 界面 / 外观还原默认也应该当场回到默认外观，而不是等一次保存。
    const autoApply = AUTO_APPLY_GROUPS.has(group.id)
    scheduleAutoSave(group)
    setNotice(group.id, {
      level: 'info',
      text: autoApply
        ? '已还原为默认值，正在写回。'
        : '已还原为分片声明的默认值；点「保存并应用」后才会写入。'
    })
    toast(
      group.title,
      autoApply ? '已还原为默认值并即时应用' : '已还原为默认值，尚未写入',
      'info'
    )
  }

  const runTest = async (group: SettingsGroup): Promise<void> => {
    const target = group.test?.target
    if (!target) {
      toast(group.title, group.test?.hint ?? '本组没有声明可测试目标', 'info')
      return
    }
    if (isGroupLocked(group)) return

    setTestingGroup(group.id)
    setTestResults((previous) => {
      const next = { ...previous }
      delete next[group.id]
      return next
    })

    const result = await service.test(target, buildTestDraft(group, draft))
    setTestingGroup(null)
    setTestResults((previous) => ({ ...previous, [group.id]: result }))

    toast(
      group.title,
      result.ok ? `测试通过：${result.message}` : `测试失败：${result.message}`,
      result.ok ? 'success' : 'error'
    )
  }

  const browsePath = async (field: SettingsField): Promise<void> => {
    const group = groupOfField(field)
    if (!group || isGroupLocked(group)) return

    setBrowsingKey(field.key)
    const mediaPicker = (
      bridge as unknown as {
        pickMedia?: (options: {
          title?: string
          defaultPath?: string
          kind?: 'media' | 'image'
        }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
      }
    ).pickMedia
    const wantImage = field.browseKind === 'image' && typeof mediaPicker === 'function'
    const result = wantImage
      ? await mediaPicker!({
          title: `选择${field.label}`,
          defaultPath: String(draft[field.key] ?? '').trim() || undefined,
          kind: 'image'
        })
      : await service.pickDirectory({
          title: `选择${field.label}`,
          defaultPath: String(draft[field.key] ?? '').trim() || undefined
        })
    setBrowsingKey(null)

    if (result.canceled) {
      setNotice(group.id, {
        level: 'info',
        text: `已取消选择「${field.label}」，未修改任何值。`
      })
      toast('目录选择', '已取消，未修改任何值', 'info')
      return
    }

    if (!result.ok || !result.path) {
      const message = result.error || '目录选择失败：服务未返回路径。'
      setNotice(group.id, { level: 'error', text: message })
      toast('目录选择', message, 'error')
      return
    }

    changeField(field.key, result.path)
    setSavedRestart((previous) => {
      const next = { ...previous }
      delete next[group.id]
      return next
    })
    setNotice(group.id, {
      level: 'ok',
      text: `已选择「${field.label}」：${result.path}（尚未保存）`
    })
    toast('目录已选择', result.path, 'success')
  }

  const chipSave = (key: string, value: SettingsValue): void => {
    const owner = SETTINGS_GROUPS.find((group) => group.fields.some((field) => field.key === key))
    if (!owner) return
    const merged = { ...draftRef.current, [key]: value }
    draftRef.current = merged
    setDraft(merged)
    void saveGroup(owner, merged)
  }

  function groupOfField(field: SettingsField): SettingsGroup | undefined {
    return SETTINGS_GROUPS.find((group) => group.id === field.group)
  }

  return {
    changeField,
    acknowledge,
    toggleClearSecret,
    setMigration,
    setNotice,
    saveGroup,
    resetGroup,
    runTest,
    browsePath,
    chipSave
  }
}
