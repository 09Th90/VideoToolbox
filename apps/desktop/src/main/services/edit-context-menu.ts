// @version 4.22.5

/**
 * 可编辑区域的右键菜单（全应用统一）。
 *
 * 背景：Electron 渲染层没有默认右键菜单，弹窗里的路径框、声纹库名称框、
 * 设置页字段、对白单元格右键都点不出东西。这里在主进程用原生 role 兜一层，
 * 覆盖「所有可以键盘输入的地方」：input / textarea / contenteditable。
 *
 * 为什么用 role 而不是自己写剪贴板 IPC：
 * - role 直接落到 webContents 的编辑命令，`sandbox: true` 下也不需要额外权限；
 * - role 自带系统快捷键并在菜单右侧显示，菜单项与键盘行为天然一致；
 * - 不新增通道，37 项 p0 门禁与通道契约不受影响。
 *
 * 只读文本、滑块、复选/单选、文件框不弹菜单（params.isEditable 为假直接返回）。
 */
import { Menu } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'

export type EditMenuRole = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll'

/** 右键落点是否可编辑 + 当前可用的编辑命令。 */
export interface EditMenuFlags {
  isEditable: boolean
  canUndo: boolean
  canRedo: boolean
  canCut: boolean
  canCopy: boolean
  canPaste: boolean
  canDelete: boolean
  canSelectAll: boolean
}

export type EditMenuEntry =
  | { type: 'separator' }
  | { type: 'item'; role: EditMenuRole; label: string; enabled: boolean }

/**
 * 纯函数：给定编辑状态，产出菜单结构（null = 不弹菜单）。
 * 不可用项置灰而不隐藏，菜单结构稳定、位置不跳。
 */
export function buildEditMenuTemplate(flags: EditMenuFlags): EditMenuEntry[] | null {
  if (!flags.isEditable) return null
  return [
    { type: 'item', role: 'undo', label: '撤销', enabled: flags.canUndo },
    { type: 'item', role: 'redo', label: '重做', enabled: flags.canRedo },
    { type: 'separator' },
    { type: 'item', role: 'cut', label: '剪切', enabled: flags.canCut },
    { type: 'item', role: 'copy', label: '复制', enabled: flags.canCopy },
    { type: 'item', role: 'paste', label: '粘贴', enabled: flags.canPaste },
    { type: 'item', role: 'delete', label: '删除', enabled: flags.canDelete },
    { type: 'separator' },
    { type: 'item', role: 'selectAll', label: '全选', enabled: flags.canSelectAll }
  ]
}

/** ContextMenuParams 的最小结构（只取用到的字段，测试可直接构造）。 */
export interface ContextMenuLike {
  isEditable?: boolean
  editFlags?: {
    canUndo?: boolean
    canRedo?: boolean
    canCut?: boolean
    canCopy?: boolean
    canPaste?: boolean
    canDelete?: boolean
    canSelectAll?: boolean
  }
}

/** ContextMenuParams → 纯函数入参；缺字段按不可用处理。 */
export function flagsOf(params: ContextMenuLike): EditMenuFlags {
  const edit = params.editFlags
  return {
    isEditable: params.isEditable === true,
    canUndo: edit?.canUndo === true,
    canRedo: edit?.canRedo === true,
    canCut: edit?.canCut === true,
    canCopy: edit?.canCopy === true,
    canPaste: edit?.canPaste === true,
    canDelete: edit?.canDelete === true,
    canSelectAll: edit?.canSelectAll === true
  }
}

function toMenuItem(entry: EditMenuEntry): MenuItemConstructorOptions {
  if (entry.type === 'separator') return { type: 'separator' }
  return { role: entry.role, label: entry.label, enabled: entry.enabled }
}

/**
 * 给窗口挂右键菜单。只挂一次即可（createWindow 每个窗口调一次）。
 * 非可编辑区域不 popup，避免出现空菜单。
 */
export function attachEditContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const template = buildEditMenuTemplate(flagsOf(params))
    if (!template) return
    Menu.buildFromTemplate(template.map(toMenuItem)).popup({ window: win })
  })
}
