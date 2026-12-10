// @version 4.22.5

/**
 * settings schema 的运行时类型。
 *
 * 只描述「一条设置项长什么样」，不包含校验实现，也不依赖 React / Electron。
 * 契约文件是 contracts/settings.schema.json；这里的常量与它一一对应。
 */

export const SETTINGS_TYPES = ['string', 'boolean', 'enum', 'path', 'secret', 'number'] as const
export type SettingsType = (typeof SETTINGS_TYPES)[number]

export const SETTINGS_APPLY_MODES = ['hot', 'restart'] as const
/** hot 保存后即时生效；restart 保存后需重启程序才完全生效。 */
export type SettingsApply = (typeof SETTINGS_APPLY_MODES)[number]

export interface SettingsOption {
  /** 写回配置的真实值（沿用现有字段取值，不改含义）。 */
  value: string
  label: string
}

/** number 字段的预算快捷档：点击直接写入对应数值并保存。 */
export interface SettingsChip {
  label: string
  value: number
}

export interface SettingsVisibleWhen {
  /** 控制字段的 AppConfig 路径。 */
  key: string
  /** 控制字段取到该字符串值时本字段可见。 */
  equals: string
}

export interface SettingsField {
  /** 配置路径，如 ai.key、asr.mode、dirs.download；分区决定写入路由。 */
  key: string
  label: string
  type: SettingsType
  /** 已在 config 为 undefined 时使用的兜底值（来自分片 default）。 */
  defaultValue: SettingsValue
  /** 仅 number 使用：允许的最小值 / 最大值 / 步长。 */
  min?: number
  max?: number
  step?: number
  /** 控件形态：slider = 0–100 滑杆（配合 min/max）；缺省 = 数字步进器。 */
  widget?: 'slider'
  /** path 类型是否显示「清除」按钮（背景图这类可空路径用）。 */
  clearable?: boolean
  /** path 类型浏览目标：dir=选择目录（默认）；image=选择图片文件。 */
  browseKind?: 'dir' | 'image'
  /** enum 必有；其余类型固定为空数组。 */
  options: SettingsOption[]
  apply: SettingsApply
  /** 所属分组 id，必须等于 group.id。 */
  group: string
  placeholder?: string
  note?: string
  /**
   * 行卡片模式下标题下方那行小字（对齐 refs：字幕翻译卡的「选择翻译服务」）。
   * 不写时回落到 note；两者都不写就不显示第二行。
   */
  description?: string
  /** 行卡片左侧图标（Icon.tsx 的键）；不写时按字段类型取默认图标。 */
  icon?: string
  /** path 类型是否显示「浏览…」按钮。 */
  browse: boolean
  visibleWhen?: SettingsVisibleWhen
  /**
   * 可选确认文案：字段出现未保存改动时，必须先勾选这条确认才能保存本组。
   * 典型用法是数据根目录迁移——确认框默认不勾选，不复用任何持久化状态。
   */
  confirm?: string
  /**
   * 可选迁移开关文案：字段有未保存改动时渲染一个独立复选框（默认不勾选）。
   * 目前用于数据根目录：false=只改指针，true=请求 Python 迁移旧数据。
   */
  migrateLabel?: string
  /** 迁移开关旁的说明；不得暗示默认会迁移。 */
  migrateNote?: string
  /** number 字段的快捷预算档，点击直接写入并保存。 */
  chips?: SettingsChip[]
}

export interface SettingsGroupTest {
  label: string
  /** 真实测试目标；只有 ai / asr 两个已迁移分区可测试。 */
  target?: 'ai' | 'asr'
  /** 按钮旁的说明；未声明 target 时作为「该组暂不可测试」的如实提示。不得包含密钥值。 */
  hint?: string
}

export interface SettingsGroupSampleTab {
  id: string
  label: string
  code: string
}

export interface SettingsGroupSample {
  label: string
  tabs: SettingsGroupSampleTab[]
}

export interface SettingsGroup {
  id: string
  title: string
  caption?: string
  order: number
  /**
   * 排版：缺省是「一张卡片里若干紧凑行」；rows 是 refs 的另一种母版——
   * 区块标题直接排在页面上，每条字段各占一张行卡片（图标 + 名称 + 说明 + 右侧控件）。
   */
  layout?: 'rows'
  /** 桌面宽度下的字段排版列数；2 与原版 Agent 校准卡一致。 */
  columns?: 1 | 2
  fields: SettingsField[]
  /** 可选的测试动作，渲染层只负责渲染成按钮。 */
  test?: SettingsGroupTest
  /** 可选的调用示例，渲染层只负责渲染只读弹窗。 */
  sample?: SettingsGroupSample
  /** 声明该分片的积木 id（feature.json 的 id）。 */
  owner: string
  /** 分片来源路径，仅用于校验问题定位。 */
  source: string
}

export interface SettingsFragment {
  feature: string
  groups: SettingsGroup[]
  source: string
}

export interface SettingsIssue {
  /** 出问题的分片 / 清单路径。 */
  source: string
  message: string
}

/**
 * 设置项的值：文本 / 布尔 / 数字三类。
 *
 * number 只用于真正的数值型设置（例如翻译线程数）；工整的单行数字如果语义是
 * 「字符串型配置」（如 calib 的块大小走 Python 字符串契约），仍按 string 处理。
 */
export type SettingsValue = string | boolean | number
