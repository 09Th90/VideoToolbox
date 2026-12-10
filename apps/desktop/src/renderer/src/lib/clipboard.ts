// @version 4.22.5

/**
 * 渲染层剪贴板共享助手（download / merge / split 等积木共用）。
 *
 * 放在 lib/ 共享层：各积木不必把剪贴板助手放进自己的 api.ts，
 * 也不会出现跨积木 import（门禁第 14 条）。
 */

/** 读剪贴板文本；权限或宿主不支持时返回空串（调用方降级提示）。 */
export async function readClipboardText(): Promise<string> {
  try {
    const text = await navigator.clipboard.readText()
    return (text || '').trim()
  } catch {
    return ''
  }
}

/** 写剪贴板文本；失败时抛错，由调用方降级（toast / 日志）。 */
export async function writeClipboardText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}
