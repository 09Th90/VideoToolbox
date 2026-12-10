// @version 4.22.5

/**
 * test:ui:context-menu —— 可编辑区域右键菜单单测。
 *
 * 只测纯函数（buildEditMenuTemplate / flagsOf），不创建 BrowserWindow：
 * electron 的 Menu 仅在 attachEditContextMenu 里用到，本测试不触发。
 *
 * 运行：node --import tsx --test tools/ui/edit-context-menu.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildEditMenuTemplate,
  flagsOf,
  type EditMenuFlags
} from '../../apps/desktop/src/main/services/edit-context-menu'

const ALL_ON: EditMenuFlags = {
  isEditable: true,
  canUndo: true,
  canRedo: true,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canDelete: true,
  canSelectAll: true
}

test('1. 非可编辑区域不弹菜单', () => {
  assert.equal(buildEditMenuTemplate({ ...ALL_ON, isEditable: false }), null)
})

test('2. 可编辑区域：菜单顺序与分组固定', () => {
  const template = buildEditMenuTemplate(ALL_ON)
  assert.ok(template)
  assert.deepEqual(
    template.map((entry) => (entry.type === 'separator' ? '---' : entry.role)),
    ['undo', 'redo', '---', 'cut', 'copy', 'paste', 'delete', '---', 'selectAll']
  )
  assert.deepEqual(
    template.flatMap((entry) => (entry.type === 'item' ? [entry.label] : [])),
    ['撤销', '重做', '剪切', '复制', '粘贴', '删除', '全选']
  )
})

test('3. 全量可用时所有项 enabled', () => {
  const template = buildEditMenuTemplate(ALL_ON)
  assert.ok(template)
  for (const entry of template) {
    if (entry.type === 'item') assert.equal(entry.enabled, true, entry.role)
  }
})

test('4. 逐项禁用：不可用项置灰但不隐藏', () => {
  const template = buildEditMenuTemplate({
    ...ALL_ON,
    canUndo: false,
    canCut: false,
    canPaste: false,
    canSelectAll: false
  })
  assert.ok(template)
  const items = template.flatMap((entry) => (entry.type === 'item' ? [entry] : []))
  assert.equal(items.length, 7)
  const enabledOf = (role: string): boolean | undefined =>
    items.find((item) => item.role === role)?.enabled
  assert.equal(enabledOf('undo'), false)
  assert.equal(enabledOf('cut'), false)
  assert.equal(enabledOf('paste'), false)
  assert.equal(enabledOf('selectAll'), false)
  assert.equal(enabledOf('redo'), true)
  assert.equal(enabledOf('copy'), true)
  assert.equal(enabledOf('delete'), true)
})

test('5. flagsOf：非 true 一律按不可用收口', () => {
  const flags = flagsOf({
    isEditable: true,
    editFlags: {
      canUndo: true,
      canRedo: false,
      canCut: true,
      canCopy: true,
      canPaste: false,
      canDelete: true,
      canSelectAll: true
    }
  } as const)
  assert.deepEqual(flags, {
    isEditable: true,
    canUndo: true,
    canRedo: false,
    canCut: true,
    canCopy: true,
    canPaste: false,
    canDelete: true,
    canSelectAll: true
  })
})

test('6. flagsOf：缺 editFlags 时全部不可用、不崩', () => {
  const flags = flagsOf({ isEditable: false })
  assert.equal(flags.isEditable, false)
  assert.equal(flags.canUndo, false)
  assert.equal(flags.canSelectAll, false)
  assert.equal(buildEditMenuTemplate(flags), null)
})
