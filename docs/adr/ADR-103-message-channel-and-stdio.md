<!-- @version 4.22.5 -->

# ADR-103：Electron 内用 `MessageChannelMain`，CI 用 stdio adapter

- 状态：Accepted（P0 已验证）
- 日期：2026-12-01
- 关联：D3、P0-T8、P0-T10

## 背景

如果 Host 只用 stdio 与 Main 通信，桌面端会多一层文本编解码与行缓冲；如果只用 MessagePort，CI/脚本又无法在无 Electron 环境下跑同一套 Host。两种场景需要同一份业务代码、不同的传输实现。

## 决策

在 `packages/shared` 固化协议 `AGENT_PROTOCOL_VERSION = 1`，消息类型为 `RpcRequest | RpcResponse | RpcEvent`。传输层抽象为 `HostTransport` 接口：

- 桌面端：`MessageChannelMain` + `utilityProcess`，二进制/结构化克隆直传，无 TCP 端口、无鉴权面；
- CI / headless：NDJSON over stdio，stdout 只允许协议帧，日志一律写 stderr；
- 单测：内存 transport。

Host 启动时按 `VT_HOST_TRANSPORT=stdio` 或是否存在 `process.parentPort` 选择实现，业务 handler 不感知传输。

## 协议约束

- 请求必须带唯一 `id`；响应必须回填同一 `id`。
- 错误统一 `{ code, message }`，`code` 取自 `invalid_request | method_not_found | invalid_params | internal | cancelled | shutting_down`。
- 事件单向 `RpcEvent`，不得复用请求 `id` 空间。
- 每调用独立 `AbortController`；`host.shutdown` 触发 `abortAll()` 后关闭 transport。

## 证据

- `tools/spike/p0/electron-host-spike.cjs`：`transport=MessageChannelMain`，echo 1,398,104 bytes 往返一致。
- `tools/spike/p0/stdio-probe.mjs`：headless 下同一 Host `node 24.22.3`，echo 字节数一致，MCP 探针 144 ms。
- 两条路径共用 `packages/shared/src/rpc.ts` 守卫与 `apps/agent-host/src/rpc/dispatcher.ts`。

## 后果

- 正面：UI 路径低延迟；CI 无需 Electron 即可测 Host；协议契约可用类型与单测锁定。
- 负面：需要维护两个 transport 适配器；stdio 模式必须严格分离 stdout/stderr。
- 风险：`MessagePort` 的结构化克隆不支持函数/DOM 对象，协议负载必须保持纯数据。
