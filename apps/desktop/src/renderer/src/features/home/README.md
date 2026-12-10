<!-- @version 4.22.5 -->

# home · 首页积木

注册表驱动的入口页。整目录可拔插：删掉 `src/renderer/src/features/home/` 后，生产代码不需要改任何引用，默认页会自动回退到当前注册表的第一个可用页面。

## 1. 组成

| 文件 | 作用 |
|---|---|
| `feature.json` | 积木清单：`default: true`、`order: 5`、三个对象化服务依赖 |
| `page.tsx` | 装配四张卡；不 import 兄弟页面，不出现页面 id 常量 |
| `api.ts` | **唯一服务边界**：通道 / preload 方法 / 结果归一都收在这里 |
| `types.ts` | 积木内部类型，不复制壳层类型 |
| `components/StatusProbeCard.tsx` | 模块注册探针（注册表统计 + 真实 `status:get`） |
| `components/QuickLaunchCard.tsx` | `shell.listPages()` → `shell.navigate(id)` 动态入口 |
| `components/MediaProbeCard.tsx` | `dialog:pickMedia` → `info:probe` 单文件状态机 |
| `components/ServiceRoutingCard.tsx` | 三个服务端口的可用性 / 真实传输 |
| `styles/home.css` | 首页样式，使用现有 theme tokens |

## 2. 服务路由表

`feature.json` 的 `services` 用对象声明；`api.ts` 是唯一落点。

| 服务 id | 真实通道 | preload 方法 | 用途 | 可选 |
|---|---|---|---|---|
| `status.get` | `status:get` | `statusGet()` | Python `status --json`：版本、根目录、工具链、AI/ASR、模块 `find_spec` | 是 |
| `info.probe` | `info:probe` | `infoProbe(path)` | Python `info <path> --json`：单文件媒体元信息 | 是 |
| `dialog.pickMedia` | `dialog:pickMedia` | `pickMedia(options?)` | Electron 原生单文件选择框 | 是 |

约定：

- `optional: true` 表示端口缺失只降级首页对应卡片，不阻塞壳层导航与其他页面。
- `pickMedia` 只返回路径；选中后由页面再调 `probe(path)`，取消不会自动探测或写配置。
- `infoProbe` 只接受**单个绝对本地文件路径**；URL、相对路径、目录、不存在文件在启动 Python 前就被拒绝。
- 服务返回失败时保留 `code + error` 原文；页面不把失败翻译成“正常”。

## 3. 默认页与回退

`App.tsx` 不再硬编码 `download` 或 `home`：

1. `getInitialPageId()` 优先取 `defaultPage === true` 的积木（按 `order` 排序，优先导航可见项）。
2. 没有默认声明时，取顶部导航第一项 → 底部导航第一项 → 注册表第一项。
3. `resolvePageId(preferred)` 校验 id 是否仍在注册表；不在则回退到上述默认页。
4. `App.tsx` 用 `resolvePageId(initialPageId)` 初始化；页面失效时再次 `setPage(resolvePageId(page))`。
5. 注册表为空时渲染“没有可用页面”空态，**不会**跳向不存在的 `home` / `download`。

因此：

- `home` 在时：默认页是首页。
- `home` 被整目录拔掉后：默认页回退到当前第一项（本工程验证为“视频处理”），导航仍完整。
- 其他积木增删后：首页快捷入口由 `listPages()` 自动增减，`home` 代码无需改动。

## 4. 拔插边界

- **新增 / 移除其他积木**：只影响注册表；快捷入口按 `showInNav`、`order`、`section` 自动生成。首页不认识任何兄弟页面 id（自身 `home` 仅用于从列表中排除自己）。
- **移除 home**：生产代码没有 `import ...features/home`；页面发现靠 `import.meta.glob('../features/*/feature.json')`，目录不存在即不注册。
- **服务缺失**：`readHomeServiceAvailability()` 标出 `unavailable` 与原因；`status()` / `pickMedia()` / `probe()` 均返回同形状失败态，页面照常可导航。
- **不修改**：`main` / `preload` / `shared`、`package.json`、其他功能积木。

## 5. 验证记录（2026-11-27）

### 类型与构建

| 命令 | 结果 |
|---|---|
| `npm run typecheck:web` | PASS（exit 0） |
| `npm run typecheck:node` | PASS（exit 0） |
| `npm run build` | PASS；renderer `789.60 kB` |
| `node tools/gates/check-blocks.mjs --root . --json` | 21 条 / 4 文件，和开工基线完全一致；home 新增违规 0 |
| `node tools/gates/check-blocks.mjs --self-test` | 12 个夹具全部 PASS |

门禁剩余 21 条均为既有技术债：`bare-ipc 8`（`main/index.ts`、`preload/index.ts` 窗口控制通道）、`page-bridge-bypass 13`（`pages/subtitle/*`）。home 未新增 `sibling-page-import` / `renderer-node-electron` / `page-too-large` / `page-bridge-bypass`。

### 真实服务路径

在 Electron 构建产物里直接调用 preload：

| 场景 | 结果 |
|---|---|
| `statusGet()`（配置 `VT_PYTHON_ROOT`） | `ok: true`，`version: "1.0.0"`；首页 5 项检查全绿 |
| `statusGet()`（未配置根目录） | `ok: false`，`python-not-configured`；首页显示红色“失败”与原因，其余导航仍可用 |
| `infoProbe(真实 .srt)` | `ok: true`，`kind: "subtitle"`，`nCues: 2` |
| `infoProbe(不存在文件)` | `ok: false`，`file-not-found` |
| `infoProbe(目录)` | `ok: false`，`not-a-file` |
| `infoProbe(URL / 相对路径)` | `ok: false`，`url-not-allowed` / `invalid-path` |
| `pickMedia()` 取消 | `ok: true, canceled: true` |
| `pickMedia()` 选中 | `ok: true`，回传 `path / name / kind` |
| `pickMedia()` 对话框异常 | `ok: false`，`dialog-failed` |

首页 UI 端到端（真实点击 → `pickMedia` → `infoProbe`）：

- 取消：显示“已取消选择”，不触发探测。
- 选中有效字幕：显示 `info.probe` 详情（格式 / 时长 / 字幕条目 / 时间跨度）。
- 选中不存在文件：显示“info.probe 失败”，保留 `file-not-found` 原文。
- 空态：显示“尚未选择媒体”，不补示例数据。

### 拔插验收

| 操作 | 结果 |
|---|---|
| 临时停用 `library/feature.json` 后重建 | 导航 7 → 6，快捷入口 6 → 5，`视频库` 自动消失；恢复后重新构建 |
| 临时整目录移除 `features/home` 后重建 | `features/home` 生产引用扫描 0 条；构建通过；默认页 = `视频处理`，导航 6 项 |
| 恢复 home 后重建 | 默认页 = `首页`，导航 7 项，快捷入口 6 项 |

### settings 调度回归

首页快捷入口点击“设置”可正常跳转；设置页主题由 `FeaturePageProps.shell` 回调调度，切“浅色”后 `document.documentElement.dataset.theme` 变为 `light`，再切回“深色”恢复 `dark`。home 的壳层改动（新增 `listPages` / `navigate`）未改变原有主题 / 主题色回调。

## 6. 已知限制

- `status:get` 依赖 Python 根目录（`VT_PYTHON_ROOT` 或 `configurePythonCli`）。未配置时首页显示真实失败原因，不伪造状态。
- `status` 的 `features` 只是 `find_spec` **模块存在性**，不代表功能可用；卡片文案固定为“模块注册探针”，不汇总“全部正常”。
- 真实 `pickMedia` 会弹系统文件框；自动化验证只在临时验证进程里替换 `dialog.showOpenDialog`，工程代码未改。
- 媒体卡当前是单文件模型（与 `infoProbe(path)` 契约一致），不实现批量探测或媒体扫描。
