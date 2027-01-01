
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
 * 主题 / 主题色 / 缩放已收进 config.json 的 ui 分区，本页只按声明式分组读写，不再需要壳层注入。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  SecretState,
  SettingsSnapshot,
  SettingsTestResult
} from '../../../../shared/contracts/settings'
import type { FeaturePageProps } from '../../app/feature-types'
import { Btn, FieldRow } from '../../ui/primitives'
import { createSettingsApi, describeSettingsFailure, hintForSettingsError, routeOfGroup } from './api'
import type { SettingsFailure } from './api'
import { SchemaGroupCard } from './components/SchemaGroupCard'
import type { SchemaGroupNotice } from './components/SchemaGroupCard'
import { ModelServiceCard } from './components/ModelServiceCard'
import { OutputCapRow } from './components/OutputCapRow'
import { ReasoningEffortRow } from './components/ReasoningEffortRow'
import { SchemaIssues } from './components/SchemaIssues'
import { SETTINGS_ENTRIES, SettingsHome } from './components/SettingsHome'
import type { SettingsEntryId } from './components/SettingsHome'
import { AboutSection } from './legacy/AboutSection'
import { SyncSection } from './legacy/SyncSection'
import { DecisionSection } from './components/DecisionSection'
import { StorageSection } from './components/StorageSection'
import { useGroupActions } from './hooks/useGroupActions'
import {
  buildConfigRouteValues,
  buildEffectiveValues,
  buildSettingsRouteValues,
  hasSnapshotPartition,
  isFieldVisible,
  isGroupDirty,
  mergeCleanValues,
  mergeRouteValues
} from './runtime/config'
import { secretStateForKey } from './runtime/secret'
import { partitionOfKey } from './runtime/routes'
import { SETTINGS_GROUPS, SETTINGS_SCHEMA_ISSUES } from './schema/registry'
import type { SettingsGroup, SettingsValue } from './schema/types'
import { normalizeEffortForModel } from '../../../../shared/ai-model-caps'
import './styles/settings.css'

export type SettingsPageProps = FeaturePageProps

type LoadState = 'loading' | 'ready' | 'error'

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

export function SettingsFeaturePage({
  active,
  api: bridge,
  config,
  events
}: SettingsPageProps) {
  const service = useMemo(() => createSettingsApi(bridge), [bridge])

  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState<SettingsFailure | null>(null)
  const [entry, setEntry] = useState<SettingsEntryId | 'home'>('home')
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

  /** 自动保存读到的一定是最新草稿：拖动时 state 还没提交，只能认这个 ref。 */
  const draftRef = useRef(draft)
  /** 上一次同步过的 TS 配置快照：用于判断 config 路由字段的草稿是否被用户改过。 */
  const lastConfigValues = useRef(config.values)
  /** 供外部同步读取的最新生效值 / 快照 / TS 配置值（异步回调里不读过期闭包）。 */
  const effectiveRef = useRef<Record<string, SettingsValue>>({})
  const snapshotRef = useRef<SettingsSnapshot | null>(null)
  const configValuesRef = useRef(config.values)
  const autoSaveTimers = useRef<Record<string, number>>({})
  /** 每组一条串行队列：连续拖动时后一次写盘必须排在前一次之后，避免旧值覆盖新值。 */
  const saveChains = useRef<Record<string, Promise<void>>>({})

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  useEffect(
    () => () => {
      for (const timer of Object.values(autoSaveTimers.current)) window.clearTimeout(timer)
    },
    []
  )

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

  /**
   * TS 配置变化后，只同步 config 路由字段：没动过的草稿跟随新配置，有未保存改动的草稿保留，
   * 避免别的分组 / 页面写一次 config.save（如下载并发、模型推荐输出上限）就把未保存草稿冲掉。
   */
  useEffect(() => {
    const previousValues = lastConfigValues.current
    lastConfigValues.current = config.values
    const previousRoute = buildConfigRouteValues(SETTINGS_GROUPS, previousValues)
    const nextRoute = buildConfigRouteValues(SETTINGS_GROUPS, config.values)
    const merged = { ...draftRef.current }
    for (const [key, value] of Object.entries(nextRoute)) {
      const clean = merged[key] === previousRoute[key]
      if (clean || merged[key] === value) merged[key] = value
    }
    draftRef.current = merged
    setDraft(merged)
  }, [config.values])

  useEffect(() => {
    configValuesRef.current = config.values
  }, [config.values])

  const effective = useMemo(
    () => buildEffectiveValues(SETTINGS_GROUPS, config.values, snapshot),
    [config.values, snapshot]
  )

  useEffect(() => {
    effectiveRef.current = effective
    snapshotRef.current = snapshot
  }, [effective, snapshot])

  /**
   * 校准页保存 calib 设置后局部回读 settings 快照并只同步未脏字段：
   * 不切 loadState、不整批覆盖草稿，用户正在编辑的脏字段保持不动。
   */
  const syncCalibFromServer = useCallback(async (): Promise<void> => {
    if (!snapshotRef.current) return
    const result = await service.get()
    if (!result.ok || !result.snapshot) return
    const nextEffective = buildEffectiveValues(SETTINGS_GROUPS, configValuesRef.current, result.snapshot)
    const calibKeys =
      SETTINGS_GROUPS.find((group) => group.id === 'calib')?.fields.map((field) => field.key) ?? []
    const merged = mergeCleanValues(draftRef.current, effectiveRef.current, nextEffective, calibKeys)
    draftRef.current = merged
    setDraft(merged)
    snapshotRef.current = result.snapshot
    setSnapshot(result.snapshot)
  }, [service])

  useEffect(() => {
    if (!events || typeof events.on !== 'function') return
    return events.on('calib.settingsChanged', () => {
      void syncCalibFromServer()
    })
  }, [events, syncCalibFromServer])

  // 从校准页切回设置页时回读一次，避免错过后台事件。
  const prevActiveRef = useRef(Boolean(active))
  useEffect(() => {
    const nowActive = Boolean(active)
    if (nowActive && !prevActiveRef.current) void syncCalibFromServer()
    prevActiveRef.current = nowActive
  }, [active, syncCalibFromServer])

  const activeTextModel = String(draft['ai.textModel'] ?? effective['ai.textModel'] ?? '').trim()
  const activeBaseUrl = String(draft['ai.baseUrl'] ?? effective['ai.baseUrl'] ?? '').trim()
  const customReasoningEffort = String(
    draft['calibAdvanced.customReasoningEffort'] ?? effective['calibAdvanced.customReasoningEffort'] ?? ''
  )

  // 当前文本模型切换或 Plan 端点变化后，若旧思考档位不在支持集合里，自动收窄/映射到合法档位。
  useEffect(() => {
    if (!activeTextModel) return
    const current = draft['calib.reasoningEffort']
    const normalized = normalizeEffortForModel(activeTextModel, String(current ?? ''), activeBaseUrl)
    if (normalized && normalized !== current) {
      setDraft((previous) => ({ ...previous, 'calib.reasoningEffort': normalized }))
    }
  }, [activeTextModel, activeBaseUrl, draft, effective])

  const isGroupLocked = (group: SettingsGroup): boolean => {
    const route = routeOfGroup(group)
    const needsPython = route === 'settings' || route === 'mixed'
    const needsConfig = route === 'config' || route === 'mixed'
    if (needsPython && loadState !== 'ready') return true
    // 配置尚未从主进程读回时，草稿仍是默认值；先锁定避免把默认值写回覆盖已保存设置。
    if (needsConfig && !config.ready) return true
    return false
  }

  const {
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
  } = useGroupActions({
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
  })

  const renderGroupCard = (group: SettingsGroup) => {
    const displayGroup = group
    const route = routeOfGroup(displayGroup)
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
        group={displayGroup}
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
        onChipSave={chipSave}
        customBlock={
          group.id === 'ai' ? (
            <ModelServiceCard
              draft={draft}
              snapshot={snapshot}
              disabled={isGroupLocked(group)}
              service={service}
              onFieldChange={changeField}
              onClearSecret={toggleClearSecret}
              onRefresh={() => void reload()}
            />
          ) : undefined
        }
        hiddenKeys={
          group.id === 'ai'
            ? ['ai.baseUrl', 'ai.textModel', 'ai.key', 'ai.contextTokens']
            : group.id === 'calib'
              ? ['calibAdvanced.customReasoningEffort']
              : undefined
        }
        customRows={
          group.id === 'calib'
            ? {
                'calib.reasoningEffort': (
                  <ReasoningEffortRow
                    value={String(draft['calib.reasoningEffort'] ?? 'high')}
                    model={activeTextModel}
                    baseUrl={activeBaseUrl}
                    customValue={customReasoningEffort}
                    disabled={isGroupLocked(group)}
                    onFieldChange={changeField}
                  />
                ),
                'calibAdvanced.maxTokens': (
                  <OutputCapRow
                    draft={draft}
                    snapshot={snapshot}
                    disabled={isGroupLocked(group)}
                    onFieldChange={changeField}
                  />
                )
              }
            : undefined
        }
      />
    )
  }

  const groupOf = (id: string): SettingsGroup | undefined =>
    SETTINGS_GROUPS.find((group) => group.id === id)

  const currentEntry = entry === 'home' ? null : SETTINGS_ENTRIES.find((item) => item.id === entry)

  const serviceStatus = (
    <>
      {config.error ? <div className="field-note">配置读取失败：{config.error}</div> : null}

      {loadState === 'error' && loadError ? (
        <div className="stg-service-error">
          <div className="stg-service-title">设置服务不可用</div>
          <div className="stg-service-message">{loadError.message}</div>
          {loadError.hint ? <div className="field-note">{loadError.hint}</div> : null}
          <div className="hrow">
            <Btn icon="sync" onClick={() => void reload()}>
              重新读取
            </Btn>
          </div>
          <div className="field-note">
            AI / ASR / 目录 / AI 校准四组保持只读；翻译 / 界面等其余分组仍可正常保存。
          </div>
        </div>
      ) : null}
    </>
  )

  return (
    <section className={`page${active ? ' active' : ''}`} id="page-settings" data-feature="settings">
      {entry === 'home' ? (
        <SettingsHome
          status={serviceStatus}
          issues={SETTINGS_SCHEMA_ISSUES}
          onOpen={setEntry}
        />
      ) : (
        <>
          <div className="stg-detail-head">
            <div className="page-title">{currentEntry?.title}</div>
            <div className="page-caption">{currentEntry?.caption}</div>
            <button type="button" className="stg-back" onClick={() => setEntry('home')}>
              ←  返回设置
            </button>
          </div>

          <div className="page-scroll settings-scroll">
            <div className="page-stack">
              {serviceStatus}
              <SchemaIssues issues={SETTINGS_SCHEMA_ISSUES} />

              {entry === 'ai' && groupOf('ai') ? renderGroupCard(groupOf('ai')!) : null}
              {entry === 'ai' ? <DecisionSection service={service} config={config} /> : null}
              {entry === 'asr' && groupOf('asr') ? renderGroupCard(groupOf('asr')!) : null}

              {entry === 'subtitle' ? (
                <>
                  {groupOf('calib') ? renderGroupCard(groupOf('calib')!) : null}
                  {groupOf('hermes') ? renderGroupCard(groupOf('hermes')!) : null}
                  {groupOf('translate') ? renderGroupCard(groupOf('translate')!) : null}
                  <SyncSection config={config} service={service} />
                </>
              ) : null}

              {entry === 'storage' ? (
                <StorageSection service={service} config={config} snapshot={snapshot} />
              ) : null}

              {entry === 'appearance' ? (
                <>
                  {groupOf('appearance') ? renderGroupCard(groupOf('appearance')!) : null}
                  {groupOf('ui') ? renderGroupCard(groupOf('ui')!) : null}
                </>
              ) : null}

              {entry === 'about' ? <AboutSection service={service} api={bridge} /> : null}
            </div>
          </div>
        </>
      )}
    </section>
  )
}

export default SettingsFeaturePage
