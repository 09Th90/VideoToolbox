/**
 * 编辑页原生另存为（dialog:pickSaveFile）与导出模态纯函数测试。
 *
 * 覆盖：
 * 1. dialog 服务：取消 / 选中 / 非法 filters 与相对默认路径 / 异常 / 不写盘；
 * 2. IPC 处理器绑定 dialog:pickSaveFile 并原样透传；
 * 3. 导出建议文件名、格式切换重置已选路径；
 * 4. 取消另存为不触发 editSave，已选路径直接提交不再弹窗；
 * 5. renderer pickSavePath 包装（取消 / 失败 / 宿主未接）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { pickSaveFile } from '../../apps/desktop/src/main/services/dialog'
import { createDialogHandlers } from '../../apps/desktop/src/main/ipc/features/dialog'
import { IPC_CHANNELS, PRELOAD_INVOKE_CHANNELS } from '../../apps/desktop/src/shared/ipc-contract'
import type { PickSaveFileOptions, SubtitleApi } from '../../apps/desktop/src/shared/types'
import {
  exportDialogTitle,
  exportDraftKey,
  exportSaveFilters,
  resolveChosenPath,
  resolveExportSubmission,
  shouldCloseExportAfterSave,
  suggestExportPath,
  validateExportTargetPath
} from '../../apps/desktop/src/renderer/src/features/edit/export-model'
import { pickSavePath } from '../../apps/desktop/src/renderer/src/features/edit/api'

test('dialog:pickSaveFile 取消只返回 canceled，不携带路径', async () => {
  let seen: Electron.SaveDialogOptions | undefined
  const result = await pickSaveFile(
    {
      title: '导出 SRT 字幕',
      defaultPath: path.join(os.tmpdir(), 'ep01.srt'),
      filters: [{ name: 'SRT 字幕（.srt）', extensions: ['.SRT'] }]
    },
    {
      showSave: async (options) => {
        seen = options
        return { canceled: true, filePath: '' }
      }
    }
  )
  assert.deepEqual(result, { ok: true, canceled: true })
  assert.equal('path' in result, false)
  assert.equal(seen?.title, '导出 SRT 字幕')
  assert.deepEqual(seen?.filters, [{ name: 'SRT 字幕（.srt）', extensions: ['srt'] }])
  assert.equal(seen?.defaultPath, path.join(os.tmpdir(), 'ep01.srt'))
})

test('dialog:pickSaveFile 选中返回绝对路径且不创建/写入文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-save-dialog-'))
  const target = path.join(dir, 'nested', 'ep01.srt')
  try {
    const result = await pickSaveFile(
      { defaultPath: path.join(dir, 'suggested.srt') },
      { showSave: async () => ({ canceled: false, filePath: target }) }
    )
    assert.deepEqual(result, { ok: true, canceled: false, path: target })
    assert.equal(fs.existsSync(target), false, '对话框服务不得写文件')
    assert.equal(fs.existsSync(path.dirname(target)), false, '对话框服务不得创建目录')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('dialog:pickSaveFile 非法 filters / 相对默认路径在弹窗前拒绝', async () => {
  let called = 0
  const showSave = async (): Promise<Electron.SaveDialogReturnValue> => {
    called += 1
    return { canceled: false, filePath: path.join(os.tmpdir(), 'x.srt') }
  }
  const bad: Array<{ options?: PickSaveFileOptions; pattern: RegExp }> = [
    { options: { defaultPath: 'relative/ep01.srt' }, pattern: /绝对路径/ },
    { options: { filters: [{ name: 'SRT', extensions: [] }] }, pattern: /extensions/ },
    { options: { filters: [{ name: ' ', extensions: ['srt'] }] }, pattern: /filters\.name/ },
    { options: { filters: [{ name: 'SRT', extensions: ['../srt'] }] }, pattern: /非法扩展名/ },
    {
      options: { filters: [{ name: 'SRT', extensions: 'srt' as unknown as string[] }] },
      pattern: /extensions/
    }
  ]
  for (const item of bad) {
    const result = await pickSaveFile(item.options, { showSave })
    assert.equal(result.ok, false)
    assert.equal(result.canceled, false)
    assert.equal(result.path, undefined)
    assert.match(result.error || '', item.pattern)
  }
  assert.equal(called, 0, '非法入参不得弹窗')
})

test('dialog:pickSaveFile 对话框异常 / 非绝对返回路径 → 明确失败', async () => {
  const failed = await pickSaveFile(
    {},
    {
      showSave: async () => {
        throw new Error('dialog crashed')
      }
    }
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.canceled, false)
  assert.match(failed.error || '', /dialog crashed/)
  assert.equal(failed.path, undefined)

  const relative = await pickSaveFile(
    {},
    { showSave: async () => ({ canceled: false, filePath: 'relative.srt' }) }
  )
  assert.equal(relative.ok, false)
  assert.match(relative.error || '', /非绝对路径/)
})

test('dialog:pickSaveFile 处理器绑定契约通道并原样透传选项', async () => {
  assert.equal(PRELOAD_INVOKE_CHANNELS.pickSaveFile, 'dialog:pickSaveFile')
  const seen: PickSaveFileOptions[] = []
  const handlers = createDialogHandlers({
    pickSaveFile: async (options) => {
      seen.push(options)
      return { ok: true, canceled: false, path: 'D:/out/ep01.ass' }
    }
  })
  const handler = handlers[IPC_CHANNELS.pickSaveFile]
  assert.equal(typeof handler, 'function')
  const options: PickSaveFileOptions = {
    title: exportDialogTitle('export-ass'),
    defaultPath: 'D:/out/ep01.ass',
    filters: exportSaveFilters('export-ass')
  }
  const result = await handler({}, options)
  assert.deepEqual(result, { ok: true, canceled: false, path: 'D:/out/ep01.ass' })
  assert.deepEqual(seen, [options])
})

test('suggestExportPath：默认文件名随格式切换，弹幕后缀回退', () => {
  const source = 'D:\\media\\ep01.mp4'
  assert.equal(suggestExportPath(source, 'save'), 'D:\\media\\ep01.srt')
  assert.equal(suggestExportPath(source, 'export-srt'), 'D:\\media\\ep01.export.srt')
  assert.equal(suggestExportPath(source, 'export-ass'), 'D:\\media\\ep01.ass')
  assert.equal(suggestExportPath('/home/u/ep02.mkv', 'export-ass'), '/home/u/ep02.ass')
  assert.equal(
    suggestExportPath('D:\\media\\ep01_弹幕.live_chat.json', 'save'),
    'D:\\media\\ep01_弹幕.srt'
  )
  assert.equal(suggestExportPath(null, 'save'), '')
  assert.deepEqual(exportSaveFilters('export-srt'), [{ name: 'SRT 字幕（.srt）', extensions: ['srt'] }])
  assert.deepEqual(exportSaveFilters('export-ass'), [{ name: 'ASS 字幕（.ass）', extensions: ['ass'] }])
})

test('格式切换使已选路径失效并回到建议路径', () => {
  const keySrt = exportDraftKey('choice', 'subtitle', 'srt')
  const keyAss = exportDraftKey('choice', 'subtitle', 'ass')
  const draft = { key: keySrt, path: 'D:\\out\\custom.srt' }
  assert.equal(resolveChosenPath(draft, keySrt), 'D:\\out\\custom.srt')
  assert.notEqual(keySrt, keyAss)
  assert.equal(resolveChosenPath(draft, keyAss), null, '格式切换后不得沿用旧扩展名路径')
  assert.equal(resolveChosenPath(draft, exportDraftKey(false, 'subtitle', 'srt')), null)
})

test('取消另存为不触发 editSave；已选路径直接提交；错误给出可读失败', async () => {
  let saveCalls = 0
  const cancel = await resolveExportSubmission({
    chosenPath: null,
    suggestedPath: 'D:\\out\\ep01.srt',
    mode: 'export-srt',
    pick: async (options) => {
      assert.equal(options?.defaultPath, 'D:\\out\\ep01.srt')
      assert.deepEqual(options?.filters, exportSaveFilters('export-srt'))
      return { ok: true, canceled: true }
    }
  })
  assert.deepEqual(cancel, { action: 'cancel' })
  assert.equal(saveCalls, 0, '取消不得触发 editSave')

  let pickCalls = 0
  const chosen = await resolveExportSubmission({
    chosenPath: 'D:\\out\\picked.ass',
    suggestedPath: 'D:\\out\\ep01.ass',
    mode: 'export-ass',
    pick: async () => {
      pickCalls += 1
      return { ok: true, canceled: true }
    }
  })
  assert.deepEqual(chosen, { action: 'submit', path: 'D:\\out\\picked.ass' })
  assert.equal(pickCalls, 0, '已选路径不应再次弹窗')

  const failed = await resolveExportSubmission({
    chosenPath: null,
    suggestedPath: '',
    mode: 'save',
    pick: async () => ({ ok: false, canceled: false, error: '宿主未接对话框' })
  })
  assert.deepEqual(failed, { action: 'error', message: '宿主未接对话框' })
  assert.equal(saveCalls, 0)
})

test('pickSavePath 包装：透传取消 / 失败 / 宿主缺失', async () => {
  const fakeApi = {
    pickSaveFile: async (options?: PickSaveFileOptions) => {
      if (options?.title === 'fail') return { ok: false, canceled: false, error: '坏掉了' }
      if (options?.title === 'pick') return { ok: true, canceled: false, path: 'D:/out/a.srt' }
      return { ok: true, canceled: true }
    }
  } as unknown as SubtitleApi
  assert.deepEqual(await pickSavePath(fakeApi, { title: 'cancel' }), { ok: true, canceled: true })
  assert.deepEqual(await pickSavePath(fakeApi, { title: 'fail' }), {
    ok: false,
    canceled: false,
    error: '坏掉了'
  })
  assert.deepEqual(await pickSavePath(fakeApi, { title: 'pick' }), {
    ok: true,
    canceled: false,
    path: 'D:/out/a.srt'
  })
  const missing = await pickSavePath({} as SubtitleApi, {})
  assert.equal(missing.ok, false)
  assert.match(missing.error || '', /dialog:pickSaveFile/)
})
test('exportDraftKey：save 与 export-srt 不串键；scopeKey 区分不同文档', () => {
  assert.notEqual(exportDraftKey('save', 'subtitle', 'srt'), exportDraftKey('export-srt', 'subtitle', 'srt'))
  const keyA = exportDraftKey('save', 'subtitle', 'srt', 'track-a')
  const keyB = exportDraftKey('save', 'subtitle', 'srt', 'track-b')
  assert.notEqual(keyA, keyB)
  const draft = { key: keyA, path: 'D:\\out\\a.srt' }
  assert.equal(resolveChosenPath(draft, keyA), 'D:\\out\\a.srt')
  assert.equal(resolveChosenPath(draft, keyB), null, '切换文档不得沿用上一文档的已选路径')
  assert.equal(exportDraftKey(false, 'subtitle', 'srt', 'track-a'), 'closed')
})

test('validateExportTargetPath：空路径 / 相对路径 / 扩展名不符均拒绝', () => {
  assert.deepEqual(validateExportTargetPath('D:\\out\\ep01.srt', 'srt'), { ok: true })
  assert.deepEqual(validateExportTargetPath('/home/u/ep01.ass', 'ass'), { ok: true })
  assert.deepEqual(validateExportTargetPath('\\\\srv\\share\\ep01.srt', 'srt'), { ok: true })
  const empty = validateExportTargetPath('   ', 'srt')
  assert.equal(empty.ok, false)
  const relative = validateExportTargetPath('out/ep01.srt', 'srt')
  assert.equal(relative.ok, false)
  const mismatch = validateExportTargetPath('D:\\out\\ep01.mp4', 'srt')
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.ok ? '' : mismatch.message, /\.srt/)
})

test('shouldCloseExportAfterSave：仅成功关闭模态，失败留在模态内', () => {
  assert.equal(shouldCloseExportAfterSave({ ok: true }), true)
  assert.equal(shouldCloseExportAfterSave({ ok: false }), false)
})
