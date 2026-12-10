// @version 4.22.5

/**
 * 设置积木的服务边界（唯一接触 preload 方法 / 通道语义的文件）。
 *
 * 页面只调用本文件导出的函数，不认识 settings:get / settings:patch /
 * settings:test / settings:pickDirectory 这些通道名，也不直接读 preload 全局对象。
 *
 * 路由表在 runtime/routes.ts：
 *   - dirs / ai / asr → settings（Python 唯一真源）；
 *   - 其余未迁分区 → config.save。
 *
 * 本文件不打印任何设置值；密钥只作为补丁入参单向传给 preload。
 */
import type {
  AiDiscoverOptions,
  AiDiscoverResult,
  AppConfig,
  PickDirectoryOptions,
  PickDirectoryResult,
  SettingsActionRequest,
  SettingsActionResult,
  SettingsErrorCode,
  SettingsGetResult,
  SettingsPatch,
  SettingsPatchResult,
  SettingsSnapshot,
  SettingsTarget,
  SettingsTestResult,
  SubtitleApi
} from '../../../../shared/types'
import type { FeatureConfigApi } from '../../app/feature-types'
import type { SettingsGroup, SettingsValue } from './schema/types'
import { buildConfigPatch, buildSettingsPatch, validateConfigFields, validateSettingsFields } from './runtime/config'
import { fieldsOfRoute, routeOfGroup } from './runtime/routes'
import type { SettingsRoute } from './runtime/routes'

export { routeLabel, routeOfGroup, routeOfKey, SETTINGS_PARTITION_ROUTES } from './runtime/routes'
export type { SettingsRoute } from './runtime/routes'

/** 本地错误码：服务桥缺失 / 配置写入失败 / 空补丁 / 字段值非法，与 Python 错误码区分开。 */
export type SettingsFailureCode =
  | SettingsErrorCode
  | 'bridge-missing'
  | 'config-failed'
  | 'empty-patch'
  | 'invalid-value'

export interface SettingsFailure {
  code: SettingsFailureCode
  message: string
  hint?: string
}

export interface GroupSaveResult {
  ok: boolean
  route: SettingsRoute | 'mixed'
  changed: string[]
  snapshot?: SettingsSnapshot
  configValues?: AppConfig
  /** 服务端明确标记需要重启（数据根等 restart 字段）。 */
  restartRequired?: boolean
  /** 设置已保存但回读失败等「成功但不完整」的如实提示。 */
  warning?: string
  error?: string
  code?: SettingsFailureCode
  /** 多路由组里只成功了一部分。 */
  partial?: boolean
}

export interface SettingsApi {
  /** 宿主是否真的提供了 4 个设置方法（旧 preload 没有时为 false）。 */
  readonly available: boolean
  get(): Promise<SettingsGetResult>
  patch(patch: SettingsPatch): Promise<SettingsPatchResult>
  test(target: SettingsTarget, draft?: SettingsPatch): Promise<SettingsTestResult>
  pickDirectory(options?: PickDirectoryOptions): Promise<PickDirectoryResult>
  /** 一次性副作用动作（Cookie 检测/导入/模板、目录选择、数据根应用、检查更新）。 */
  action(request: SettingsActionRequest): Promise<SettingsActionResult>
  /** ZCode 化：模型列表 / 上下文 / 思考档位自动识别（主进程出网）。 */
  discover(options?: AiDiscoverOptions): Promise<AiDiscoverResult>
}

const BRIDGE_MISSING_MESSAGE =
  '当前宿主没有提供设置服务：preload 缺少 settingsGet / settingsPatch / settingsTest / pickDirectory。'

function hasSettingsBridge(bridge: SubtitleApi | undefined): boolean {
  const candidate = bridge as Partial<SubtitleApi> | undefined
  return (
    typeof candidate?.settingsGet === 'function' &&
    typeof candidate.settingsPatch === 'function' &&
    typeof candidate.settingsTest === 'function' &&
    typeof candidate.pickDirectory === 'function'
  )
}

function bridgeFailure(): SettingsFailure {
  return {
    code: 'bridge-missing',
    message: BRIDGE_MISSING_MESSAGE,
    hint: '请确认应用由当前版本的 preload 启动，或在测试中注入带 4 个设置方法的假桥。'
  }
}

/** 把错误码翻译成可操作提示；不改变服务端原文，也不包含任何配置值。 */
export function hintForSettingsError(code: SettingsFailureCode | undefined): string {
  switch (code) {
    case 'python-not-configured':
      return '应用会自动查找仓库内 engine/ 或 resources/python；仍找不到时，把环境变量 VT_PYTHON_ROOT 指向含 src/agent_cli.py 的 Python 工程根，然后重启程序。'
    case 'python-missing-entry':
      return 'Python 工程里找不到 src/agent_cli.py；请检查 VT_PYTHON_ENTRY / VT_PYTHON_ROOT。'
    case 'python-spawn-failed':
      return 'Python 解释器无法启动；请检查 VT_PYTHON_EXE 或 <root>/tools/python/python.exe。'
    case 'python-timeout':
      return 'Python 设置服务超时，保存结果未确认；请检查服务是否卡住后重试。'
    case 'python-exit':
      return 'Python 设置服务退出码非 0；请查看详情里的 stderr 摘要。'
    case 'python-bad-json':
    case 'python-contract':
      return 'Python 返回的 JSON 不符合设置契约；本轮不把这种回包包成成功。'
    case 'python-rejected':
      return 'Python 明确拒绝了本次操作，原因见上方原文。'
    case 'invalid-patch':
    case 'invalid-target':
    case 'empty-patch':
      return '本地校验未通过，未调用 Python；修正输入后重试。'
    case 'invalid-value':
      return '字段值不符合范围或枚举约束，未调用设置服务；修正后再保存。'
    case 'bridge-missing':
      return '宿主未暴露设置服务方法；请用当前 preload 启动应用。'
    case 'config-failed':
      return '本地配置写入失败；该组走 config.save，与 Python 设置服务无关。'
    default:
      return '设置服务返回未知错误；可重试或查看应用日志。'
  }
}

/** 服务端有原文就保留原文；没有才用兜底文案。 */
export function describeSettingsFailure(
  code: SettingsFailureCode | undefined,
  message?: string
): string {
  const text = (message || '').trim()
  if (text) return text
  return hintForSettingsError(code)
}

export function createSettingsApi(bridge: SubtitleApi | undefined): SettingsApi {
  const available = hasSettingsBridge(bridge)

  return {
    available,

    async get(): Promise<SettingsGetResult> {
      if (!available || !bridge) {
        return { ok: false, code: 'unknown', error: bridgeFailure().message }
      }
      try {
        return await bridge.settingsGet()
      } catch (error) {
        return {
          ok: false,
          code: 'unknown',
          error: error instanceof Error ? error.message : String(error)
        }
      }
    },

    async patch(patch: SettingsPatch): Promise<SettingsPatchResult> {
      if (!available || !bridge) {
        return { ok: false, code: 'unknown', error: bridgeFailure().message }
      }
      try {
        return await bridge.settingsPatch(patch)
      } catch (error) {
        return {
          ok: false,
          code: 'unknown',
          error: error instanceof Error ? error.message : String(error)
        }
      }
    },

    async test(target: SettingsTarget, draft?: SettingsPatch): Promise<SettingsTestResult> {
      if (!available || !bridge) {
        return {
          ok: false,
          target,
          message: bridgeFailure().message,
          error: bridgeFailure().message,
          code: 'unknown'
        }
      }
      try {
        return await bridge.settingsTest({ target, draft })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, target, message, error: message, code: 'unknown' }
      }
    },

    async pickDirectory(options?: PickDirectoryOptions): Promise<PickDirectoryResult> {
      if (!available || !bridge) {
        return { ok: false, error: bridgeFailure().message }
      }
      try {
        return await bridge.pickDirectory(options)
      } catch (error) {
        return {
          ok: false,
          error: '目录选择失败：' + (error instanceof Error ? error.message : String(error))
        }
      }
    },

    async discover(options?: AiDiscoverOptions): Promise<AiDiscoverResult> {
      const candidate = bridge as Partial<SubtitleApi> | undefined
      if (!available || !candidate?.aiDiscover) {
        return {
          ok: false,
          source: 'fallback',
          models: [],
          error: '当前宿主未暴露模型发现通道（aiDiscover），请用当前版本 preload 启动。'
        }
      }
      try {
        return await candidate.aiDiscover(options)
      } catch (error) {
        return {
          ok: false,
          source: 'fallback',
          models: [],
          error: '模型发现失败：' + (error instanceof Error ? error.message : String(error))
        }
      }
    },

    async action(request: SettingsActionRequest): Promise<SettingsActionResult> {
      const candidate = bridge as Partial<SubtitleApi> & {
        action?: (req: SettingsActionRequest) => Promise<SettingsActionResult>
      }
      if (!candidate.action) {
        return {
          ok: false,
          op: request.op,
          message: '当前宿主未暴露设置动作通道（action），请用当前版本 preload 启动。'
        }
      }
      try {
        return await candidate.action(request)
      } catch (error) {
        return {
          ok: false,
          op: request.op,
          message: '动作执行失败：' + (error instanceof Error ? error.message : String(error))
        }
      }
    }
  }
}

/**
 * 保存一个声明式分组。
 * - Python 分组：buildSettingsPatch → settings:patch（密钥留空整键省略）；
 * - config 分组：buildConfigPatch → config.save；
 * - 混合分组：按分区分别提交，任一失败都如实返回 partial。
 */
export async function saveSettingsGroup(
  service: SettingsApi,
  config: FeatureConfigApi,
  group: SettingsGroup,
  draft: Record<string, SettingsValue>,
  effective?: Record<string, SettingsValue>,
  migrations?: Record<string, boolean>,
  clears?: Record<string, boolean>
): Promise<GroupSaveResult> {
  const route = routeOfGroup(group)
  const settingsFields = fieldsOfRoute(group.fields, 'settings')
  const configFields = fieldsOfRoute(group.fields, 'config')

  const changed: string[] = []
  let snapshot: SettingsSnapshot | undefined
  let configValues: AppConfig | undefined
  let warning: string | undefined
  let restartRequired: boolean | undefined
  let settingsSaved = false
  let configSaved = false

  if (settingsFields.length > 0) {
    // 先做本地取值范围 / 枚举校验：calib 数字字段不能把 "abc" 或越界值发给服务。
    const valueIssue = validateSettingsFields(settingsFields, draft)
    if (valueIssue) {
      return {
        ok: false,
        route,
        changed,
        code: 'invalid-value',
        error: valueIssue
      }
    }

    const patch = buildSettingsPatch(settingsFields, draft, effective, migrations, clears)
    // 混合分组里可能只有 config 分区有改动：此时不能提前判失败，继续走 config.save。
    if (!patch && configFields.length === 0) {
      return {
        ok: false,
        route,
        changed,
        code: 'empty-patch',
        error: '没有可提交的改动：密钥留空表示保留服务端旧值，其它字段也没有变化。'
      }
    }

    if (patch) {
      const result = await service.patch(patch)
      if (!result.ok) {
        return {
          ok: false,
          route,
          changed,
          snapshot: result.snapshot,
          code: result.code ?? 'unknown',
          error: describeSettingsFailure(result.code, result.error)
        }
      }

      settingsSaved = true
      changed.push(...(result.changed ?? []))
      warning = result.warning
      snapshot = result.snapshot
      restartRequired = result.restartRequired

      if (!snapshot) {
        const read = await service.get()
        if (read.ok && read.snapshot) {
          snapshot = read.snapshot
        } else {
          warning =
            (warning ? warning + '；' : '') +
            '设置已保存，但重新读取失败：' +
            describeSettingsFailure(read.code, read.error)
        }
      }
    }
  }

  if (configFields.length > 0) {
    // 联合类型枚举 / 数字范围在本地收窄：非法值不写进 TS 配置。
    const configIssue = validateConfigFields(configFields, draft)
    if (configIssue) {
      return {
        ok: false,
        route,
        changed,
        snapshot,
        code: 'invalid-value',
        error: configIssue
      }
    }

    const patch = buildConfigPatch(configFields, draft, effective)
    if (patch) {
      try {
        configValues = await config.save(patch)
        configSaved = true
        // changed 只列真正下发的 config 键，避免把未改动字段算成已保存。
        for (const [section, values] of Object.entries(patch)) {
          for (const field of Object.keys((values ?? {}) as Record<string, unknown>)) {
            changed.push(`${section}.${field}`)
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          route,
          changed,
          snapshot,
          configValues,
          partial: settingsSaved,
          code: 'config-failed',
          error:
            (settingsSaved ? 'Python 分区已保存，但未迁分组保存失败：' : '') +
            (message || '未知错误')
        }
      }
    }
  }

  if (!settingsSaved && !configSaved) {
    return {
      ok: false,
      route,
      changed,
      code: 'empty-patch',
      error: '本组没有可提交的字段。'
    }
  }

  return { ok: true, route, changed, snapshot, configValues, warning, restartRequired }
}

/** 供分组测试用：把当前草稿打包成设置测试草稿（密钥留空则不带）。 */
export function buildTestDraft(
  group: SettingsGroup,
  draft: Record<string, SettingsValue>
): SettingsPatch | undefined {
  const fields = fieldsOfRoute(group.fields, 'settings')
  return buildSettingsPatch(fields, draft) ?? undefined
}
