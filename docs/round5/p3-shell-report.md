# P3 实现报告：panel 壳层机制 + 门禁第 14 条（R5/I4）

- 日期：2026-11-28
- 范围：`src/renderer/src/app/*` 壳层装配 + `tools/gates/check-blocks.mjs` 第 14 条规则
- 契约：`docs/round5/media-adr.md` §8（panel 装配冻结）、`contracts/feature.schema.json` panel 修订案
- 结论：**全部交付物完成；self-test 17/17 绿；blocks:scan 14 规则 0 violations；test:home 4/4；typecheck 通过（收尾重跑 exit 0）**

---

## 1. 交付清单

### 生产代码（5 个文件，全部在交付清单内）

| 文件 | 改动 |
|---|---|
| `src/renderer/src/app/feature-types.ts` | 新增 `FeaturePanelManifest {host,slot,order,label,description?}`、`FeaturePanelInfo {featureId,host,slot,order,label}`；`FeatureManifest` 加 `panel?`；`FeaturePageInfo` 加 `panel?`；`FeatureShellContext` 加 `listPanels(host): FeaturePanelInfo[]` 与 `mountPanel(host, slot): ReactNode \| null`（含契约注释） |
| `src/renderer/src/app/feature-manifest.ts` | `parseFeatureManifest` 解析 panel：host/slot 复用 id pattern（`^[a-z][a-z0-9-]{0,31}$`，即 1–32 位）、order 0–9999、label 1–12 字、description ≤120 字可选；声明 panel 时 nav 必须 `false` 或 `{show:false}`（否则清单非法、积木整体跳过）；panel 不得 `default:true`；panel 字段回读进 manifest，无 panel 时不含该键 |
| `src/renderer/src/app/feature-registry.ts` | 注册表级规则（ADR §8.1）：panel.host 必须是同注册表已存在**可见**积木 id 且 ≠ 自身；host+slot 全局唯一，冲突 `console.error` 并跳过后注册者（claim 处理顺序与导航一致：order 升序、id 字典序，判定确定）；panel 积木完整注册进 `PAGE_DEFINITIONS`/`listPages()` 但被 `buildNavigation()` 显式排除；新增 `listPanels(host)` 按 order 升序、host 不存在返回 `[]`；被拒绝的 panel 声明不出现在 `FeaturePageInfo.panel`（宿主页不会装配失效槽位） |
| `src/renderer/src/App.tsx` | `shellContext` 注入 `listPanels`/`mountPanel`：mountPanel 经 `listPanels` 找槽位 → `findPageDefinition` → 渲染 `FeaturePageHost`（复用注册表 `loadPage` 惰性加载，**无任何顶层 import panel 页面**）；注入的 `api/window.api`、`config`、`events` 与宿主页同一实例，`active = page === host`；同 host+slot 缓存同一元素（注入 props 未变时重复调用返回缓存，React 整树跳过重渲染），active/shell 变化时重建元素——与 `mountedPages`「保持挂载只切 active」机制一致。`shellContext` useMemo 依赖追加 `page / featureConfig / featureEvents`（mountPanel 闭包需要当前页判活） |
| `src/renderer/src/app/index.ts` | 导出 `listPanels` 与 `FeaturePanelInfo` / `FeaturePanelManifest` 类型 |

### 门禁（`tools/gates/check-blocks.mjs`）

1. `RULES` 追加第 14 条 `{id:'cross-feature-import', title:'跨积木相对 import', hint:...}`（按任务给定的 hint 文案）。
2. 新 collector `collectCrossFeatureImportViolations`：遍历每个启用积木目录的全部源文件（跳过 `*.test.*` / `*.spec.*`），用现成 `extractImports` + `resolveImport` 解析相对导入（静态 `import/export from` 与动态 `import()` 都覆盖），落点解析后落在 `features/<other>/`（other ≠ 当前 id，且 other 是启用中积木）即违规；落点在 features 之外（app/ ui/ lib/ shared/）放行。**未改动 `listPageEntries` / `collectPageEntries`**，sibling-page-import 保持原样。
3. `runGate` collectors 注册 `cross-feature-import`。
4. `validateManifest` 补 panel 子校验：必填 4 字段（host/slot/order/label）、host/slot pattern、order 范围、label ≤12、description ≤120 可选、host ≠ 自身 id、panel ⇒ nav.show=false、panel 不得 default:true。
5. 头部 docstring 规则清单补全 14 条（原漏 `manifest-service-undeclared`，一并补上；invalid-feature-json 条目注明含 panel 子校验）。
6. `CASES` 追加 `{ name: 'cross-feature-import', expect: ['cross-feature-import'] }`。

### 夹具与文档

| 文件 | 说明 |
|---|---|
| `tools/gates/fixtures/cross-feature-import/` | 负向夹具：`features/a/`（feature.json + page.tsx + `components/x.ts`）与 `features/b/`（feature.json + page.tsx + lib.ts）；违规点是 `a/components/x.ts` 相对 import `../../b/lib`（解析落点 `features/b/lib.ts`）。两份 feature.json 均合法，夹具只命中第 14 条 |
| `tools/gates/fixtures/README.md` | 夹具数 12 → 17，表格补齐原缺的 4 行（calib-dual-write / subtitle-engine-bypass / window-contract-good / window-contract-bad）并新增 cross-feature-import 行；补「cross-feature-import 的语义」一节 |

---

## 2. 规则数与夹具数

- 规则：13 → **14**（新增 `cross-feature-import`）。
- CASES / 夹具：16 → **17**（新增负向夹具；共享层不报错由既有 `good` 夹具覆盖，未加正向夹具——与任务口径一致）。

## 3. 验证结果

| 项 | 命令 | 结果 |
|---|---|---|
| 门禁自测 | `node tools/gates/check-blocks.mjs --self-test` | **17/17 PASS**（16 旧 + cross-feature-import） |
| 全仓扫描 | `node tools/gates/check-blocks.mjs --root .` | **14 规则 0 violations**（收尾重跑两次一致；P2 无 transient 红灯） |
| 导航契约 | `npm run test:home` | **4/4 pass**，现有导航/页面注册零回归 |
| typecheck | `npm run typecheck` | **通过（exit 0）**。过程中曾出现 1 条 P2 在途错误（`features/subtitle/hooks/useSubtitleWorkspace.ts:161` 的 `Record<LogScope, LogEntry[]>` 缺 `'download'` key，因 P2 先行把 `'download'` 加进 `shared/types.ts` 的 `LogScope`），属对方在途状态，未由本任务修改；收尾重跑（第 4 次）该文件已被对方收口，`p3-typecheck-final.log` 为零错误通过 |
| panel 门禁场景 | 临时夹具根（仓库外） | 槽位冲突报后注册者、host 不存在、host=自身、panel+nav 显示 / default 全部红灯；同宿主两个合法 panel 全绿（`logs/p3-panel-gate-scenarios.log`） |
| panel 解析器场景 | tsx 隔离运行 | nav:false / {show:false} 通过；nav:true / {show:true} / default:true / 缺字段 / 坏 pattern / 坏 order / 坏 label / 坏 description 全部拒绝；panel 字段回读正确；无 panel 清单不含 panel 键（`logs/p3-manifest-panel-check.log`） |

日志：`docs/round5/logs/p3-self-test.log`、`p3-self-test-final.log`、`p3-scan.log`、`p3-scan-final.log`、`p3-typecheck.log`、`p3-typecheck-retry.log`、`p3-typecheck-final.log`、`p3-test-home.log`、`p3-panel-gate-scenarios.log`、`p3-manifest-panel-check.log`。

## 4. 与 ADR / 任务口径的偏差（照实列）

1. **门禁补了 ADR §8.1 规则 2/3 的注册表级校验（超出任务列举的 per-manifest 子校验）**：任务对 check-blocks 只列出「必填4字段/pattern/host≠id/panel⇒nav.show=false/不得default:true」，但 ADR §8.1 规则 3 明文「冲突时注册表报错并跳过后注册者，**门禁必须失败**」。因此 `invalid-feature-json` 规则下增加了跨清单 pass（`collectPanelSlotViolations`）：host 必须是注册表内已存在的**可见**积木 id、host+slot 全局唯一（口径与运行时注册表一致：order 升序、id 字典序判「后注册者」）。仓库现有 5 积木无 panel 声明，无回归。
2. **夹具 import 路径按可解析口径**：任务描述写「a 的 components/x.ts 相对引用 ../b/...」，但从 `a/components/` 出发 `../b/` 解析不到 features/b；实际写为 `../../b/lib`（落点 `features/b/lib.ts`），语义一致。
3. **解析器有意不校验 host≠自身 / host 存在性 / slot 唯一性**：任务分工把这三项归注册表（交付物 3）与门禁（交付物 5），因此 `parseFeatureManifest` 对 `host=自身` 放行（由注册表跳过该 claim + 门禁红灯兜底）。这是分工口径，不是遗漏。
4. **mountPanel 缓存语义的细化**：「同 slot 缓存同一元素」实现为「注入 props 未变时返回缓存元素；`active` / `shell` 变化时重建元素」。若元素永久冻结，panel 的 `active` 会停在首次挂载值，违背 ADR「active = 宿主页是否激活」；重建只是换元素对象，组件类型不变，React 保持挂载、只更新 props，与 `mountedPages` 机制一致。
5. **shellContext 依赖扩展**：`useMemo` 依赖追加 `page / featureConfig / featureEvents`——mountPanel 闭包需要当前页判活；副作用是页面切换时全部挂载页会因 shell 引用变化重渲染一次（轻量、无状态影响）。
6. **typecheck 期间出现 1 条包外 transient 错误**（见 §3），属 P2 的 `LogScope` 变更与 subtitle 工作台 hook 的在途收敛，非本任务产物；收尾重跑已由对方收口，最终 typecheck 通过（exit 0），本任务全部文件零错误。
7. 注册表运行时逻辑（`registerPanelClaims` / `listPanels` / `buildNavigation` 排除）依赖 Vite `import.meta.glob`，无法在 node 侧隔离运行；验证方式为 typecheck + 静态走查 + 门禁场景等价覆盖，未做 Electron 实机装配冒烟。

## 5. 边界遵守

未改动：`src/shared/`、`src/main/`、`src/preload/`、`src/renderer/src/features/`（现有 5 积木 + _template）、`pages/`、`legacy-pages.tsx`、`tools/home/`、`tools/subtitle/`、`tools/settings/`、`package.json`、Python 工程。未运行 `npm run build`。

## 6. 后续接入提示（给 P4 / R5 装配）

- `features/merge`、`features/split` 的 feature.json 按 ADR §8.3 写 `panel{host:"download",slot:"merge"/"split",order:10/20,label}` + `nav:{show:false}` 即可被发现与装配；download 页用 `shell.listPanels('download')` + `shell.mountPanel('download', slot)`（ADR §8.4 写法）。
- legacy `download` 项删除（P4）后，`features/download` 接管 order 10 导航首项。
- subtitle 工作台 hook 的 `Record<LogScope, LogEntry[]>` 需含 `'download': []`（已在 P2/P4 侧收口，typecheck 最终通过）。
