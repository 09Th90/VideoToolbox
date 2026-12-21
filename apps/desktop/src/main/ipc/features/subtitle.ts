
/**
 * 功能：字幕文件与媒体文件 IO（subtitle:* 的 5 个通道）。
 * 覆盖任务创建（选视频 / 拖拽探针）与翻译 / 校准 / 导出（选 SRT、保存、写盘）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { parseCues, serializeCues } from '../../services/srt'
import {
  saveFileName,
  saveFormatFilter,
  serializeSubtitle,
  toPlatformEol
} from '../../../shared/subtitle-export'
import { TRANSLATE_INPUT_EXTS } from '../../../shared/subtitle-formats'
import type {
  CueDto,
  FileMeta
} from '../../../shared/contracts/subtitle'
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
          { name: '字幕文件', extensions: [...TRANSLATE_INPUT_EXTS] },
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
    const directPath = String(options.path || '').trim()
    const render = (): string =>
      options.format
        ? serializeSubtitle(options.cues || [], { format, layout: options.layout })
        : serializeCues(options.cues || [], { mode: options.mode || 'translated' })

    // 有 cues 就一定直写，绝不弹系统保存框：
    // Windows 保存框遇到长名字/连续点会报「指定路径不存在」（用户实测两次），
    // 而直写同一路径完全正常。目标优先级：显式 path → 源目录 + 清洗名 → 文档目录。
    if (options.cues) {
      const sourceDir = options.sourcePath ? path.dirname(String(options.sourcePath).trim()) : ''
      const fallbackDir =
        sourceDir && fs.existsSync(sourceDir)
          ? sourceDir
          : options.sourcePath
            ? ''
            : app.getPath('documents')
      const targetPath = directPath || (fallbackDir ? path.join(fallbackDir, saveFileName(format, options.suggestedName)) : '')
      if (!targetPath) {
        // 源目录不存在且没给显式路径：退到系统对话框（目录部分仍用源目录，让用户自己确认）。
        const result = await showSave({
          title: options.title || '保存字幕',
          defaultPath: sourceDir && fs.existsSync(sourceDir) ? sourceDir : undefined,
          filters: [saveFormatFilter(format)]
        })
        if (result.canceled || !result.filePath) return { ok: true, canceled: true }
        try {
          fs.writeFileSync(result.filePath, toPlatformEol(render()), 'utf8')
          return { ok: true, path: result.filePath }
        } catch (error) {
          return { ok: false, error: '保存字幕文件失败: ' + (error as Error).message }
        }
      }
      try {
        const dir = path.dirname(targetPath)
        fs.mkdirSync(dir, { recursive: true })
        const ext = path.extname(targetPath)
        const stem = path.basename(targetPath, ext)
        let target = targetPath
        for (let index = 2; fs.existsSync(target) && index < 1000; index += 1) {
          target = path.join(dir, `${stem} (${index})${ext}`)
        }
        fs.writeFileSync(target, toPlatformEol(render()), 'utf8')
        return { ok: true, path: target }
      } catch (error) {
        return { ok: false, error: '保存字幕文件失败: ' + (error as Error).message }
      }
    }

    // 无 cues（如「选择校准输出位置」）：只给目录，不预填文件名，
    // 避免 Windows 把文件名里的特殊字符解析成路径而报「指定路径不存在」。
    const defaultDir = options.sourcePath ? path.dirname(String(options.sourcePath).trim()) : ''
    const result = await showSave({
      title: options.title || '保存字幕',
      defaultPath: defaultDir && fs.existsSync(defaultDir) ? defaultDir : undefined,
      filters: [saveFormatFilter(format)]
    })
    if (result.canceled || !result.filePath) return { ok: true, canceled: true }
    // 走到这里说明没有 cues（只选输出位置），不写内容。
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
