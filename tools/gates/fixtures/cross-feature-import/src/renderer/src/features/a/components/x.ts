// @version 4.22.5

// 跨积木相对 import 的负向样例：本文件位于 features/a/，却相对引用 features/b/ 的源码。
// 门禁第 14 条（cross-feature-import）应命中这一条；共享代码应上移 app/ ui/ lib/，
// 宿主页装配兄弟积木应走 shell.listPanels / shell.mountPanel，而不是直接 import。
import { bGreeting } from '../../b/lib'

export const sectionLabel = `${bGreeting}（来自积木乙）`
