/**
 * 设置积木（id = settings，接管旧设置页）。
 *
 * 分工严格照目标：
 *   - 聚合渲染：分组列表来自 schema 清单（SETTINGS_GROUPS），本文件不认识任何具体 key；
 *   - 值来源：dirs / ai / asr / calib 从 Python 设置快照读，其余分组从 AppConfig 读；
 *   - 写回：按路由表分组提交（Python 组走设置服务，未迁组走 config.save）；
 *   - 订阅变化：配置变化后只同步对应路由的草稿；保存成功后只广播分组 id 与 key（不含值）。
 *
 * 不持有其他页面组件，不直接调用 IPC，也不 import 任何兄弟功能页。
 * 主题 / 主题色仍从 FeaturePageProps.shell 注入；未注入时才回退 DOM 桥。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SecretState, SettingsSnapshot, SettingsTestResult } from '../../../../shared/types'
import type { FeaturePageProps } from '../../app/feature-types'
import { Btn, useToast } from '../../ui/primitives'
import {
  buildTestDraft,
  createSettingsApi,
  describeSettingsFailure,
  hintForSettingsError,
  routeOfGroup,
  saveSettingsGroup
} from './api'
import type { SettingsFailure } from './api'
import { SchemaGroupCard } from './components/SchemaGroupCard'
import type { SchemaGroupNotice } from './components/SchemaGroupCard'
import { SchemaIssues } from './components/SchemaIssues'
import { LegacySections } from './legacy/LegacySections'
import {
  buildConfigRouteValues,
  buildEffectiveValues,
  buildSettingsRouteValues,
  countDirtyRestartFields,
  defaultsOf,
  hasSnapshotPartition,
  isFieldVisible,
  isGroupDirty,
  mergeGroupValues,
  mergeRouteValues
} from './runtime/config'
import { secretStateForKey } from './runtime/secret'
import { partitionOfKey } from './runtime/routes'
import { SETTINGS_GROUPS, SETTINGS_SCHEMA_ISSUES } from './schema/registry'
import type { SettingsField, SettingsGroup, SettingsValue } from './schema/types'
import './styles/settings.css'

export type SettingsPageProps = FeaturePageProps

type LoadState = 'loading' | 'ready' | 'error'

function groupOfField(field: SettingsField): SettingsGroup | undefined {
  return SETTINGS_GROUPS.find((group) => group.id === field.group)
}

function secretStatesOf(
  group: SettingsGroup,
  snapshot: SettingsSnapshot | null
): Record<string, SecretState | undefined> {
  const result: Record<string, SecretState | undefined> = {}
  for (const field of group.fields) {
    if (field.type === 'secret') result[field.key] = secretStateForKey(snapshot, field.key)
  }
  return result
}

function fetchedAtLabel(fetchedAt: string): string {
  const date = new Date(fetchedAt)
  return Number.isNaN(date.getTime()) ? fetchedAt : date.toLocaleString()
}

export function SettingsFeaturePage({
  active,
  api: bridge,
  config,
  events,
  shell = null
}: SettingsPageProps) {
  const toast = useToast()
  const service = useMemo(() => createSettingsApi(bridge), [bridge])

  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState<SettingsFailure | null>(null)
  const [draft, setDraft] = useState<Record<string, SettingsValue>>(() =>
    buildEffectiveValues(SETTINGS_GROUPS, config.values, null)
  )

  const [acknowledged, setAcknowledged] = useState<Record<string, boolean>>({})
  const [migrations, setMigrations] = useState<Record<string, boolean>>({})
  const [clears, setClears] = useState<Record<string, boolean>>({})
  const lastSyncedLoadState = useRef<LoadState | null>(null)
  const [savingGroup, setSavingGroup] = useState<string | null>(null)
  const [testingGroup, setTestingGroup] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, SettingsTestResult>>({})
  const [browsingKey, setBrowsingKey] = useState<string | null>(null)
  const [savedRestart, setSavedRestart] = useState<Record<string, number>>({})
  const [notices, setNotices] = useState<Record<string, SchemaGroupNotice>>({})

  const reload = useCallback(async (): Promise<void> => {
    setLoadState('loading')
    setLoadError(null)
    const result = await service.get()
    if (!result.ok || !result.snapshot) {
      const code = result.code ?? 'unknown'
      setSnapshot(null)
      setLoadError({
        code,
        message: describeSettingsFailure(code, result.error),
        hint: service.available
          ? hintForSettingsError(code)
          : '请确认应用由当前版本的 preload 启动（需要 4 个 settings 方法）。'
      })
      setLoadState('error')
      return
    }
    setSnapshot(result.snapshot)
    setLoadState('ready')
    // 重新读取服务端后，之前未保存的「清除密钥」标记全部作废。
    setClears({})
  }, [service])

  useEffect(() => {
    void reload()
  }, [reload])

  /**
   * 初次读取或手动重新读取成功时，同步整批 Python 草稿；保存后的局部快照只由
   * saveGroup 回填本组，避免把其他组没保存的 Python 草稿冲掉。
   */
  useEffect(() => {
    const becameReady = loadState === 'ready' && lastSyncedLoadState.current !== 'ready'
    lastSyncedLoadState.current = loadState
    if (!becameReady) return
    const next = buildSettingsRouteValues(SETTINGS_GROUPS, snapshot)
    setDraft((previous) => mergeRouteValues(previous, next, 'settings'))
  }, [loadState, snapshot])

  /** TS 配置变化后，只同步 config 路由字段，保留 Python 组的未保存草稿。 */
  useEffect(() => {
    const next = buildConfigRouteValues(SETTINGS_GROUPS, config.values)
    setDraft((previous) => mergeRouteValues(previous, next, 'config'))
  }, [config.values])

  const effective = useMemo(
    () => buildEffectiveValues(SETTINGS_GROUPS, config.values, snapshot),
    [config.values, snapshot]
  )

  const isGroupLocked = (group: SettingsGroup): boolean => {
    const route = routeOfGroup(group)
    const needsPython = route === 'settings' || route === 'mixed'
    return needsPython && loadState !== 'ready'
  }

  const changeField = (key: string, value: SettingsValue): void => {
    setDraft((previous) => ({ ...previous, [key]: value }))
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
      setAcknowledged((previous) =>
        previous[key] ? { ...previous, [key]: false } : previous
      )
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

  const saveGroup = async (group: SettingsGroup): Promise<void> => {
    if (isGroupLocked(group)) return
    const restartChanged = countDirtyRestartFields(group.fields, draft, effective)
    setSavingGroup(group.id)
    const result = await saveSettingsGroup(
      service,
      config,
      group,
      draft,
      effective,
      migrations,
      clears
    )
    setSavingGroup(null)

    if (!result.ok) {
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
    const needsRestart =
      result.restartRequired === true || restartChanged > 0
    const restartCountForBanner = needsRestart
      ? restartChanged > 0 ? restartChanged : 1
      : 0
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
    toast(group.title, message, result.warning ? 'warning' : 'success')
    setNotice(group.id, {
      level: result.warning ? 'warning' : needsRestart ? 'warning' : 'ok',
      text: message
    })
  }

  const resetGroup = (group: SettingsGroup): void => {
    setDraft((previous) => ({ ...previous, ...defaultsOf(group.fields) }))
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
    setNotice(group.id, {
      level: 'info',
      text: '已还原为分片声明的默认值；点「保存并应用」后才会写入。'
    })
    toast(group.title, '已还原为默认值，尚未写入', 'info')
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
    const result = await service.pickDirectory({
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

  return (
    <section className={`page${active ? ' active' : ''}`} id="page-settings" data-feature="settings">
      <div className="page-head">
        <div className="page-title">设置</div>
        <div className="page-caption">AI / ASR / 目录 / AI 校准由 Python 设置服务持有；其余未迁分组仍写 TS 配置</div>
      </div>

      <div className="page-scroll settings-scroll">
        <div className="page-stack">
          {!config.ready ? <div className="field-note">正在读取 TS 配置…</div> : null}
          {config.error ? <div className="field-note">TS 配置读取失败：{config.error}</div> : null}

          {loadState === 'loading' ? (
            <div className="field-note stg-service-note">
              正在从 Python 设置服务读取 AI / ASR / 目录 / AI 校准；读取完成前这四组只读。
            </div>
          ) : null}

          {loadState === 'error' && loadError ? (
            <div className="stg-service-error">
              <div className="stg-service-title">Python 设置服务不可用</div>
              <div className="stg-service-message">{loadError.message}</div>
              {loadError.hint ? <div className="field-note">{loadError.hint}</div> : null}
              <div className="hrow">
                <Btn icon="sync" onClick={() => void reload()}>
                  重新读取
                </Btn>
              </div>
              <div className="field-note">
                AI / ASR / 目录 / AI 校准四组保持只读；未迁分组（翻译 / 界面等）仍可正常保存。
              </div>
            </div>
          ) : null}

          {loadState === 'ready' && snapshot ? (
            <div className="field-note stg-service-note">
              当前 AI / ASR / 目录 / AI 校准来自 {snapshot.source === 'python' ? 'Python 设置服务' : snapshot.source}
              （读取于 {fetchedAtLabel(snapshot.fetchedAt)}）；密钥只显示配置状态，不回显内容。
            </div>
          ) : null}

          <SchemaIssues issues={SETTINGS_SCHEMA_ISSUES} />

          {SETTINGS_GROUPS.map((group) => {
            const route = routeOfGroup(group)
            const dirty = isGroupDirty(group.fields, draft, effective, clears)
            const partition = group.fields[0] ? partitionOfKey(group.fields[0].key) : ''
            const waitingForService =
              route === 'settings' &&
              loadState === 'ready' &&
              Boolean(partition) &&
              !hasSnapshotPartition(snapshot, partition)
            const serviceNotice: SchemaGroupNotice | undefined = waitingForService
              ? {
                  level: 'info',
                  text: `等待宿主设置服务提供「${partition}」分区（R4-02）：当前显示的是分片默认值，不是 Python 当前值；保存仍只走 settings:patch，失败会原样显示，不会回落到 config.save。`
                }
              : undefined
            const pendingConfirm = group.fields.filter(
              (field) =>
                Boolean(field.confirm) &&
                isFieldVisible(field, draft) &&
                draft[field.key] !== effective[field.key]
            )
            return (
              <SchemaGroupCard
                key={group.id}
                group={group}
                route={route}
                draft={draft}
                dirty={dirty}
                disabled={isGroupLocked(group)}
                saving={savingGroup === group.id}
                acknowledged={acknowledged}
                migrations={migrations}
                pendingConfirm={pendingConfirm}
                browsingKey={browsingKey}
                secretStates={secretStatesOf(group, snapshot)}
                clearedSecrets={clears}
                testState={testingGroup === group.id ? 'running' : 'idle'}
                testResult={testResults[group.id]}
                savedRestart={savedRestart[group.id] ?? 0}
                notice={notices[group.id] ?? serviceNotice}
                onFieldChange={changeField}
                onBrowse={(field) => void browsePath(field)}
                onAcknowledge={acknowledge}
                onMigrateChange={setMigration}
                onClearSecret={toggleClearSecret}
                onSave={() => void saveGroup(group)}
                onReset={() => resetGroup(group)}
                onTest={() => void runTest(group)}
              />
            )
          })}

          <LegacySections config={config} shell={shell} />
        </div>
      </div>
    </section>
  )
}

export default SettingsFeaturePage
