# 第三轮 · status/info 测试、home 拔插与服务声明门禁报告

## 结论

本轮只加测试与门禁，不改业务实现。四项自动化全部可重复通过：

- `npm run test:status-info`：真实 Python 只读 status/info，5/5；
- `npm run test:home`：导航 7/6 静态契约，4/4；
- `npm run test:home:electron`：真实 home，7 导航 / 6 快捷入口 / 设置 9 卡 / 字幕 4 分段；
- `npm run test:home:plug`：临时副本三态 7 → 6 → 7，`finally` 恢复并重建正常版本。

门禁新增 `manifest-service-undeclared` 后：规则 10 条、夹具 12 个、自测 **12/12**；真实工程扫描仍为 **21/4**（`bare-ipc` 8 + `page-bridge-bypass` 13），新规则 0 命中，没有给 home/status/info 引入红灯。违规夹具单独扫描 exit 1。

## 交付文件

```text
package.json                          + test:status-info / test:home / test:home:electron / test:home:plug
tools/status-info/status-info.test.ts  真实 Python 只读测试
tools/home/home-contract.test.ts       7/6 导航、默认页、服务声明、快捷入口静态契约
tools/home/home-electron-check.js      Electron 导航 / 快捷入口 / 设置 / 字幕检查器
tools/home/home-plug-test.mjs          临时副本三态拔插（finally 恢复）
tools/gates/check-blocks.mjs           + manifest-service-undeclared；对象 services 校验沿用现有 schema
tools/gates/fixtures/manifest-service-good/          合规夹具（info.probe 已声明）
tools/gates/fixtures/manifest-service-undeclared/    违规夹具（info.probe + settings.get 未声明）
tools/gates/fixtures/README.md         10 条规则 / 12 个夹具索引
docs/round3/round3-test-baseline.md    第三轮基线
docs/round3/round3-report.md           本报告
docs/round3/logs/*                     证据日志
```

未修改 `src/`、Python 源工程、`tools/settings/ipc-contract.test.ts` 等 R3-02 所属文件，也未迁移数据根或执行 settings patch。

## 验收对照

### 1. status / info 真实只读测试通过，失败路径可重复

`tools/status-info/status-info.test.ts` 发现同级 Python 工程后，直接调用：

```text
<python>\tools\python\python.exe <python>\src\agent_cli.py status --json
<python>\tools\python\python.exe <python>\src\agent_cli.py info <绝对路径 fixture_bi.srt> --json
```

断言结果：

- status exit 0，`features` 19 项、id 不重复、19/19 `available=true`，含 `status` / `info`；`app_root` / `python` 与发现的工程一致；`ai` / `ai.asr` 字段类型正确；
- status 连续两次 JSON 完全一致；
- info exit 0，`kind=subtitle`、`format=srt`、`n_cues=142`、`n_translated=0`，`file` 指向夹具绝对路径；
- info 连续两次 JSON 完全一致；测试前后 `fixture_bi.srt` 与 `ai_config.json` SHA256 不变；
- 缺失文件、`README.md` 两条失败路径连续两次 exit 1 且错误信封逐字一致；缺失路径不会被创建。

只读保障：不追加 `--ping`、不调用 settings、不发起模型/ASR；设置 `PYTHONDONTWRITEBYTECODE=1`。

### 2. home 基线 7，移出 6，恢复 7

真实工程 `tools/home/home-electron-check.js` 结果：

```text
home 在位：navCount=7  nav=[首页,视频处理,视频库,字幕处理,字幕编辑,流水线,设置]
          startupId=page-home  quickCount=6
          visited=[home,download,library,subtitle,edit,pipeline,settings]
home 移出：navCount=6  nav 无首页  startupId=page-download  quickCount=0
          visited=[download,library,subtitle,edit,pipeline,settings]
home 恢复：navCount=7  startupId=page-home  quickCount=6
```

- 默认页有效：home 在位时 `#page-home.active`；移出后 `#page-download.active`；
- 其余页可用：6 个导航逐项点击均激活对应 `#page-<id>`，页面文本长度 > 20；
- `home-plug-test.mjs` 在临时副本移动 `features/home` 整个目录；`finally` 恢复并重建；真实工程从未移动。

### 3. 快捷入口随页面移除而消失；settings / 字幕不回归

- `QuickLaunchCard` 只消费 `shell.listPages()` 与 `shell.navigate(id)`，过滤 `showInNav` 且排除 `home` 自身，不硬编码兄弟页面 id；
- home 在位时 `.home-launch` 恰好 6 个，逐项点击全部跳到 `download/library/subtitle/edit/pipeline/settings`；
- home 移出后 `#page-home` 与 `.home-launch` 均为 0；
- 两种状态下：字幕页 `.seg-item` = 4；设置页 `.stg-card` = 9、密码框 = 2、无 `.stg-service-error`。

### 4. 门禁自测 12/12；违规服务声明夹具必定 exit 1

`node tools/gates/check-blocks.mjs --self-test`：

```text
[PASS] good / sibling-page-import / renderer-node-electron / bare-ipc
[PASS] missing-feature-json / invalid-feature-json
[PASS] manifest-service-good（0 命中）
[PASS] manifest-service-undeclared（1 条规则命中）
[PASS] page-too-large / page-bridge-bypass / settings-dual-write / settings-secret-leak
SELF-TEST PASSED
```

违规夹具单独扫描：

```text
exit=1
manifest-service-undeclared=2
  src/renderer/src/features/svcbad/api.ts:12  settings.get 未声明
  src/renderer/src/features/svcbad/api.ts:13  info.probe 未声明
```

合规夹具单独扫描 `exit=0`、`totals.violations=0`。

规则语义：

- 只扫描 `src/renderer/src/features/<id>/`，不追溯 `pages/` 四张 legacy 页面；
- 支持字符串声明与对象声明（`id` 或 `channel` 任一命中即合规）；
- 使用判定覆盖服务路由 `method: 'statusGet'` 与直接属性访问 `api.infoProbe` / `candidate?.settingsGet`；
- 非跨功能通道（`subtitle:probe`、`config:get`、`ffmpeg:check` 等）不进入服务目录，避免 library 等旧积木误报。

### 5. 工程扫描不新增 home/status/info 红灯

真实工程 `node tools/gates/check-blocks.mjs --root . --json`：

| 规则 | 命中 |
|---|---:|
| `bare-ipc` | 8 |
| `page-bridge-bypass` | 13 |
| `manifest-service-undeclared` | 0 |
| 其余 7 条 | 0 |
| **合计** | **21 / 4 files** |

与第二轮基线 21/4 完全一致。8 条窗口裸 IPC、13 条字幕 page-bridge 旧红灯保持原样，本轮不修、不进入 I3。

## 设计说明

### 为什么 home 检查用假 Python CLI

`home` 的 status 卡会触发 `status:get`，设置页会触发 `settings:get`。Electron 检查设置：

```text
VT_PYTHON_ROOT=<temp>/python
VT_PYTHON_ENTRY=<temp>/fake_service_cli.js
VT_PYTHON_EXE=<node>
VT_DATA_ROOT=<temp>
userData=<temp>/userData
```

假 CLI 只对 `status` / `settings` / `info` 返回固定 JSON，不启动真实 Python、不读写真实配置、不弹真实对话框。真实 Python 的只读验证由 `test:status-info` 单独完成。

### 白名单与降级

`home` 的 `feature.json` 声明 3 个 `optional: true` 服务；`home/api.ts` 的 `HOME_SERVICE_ROUTES` 与清单 id / channel / method 一一对应。服务缺失时首页只降级本页，不影响其他导航；Electron 检查用假 CLI 让三条路由都可用。

### 旧红灯边界

本轮不修 `src/main/index.ts` / `src/preload/index.ts` 的 8 条窗口通道，也不修字幕页 13 处 `window.api` / `window.filePath` 直连；这些属于窗口与字幕旧任务。新规则只扫 features，因此不会把 `pages/subtitle` 的旧问题算到 home/status/info 头上。

## 复跑命令

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"

npm run test:status-info
npm run test:home
npm run test:home:electron
npm run test:home:plug
npm run test:blocks:self
npm run test:blocks:scan
```

`test:home:plug` 需要当前 `features/home` 在位；脚本会拒绝在缺少 home 的工程上启动，避免把「没有首页」误判成「拔插成功」。
