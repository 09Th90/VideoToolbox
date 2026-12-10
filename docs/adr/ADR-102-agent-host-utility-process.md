<!-- @version 4.22.5 -->

# ADR-102：Agent Host 跑在 `utilityProcess`，不跑在 Electron Main

- 状态：Accepted（P0 已验证）
- 日期：2026-12-01
- 关联：D2、P0-T7、P0-T10

## 背景

v1 把较重的任务调度、Python 子进程管理、文件扫描放在 Main。Main 一旦阻塞或崩溃，窗口、托盘、IPC 全部受影响；同时 Main 持有全部权限，难以对 Agent 能力做最小化收敛。

## 决策

Agent Host 作为独立包 `apps/agent-host`，由 Main 通过 `utilityProcess.fork()` 启动，使用 Electron 内置 Node。Main 只负责：

1. 生命周期（start / health / shutdown / crash 重启）；
2. 创建 `MessageChannelMain` 并把 port 交给 Host；
3. 把 Renderer 的 RPC 请求转发到 Host，不解析业务语义。

Renderer 保持 `contextIsolation: true`、`nodeIntegration: false`，只能通过 preload 暴露的白名单 API 访问。

## 实现要点

- Host 启动后先发 `{ type: 'host.ready' }`，再接收 `{ type: 'init', ports: [port] }` 完成端口接管；未收到 init 时退化为 `process.parentPort` 直连（便于单测）。
- Host 侧 `src/transport/electron-parent-port.ts` 同时兼容 Electron `parentPort` 的 `{ data, ports }` 事件形态与 Node `MessagePort` 直接值形态。
- Host 崩溃由 Main 监听 `exit` 事件，按指数退避重启，并把 `host.restarted` 事件广播给 UI。

## 证据

- `tools/spike/p0/electron-host-spike.cjs`：Host 在 utilityProcess 内启动，transport 自报 `MessageChannelMain`，1 MB 载荷往返成功。
- `test:smoke` 走真实 Electron 主进程 + preload + renderer 全链路。

## 后果

- 正面：Host 崩溃不拖垮 UI；Host 可用 `--max-old-space-size` 单独限制内存；权限边界清晰。
- 负面：多一次进程间序列化；调试需要同时看 Main 与 Host 两份日志（已统一带 `host.` 前缀）。
- 约束：Host 不得直接 `import('electron')` 之外依赖 Main 状态；所有能力通过 RPC 暴露。
