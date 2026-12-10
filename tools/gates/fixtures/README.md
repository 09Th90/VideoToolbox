<!-- @version 4.22.5 -->

# 门禁夹具

`node tools/gates/check-blocks.mjs --self-test` 会依次扫描本目录下的 17 个夹具，并断言：
每个夹具只触发预期规则，`good` 不触发任何规则。

| 目录 | 预期触发 |
|---|---|
| `good/` | 无（合规积木） |
| `sibling-page-import/` | `sibling-page-import` |
| `renderer-node-electron/` | `renderer-node-electron` |
| `bare-ipc/` | `bare-ipc` |
| `window-contract-good/` | 无（WinControlsApi / preload 暴露块 / win: 通道三者一致） |
| `window-contract-bad/` | `window-contract` |
| `missing-feature-json/` | `missing-feature-json` |
| `invalid-feature-json/` | `invalid-feature-json` |
| `manifest-service-good/` | 无（使用 `info.probe` 且已声明 id + channel） |
| `manifest-service-undeclared/` | `manifest-service-undeclared`（使用 `info.probe` / `settings.get` 但 `services: []`） |
| `page-too-large/` | `page-too-large`（619 行页面） |
| `page-bridge-bypass/` | `page-bridge-bypass` |
| `settings-dual-write/` | `settings-dual-write` |
| `calib-dual-write/` | `calib-dual-write` |
| `subtitle-engine-bypass/` | `subtitle-engine-bypass` |
| `settings-secret-leak/` | `settings-secret-leak` |
| `cross-feature-import/` | `cross-feature-import`（`features/a/components/x.ts` 相对 import `features/b/lib.ts`） |

每个夹具都是独立的最小工程根，结构为 `src/renderer/src/...` 或 `src/main/...`，不依赖目标工程的构建产物。

## manifest-service-undeclared 的语义

- 只扫描 `src/renderer/src/features/<id>/`，不追溯 `src/renderer/src/pages/` 的四张旧页面。
- 识别两类「明确使用」：`preferred: { method: 'statusGet', ... }` 服务路由，以及
  `api.infoProbe(...)` / `candidate?.settingsGet` 这类属性访问。
- `fallback: [{ method: 'settingsGet' }]` 属于降级复用旧通道，不强制声明，避免误报 home 的 status 降级链。
- `settings` / `home` 都已用对象声明服务；两者单独扫描均为 0 条。

## cross-feature-import 的语义

- 扫描 `src/renderer/src/features/<id>/` 下所有源文件（跳过 `*.test.*` / `*.spec.*`），
  相对 import 解析落点后落在另一启用中积木 `features/<other>/`（other ≠ id）即违规。
- 落点在 features 目录之外（`app/`、`ui/`、`lib/`、`shared/`）不算违规；动态 `import()` 与静态 `import / export ... from` 一并覆盖。
- 宿主页装配兄弟积木走 `shell.listPanels(host)` / `shell.mountPanel(host, slot)`，不走文件 import。
- 共享层合规样例已由 `good/` 覆盖（页面只 import 本积木与 react），无需单独正向夹具。
