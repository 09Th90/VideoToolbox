
# ADR-104：仓库重写为 npm workspaces 多包工程

- 状态：Accepted（P0 已落地）
- 日期：2026-12-01
- 关联：D4、P0-T2、P0-T3

## 背景

v1 是单包 `src/`：Main、Preload、Renderer、校准逻辑、Python 桥、工具脚本混在一起，`tsconfig` 用路径别名互相穿透，Agent 相关代码继续增长会无法分层，也无法单独对 Host 做 headless 测试。

## 决策

采用 npm workspaces，最小三包起步：

```
apps/desktop       @vt/desktop     Electron Main / Preload / Renderer（React 19）
apps/agent-host    @vt/agent-host  Agent Host（utilityProcess / stdio 双传输）
packages/shared    @vt/shared      RPC 契约、跨进程共享类型
```

- 根 `package.json` 只做编排：`workspaces: ["apps/*", "packages/*"]`、`engines.node ">=24 <25"`、聚合 `build` / `typecheck` / `test:*`。
- `tools/` 暂留根目录，作为门禁与测试脚本，不强行包化。
- 公共编译选项收敛到 `tsconfig.base.json`；根 `tsconfig.json` 用 solution references 指向 desktop 的 node/web 两个配置。
- 构建顺序固定：`@vt/shared` → `@vt/agent-host` → `@vt/desktop`；`typecheck` 先构建 shared 再 `--workspaces`。

## 迁移方式

机械迁移优先：`git mv src apps/desktop/src`，`electron.vite.config.ts` / 两个 tsconfig 一并移动；随后批量修正 69 处 `../../src/` 导入与测试夹具路径。`tools/gates/check-blocks.mjs` 增加 `sourceRootOf()`，同时兼容 v2 布局与自测用的 v1 夹具。

## 后果

- 正面：包边界明确；Host 可独立构建/测试；共享协议只有一份；后续 `agent-core`、`calib-*` 可按同一模式扩展。
- 负面：路径变长；`node_modules` 出现嵌套（如 `esbuild`、`@vitejs/plugin-react` 落在子包）；工具脚本需要感知 monorepo 根。
- 约束：跨包引用必须走包名（`@vt/shared`），不得再用相对路径穿透到别的包 `src`。
- 遗留：`tools/` 的路径解析仍是“根目录 + 特判”，P1 可考虑抽出 `tools/lib/paths.mjs` 统一。

## 备选方案

1. pnpm workspaces：否决，当前团队与安装器均以 npm 为准，先减少变量。
2. 单包 + 子目录分层：否决，无法阻止跨层相对导入，也无法独立跑 Host 测试。

## 现状注记（2026-12-20）

后续按同一 workspaces 模式扩展出的 7 个 `calib-*` 微包（memory / context / learning / registry / rounds / wiki / workflow）已收拢为单个 `@vt/calib`（`packages/calib`）：内部按子目录保留模块边界，通过 subpath exports（`@vt/calib/memory`、`@vt/calib/context` 等）供 `apps/agent-host` 与 `apps/desktop` 引用。当前 `packages/` 只保留 `shared`、`agent-core`、`calib` 三个包；包内跨子域改用相对路径，跨包仍走包名。
