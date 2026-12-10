<!-- @version 4.22.5 -->

# ADR-109：TypeScript 7 仅作前瞻预检，暂不切默认

- 状态：Accepted（P0 已验证兼容，默认仍为 TS 5.9）
- 日期：2026-12-01
- 关联：P0-T1、S0 收口

## 背景

Electron 45 / Node 24 迁移完成后，仓库默认 TypeScript 为 5.9.3。TypeScript 7 已发布原生（Go）实现，团队需要知道现有四个 tsconfig 能否直接迁移，但不希望把“能编译”误当成“可替换”。

## 决策

1. TS7 独立安装在 `.tools/ts7`（`typescript@7.0.2`），不写入根 `package.json`，不参与 `npm ci` 与默认构建。
2. 新增 `npm run typecheck:ts7`（`tools/gates/typecheck-ts7.mjs`），对四个工程逐个 `--noEmit`：
   - `apps/desktop/tsconfig.node.json`
   - `apps/desktop/tsconfig.web.json`
   - `apps/agent-host/tsconfig.json`
   - `packages/shared/tsconfig.json`
3. 默认 `typecheck` / `build` 继续使用 TS 5.9.3；TS7 只作为升级前置证据，不进门禁总表（避免机器未装 `.tools/ts7` 时误红）。

## 证据

- `node .tools/ts7/node_modules/typescript/bin/tsc --version` → `Version 7.0.2`。
- 四个工程 `-p <config> --noEmit` 均退出 0（4/4）。
- 正向对照：在 `.vt-spike/ts7` 放一个故意类型错误文件，TS7 返回 `TS2322`，证明不是“空跑绿”。
- 反向约束：TS7 对 `tsconfig` 的 `references` / 路径解析行为与 5.9 存在差异，当前工程未使用 project references 的 `--build` 模式，因此结论只覆盖 `-p --noEmit`。

## 后果

- 正面：升级路径有可复现证据；TS7 不污染工作区依赖；失败时能定位到具体工程。
- 负面：`.tools/ts7` 是本地目录（已 gitignore），CI 需单独安装才能复跑；两套编译器可能给出不同诊断。
- 约束：在 TS7 成为默认前，不得用 TS7 结果替代 TS 5.9 的 `typecheck`；新增工程必须同步加入 `CONFIGS`。
- 风险：TS7 对 `@types/node` 24 的兼容性随版本变化，升级 `typescript@7` 后必须重跑四工程与一次完整 `npm run build`。

## 备选方案

1. 立即把根依赖切到 `typescript@7`：否决，当前 electron-vite / 插件生态未验证，回滚成本高。
2. 只做一次手工试跑、不落脚本：否决，结论不可复现，后续无人知道当时覆盖了哪些工程。
