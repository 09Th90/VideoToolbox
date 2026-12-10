<!-- @version 4.22.5 -->

# ADR-106：一个校准 run 一个 Python MCP 进程

- 状态：Accepted（P0 已用最小 MCP 骨架验证）
- 日期：2026-12-01
- 关联：P0-T7、P0-T10

## 背景

Python 领域引擎（`视频工具箱/src/agent_cli.py`）承载术语表、模式规则、SRT 解析与合并校验。Host 若复用单个长驻 Python 进程，多个 run 会共享全局状态（模式、术语缓存、临时文件），一个 run 的崩溃会污染其他 run；若每次工具调用都起进程，启动开销又不可接受。

## 决策

**一个校准 run 一个 Python MCP 进程**，stdio + NDJSON JSON-RPC 2.0：

- Host 在 run 开始时 `spawn` Python（默认 `py -3.12`，可配置），完成 `initialize` → `notifications/initialized` → `tools/list` 握手；
- 该 run 的所有工具调用复用同一进程与同一份内存状态；
- run 结束、取消或超时，Host 发送关闭并 `kill` 进程树，清理临时目录；
- 进程崩溃只影响当前 run，Host 标记该 run 失败，可用同一输入重跑。

MCP 服务器 `python/calib_mcp_server.py` 为零依赖纯标准库实现，避免在用户机器上装包；P0 只暴露 `calib_ping`。

## 证据

- headless：`stdio-probe.mjs` 握手成功，`tools/list = ["calib_ping"]`，总耗时 144 ms。
- Electron 45：`electron-host-spike.cjs` 内 MCP 探针 139 ms，Python 自报 3.12.10。
- Host 侧 `src/mcp/stdio-client.ts` 处理分帧、pending map、超时、stderr 捕获与关闭杀进程。

## 后果

- 正面：run 间强隔离；状态生命周期清晰；崩溃可定位到具体 run。
- 负面：每个 run 约 100–200 ms 启动成本；内存按 run 峰值计。
- 约束：Python 进程不得写用户工程目录之外的位置；临时文件必须落在 run 专属 temp 目录并在结束时删除。
- 风险：用户机器可能没有 Python 3.12，P1 需要探测与友好报错（当前回退到 `python`/`py`）。
