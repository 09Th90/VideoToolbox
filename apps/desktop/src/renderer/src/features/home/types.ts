// @version 4.22.5

/**
 * 首页积木的本地类型。
 *
 * 只描述积木内部的数据形状；页面签名仍使用 app/feature-types 的 FeaturePageProps，
 * 不复制壳层类型，也不引用兄弟页面。
 */
import type { MediaFileKind, MediaInfo } from '../../../../shared/types'

/** 服务端口键：与 feature.json 的三个对象声明一一对应。 */
export type HomeServiceKey = 'status' | 'info' | 'dialog'

export type HomeServiceState = 'ready' | 'unavailable'

/** feature.json 声明的服务端口 → preload 白名单方法（唯一传输）。 */
export interface HomeServiceRoute {
  key: HomeServiceKey
  /** 服务 id（对象声明里的 id）。 */
  id: string
  /** 真实通道名。 */
  channel: string
  purpose: string
  /** preload 方法名；页面不直接使用，仅由 api.ts 调用。 */
  method: string
}

/** 服务路由表的运行时可用性快照。 */
export interface HomeServiceAvailability {
  key: HomeServiceKey
  id: string
  channel: string
  state: HomeServiceState
  /** 可用时为方法 / 通道说明；unavailable 时为缺失原因。 */
  transport: string
  reason?: string
}

export type HomeCheckState = 'ok' | 'failed' | 'unavailable'

/** 状态探针里的一条检查结果。 */
export interface HomeStatusCheck {
  id: string
  label: string
  state: HomeCheckState
  detail: string
}

export type HomeStatusLevel = 'ok' | 'partial' | 'failed' | 'unavailable'

/** Python 功能模块探针汇总（find_spec，只查模块在位）。 */
export interface HomeStatusFeatures {
  total: number
  available: number
  probe: string
  error?: string
}

/** `status.get` 的归一结果；正常 / 部分 / 失败 / 未接线都走同一形状。 */
export interface HomeStatusReport {
  level: HomeStatusLevel
  /** 实际传输：status:get。 */
  transport: string
  summary: string
  checks: HomeStatusCheck[]
  version?: string
  features?: HomeStatusFeatures
  fetchedAt: string
}

/** pickMedia 返回的单文件选择结果（尚未 probe）。 */
export interface HomePickedFile {
  path: string
  name: string
  kind?: MediaFileKind
}

export type HomePickResult =
  | { state: 'picked'; file: HomePickedFile; transport: string }
  | { state: 'canceled'; reason: string; transport: string }
  | { state: 'failed'; reason: string; transport: string }
  | { state: 'unavailable'; reason: string; transport: string }

export type HomeProbeResult =
  | { state: 'ok'; info: MediaInfo; transport: string }
  | { state: 'empty'; reason: string; transport: string }
  | { state: 'failed'; reason: string; transport: string }
  | { state: 'unavailable'; reason: string; transport: string }

/** 页面唯一的数据 / 能力入口。实现见 api.ts。 */
export interface HomeApi {
  routes: readonly HomeServiceRoute[]
  availability(): HomeServiceAvailability[]
  status(): Promise<HomeStatusReport>
  pickMedia(): Promise<HomePickResult>
  probe(path: string): Promise<HomeProbeResult>
}
