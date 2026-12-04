/**
 * 功能：字幕文件与媒体文件 IO（subtitle:* 的 5 个通道）。
 * 覆盖任务创建（选视频 / 拖拽探针）与翻译 / 校准 / 导出（选 SRT、保存、写盘）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { parseCues, serializeCues } from '../../services/srt'
import {
  saveFormatFilter,
  serializeSubtitle,
  toPlatformEol
} from '../../../shared/subtitle-export'
import type { CueDto, FileMeta } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { fileMeta, showOpen, showSave, toDto, VIDEO_EXTS } from '../runtime'

export const subtitleHandlers = {
  [IPC_CHANNELS.pickVideos]: async () => {
    const result = await showOpen({
      title: '选择视频 / 音频文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '音视频文件', extensions: VIDEO_EXTS },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled) return { ok: true, files: [] }
    const files: FileMeta[] = []
    for (const file of result.filePaths) {
      try {
        files.push(await fileMeta(file))
      } catch {
        /* 忽略取不到元数据的文件 */
      }
    }
    return { ok: true, files }
  },

  [IPC_CHANNELS.probe]: async (_event, paths) => {
    const files: FileMeta[] = []
    for (const file of paths || []) {
      try {
        files.push(await fileMeta(file))
      } catch {
        /* 忽略取不到元数据的文件 */
      }
    }
    return { ok: true, files }
  },

  [IPC_CHANNELS.pickSrt]: async (_event, options = {}) => {
    // 已知路径（拖拽 / 首页带入）直接读，不弹框；只有没给路径时才走系统对话框。
    const known = (options.path || '').trim()
    let file = ''
    if (known) {
      if (!fs.existsSync(known)) {
        return { ok: false, canceled: false, error: '文件不存在：' + known }
      }
      file = known
    } else {
      const result = await showOpen({
        title: options.title || '选择字幕文件',
        defaultPath: options.defaultPath || undefined,
        properties: ['openFile'],
        filters: [
          { name: '字幕文件', extensions: ['srt'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      })
      if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true }
      file = result.filePaths[0]
    }
    let cues: CueDto[] | undefined
    if (options.withCues) {
      try {
        cues = parseCues(file).map(toDto)
      } catch (error) {
        return { ok: false, error: '字幕解析失败：' + (error as Error).message }
      }
    }
    return { ok: true, path: file, name: path.basename(file), cues }
  },

  [IPC_CHANNELS.saveSrt]: async (_event, options = {}) => {
    const format = options.format || 'srt'
    const defaultName =
      options.suggestedName && !options.format
        ? options.suggestedName
        : `${(options.suggestedName || 'subtitle').replace(/\.[^.]+$/, '')}.${format}`
    const result = await showSave({
      title: options.title || '保存字幕',
      defaultPath: defaultName,
      filters: [saveFormatFilter(format)]
    })
    if (result.canceled || !result.filePath) return { ok: true, canceled: true }
    if (options.cues) {
      try {
        const text = options.format
          ? serializeSubtitle(options.cues, { format, layout: options.layout })
          : serializeCues(options.cues, { mode: options.mode || 'translated' })
        fs.writeFileSync(result.filePath, toPlatformEol(text), 'utf8')
      } catch (error) {
        // 与 Python on_save_format_clicked 的 InfoBar 文案同形：保存字幕文件失败: <原因>
        return { ok: false, error: '保存字幕文件失败: ' + (error as Error).message }
      }
    }
    return { ok: true, path: result.filePath }
  },

  [IPC_CHANNELS.writeSrt]: (_event, options) => {
    try {
      fs.writeFileSync(options.path, serializeCues(options.cues, { mode: options.mode || 'translated' }), 'utf8')
      return { ok: true, path: options.path }
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
  }
} satisfies FeatureIpcHandlers
