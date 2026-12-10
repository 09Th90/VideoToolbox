<!-- @version 4.22.5 -->

# ADR-101：Electron 升级到 45.5.x，直接使用内置 Node 24.22.3

- 状态：Accepted（P0 已验证）
- 日期：2026-12-01
- 关联：D1、P0-T1、P0-T4、P0-T5

## 背景

v1 是 Electron 33（内置 Node 20.18）单包工程，Agent Host 以独立 `node.exe` sidecar 方式运行，构建机另装 Node 22/24。主进程、Agent 进程、构建机三套运行时版本不一致：原生模块要按两套 ABI 准备，安装包要额外带 `node.exe`，CI 与桌面端行为存在漂移。

## 决策

升级到 Electron **45.5.0**，所有 JS/TS 进程（Main、Preload、Renderer、utilityProcess、CI 脚本）统一使用 Electron 内置 **Node 24.22.3**。不再向安装包投放独立 `node.exe`。

构建机使用同版本 Node 24.22.3 便携版（`.tools/node-v24.22.3-win-x64`），保证 `electron-vite` 构建、`tsc`、esbuild 与运行时同代。

## 证据

- `electron --version` → `v45.5.0`。
- `tools/spike/p0/electron-host-spike.cjs` 在真实 Electron 内启动 Host，Host 自报 `process.versions.node = 24.22.3`。
- `npm run build`、`test:smoke`、`test:ui` 在 Electron 45.5.0 下全绿。

## 后果

- 正面：单一 Node 运行时；不再打包 sidecar；原生模块 ABI 只需对 Electron 45 一套；Agent 与 UI 可用同一套 `node:*` API。
- 负面：Electron 大版本升级需要回归原生依赖（`iconv-lite` 为纯 JS，无影响；后续若引入 SQLite 原生扩展需按 Electron 45 ABI 重建）。
- 约束：`engines.node` 固定 `>=24.0.0 <25`；CI 必须用 Node 24，不能用系统 Node 22。
- 风险：Electron 45 的 Node 24 仍可能带实验性 API 行为变化，升级窗口按季度评估。

## 备选方案

1. 停留 Electron 33 + sidecar：否决，双运行时问题正是本次重写要消除的。
2. Electron 40/42 + Node 22：否决，计划锁定 Node 24 LTS 与 Node 24 才稳定的 `node:sqlite`。
