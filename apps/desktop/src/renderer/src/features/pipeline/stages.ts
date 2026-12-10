// @version 4.22.5

/**
 * 阶段 → 目标页映射（对齐 Python STAGE_JUMP 语义，inventory §3）。
 *
 * 跳转只经壳层 shell.navigate(注册表 id)，不 import 兄弟页面；
 * 目标页不在注册表时 navigate 返回 false，由页面提示，不抛错。
 */
import type { PipelineJobKind, PipelineStageKey, PipelineStageState } from '../../../../shared/types'

export const STAGE_JUMP: Record<PipelineStageKey, string> = {
  download: 'download',
  merge: 'download',
  transcribe: 'subtitle',
  translate: 'subtitle',
  calib1: 'subtitle',
  calib2: 'subtitle',
  publish: 'library',
  package: 'library'
}

/** 七态视觉文案（WAITING / READY / RUNNING / DONE / FAILED / SKIPPED / CANCELLED）。 */
export const STAGE_STATE_LABEL: Record<PipelineStageState, string> = {
  waiting: '等待',
  ready: '就绪',
  running: '执行中',
  done: '已完成',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已取消'
}

/** 任务大类文案。 */
export const KIND_LABEL: Record<PipelineJobKind, string> = {
  link: '链接',
  watch: '目录接管',
  video: '视频文件',
  audio: '音频文件',
  subtitle: '字幕文件'
}
