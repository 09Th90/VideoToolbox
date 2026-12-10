// @version 4.22.5

/**
 * 流水线积木的公共入口。
 * 自动发现由 app/feature-registry.ts 扫描 feature.json + page.tsx 完成；
 * 旧 mock 流水线页与 legacy 登记已在本轮退役，本目录是唯一入口。
 */
export { PipelineFeaturePage } from './page'
export { createPipelineApi } from './api'
export type { PipelineApiBoundary } from './api'
export type { PipelineConnStatus, PipelineLogLine, PipelineNotice, PipelineNoticeKind } from './types'
