// @version 4.22.5

/**
 * 下载并发热更新总线（无副作用，供 config:set 与 download 功能解耦）。
 *
 * config:set 写 `downloads.maxConcurrent` 后只需要把新值推给已装配的队列；
 * 但 config IPC 模块不能直接 import download 功能——download 装配时读 config
 * 计算初始并发，顶层 import 会让 config 服务在测试/启动早期缓存错误路径。
 * 因此用这个只存回调的小模块做桥：
 *   download 功能启动时 register；
 *   config:set 随时 apply（队列尚未装配时安全 no-op）。
 */
type DownloadConcurrencyApplier = (value: number) => void

let applier: DownloadConcurrencyApplier | null = null

/** download 功能装配队列后注册；重复注册覆盖旧回调（热重载/测试）。 */
export function registerDownloadConcurrencyApplier(next: DownloadConcurrencyApplier): void {
  applier = next
}

/** 把 config 中的并发上限同步到运行中的队列；未装配时忽略。 */
export function applyDownloadConcurrency(value: number): void {
  applier?.(value)
}
