# 第三轮 · 测试与门禁基线

- 时间：2026-11-27（UTC+8）
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 范围：只新增测试、npm scripts、门禁规则/夹具与第三轮文档；未修改 `src/`、Python 源工程、R3-02 所属 IPC 测试。

## 1. 基线数字

| 项 | 第三轮基线 | 证据 |
|---|---|---|
| 导航项（home 在位） | **7**：首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置 | `logs/home-electron.log` |
| 默认页（home 在位） | `#page-home` | 同上 |
| 快捷入口（home 在位） | **6**，逐项点击可跳到其余 6 页 | 同上 |
| 导航项（移出 home） | **6**，首页与快捷入口消失，默认页回落 `#page-download` | `logs/home-plug-*.log` |
| 导航项（恢复 home） | **7**，回到默认首页 | 同上 |
| 设置页 | **9 卡 / 2 密码框**，无服务错误态 | 两种状态均检查 |
| 字幕页 | **4 分段**（四分段布局不回归） | 两种状态均检查 |
| `status --json` | exit 0，**19/19** 功能 `available=true`，连续两次输出一致 | `logs/status-info.log` |
| `info fixture_bi.srt` | exit 0，**142 cue**，连续两次输出一致，文件 SHA256 前后不变 | 同上 |
| 门禁规则 | **10 条**（原 9 + `manifest-service-undeclared`） | `logs/gate-self-test.log` |
| 门禁夹具 | **12 个**（原 10 + 合规/违规各 1） | 同上 |
| 门禁自测 | **12/12 PASS** | 同上 |
| 真实工程扫描 | **21 violations / 4 files**（`bare-ipc` 8 + `page-bridge-bypass` 13） | `logs/gate-scan.json` |
| 新规则真实命中 | **0**，未给 home/status/info 新增红灯 | 同上 |

第二轮基线 21/4 原样保持：窗口 `bare-ipc` 8、字幕 `page-bridge-bypass` 13；本轮不修这两个旧红灯，也不进入 I3。

## 2. 新增 npm scripts

```text
test:status-info     node --import tsx --test tools/status-info/status-info.test.ts
test:home            node --import tsx --test tools/home/home-contract.test.ts
test:home:electron   npm run build && electron tools/home/home-electron-check.js
test:home:plug       node tools/home/home-plug-test.mjs
```

## 3. status / info 只读测试口径

- 自动发现同级 Python 工程：`VT_PYTHON_ROOT` → `<工程父目录>\视频工具箱` → `<工程>\python`。
- 只执行 `status --json`（**不追加 `--ping`**）与 `info <绝对路径> --json`；不调用 settings、不发起模型/ASR 请求。
- 设置 `PYTHONDONTWRITEBYTECODE=1`，并在测试前后校验 `fixture_bi.srt` 与 `ai_config.json` 的 SHA256。
- 失败路径连续执行两次并逐字比较错误信封：
  - 不存在的 `.srt` → `文件不存在：<绝对路径>`，exit 1，不创建文件；
  - `README.md` → `无法识别的文件类型：md`，exit 1，输入文件哈希不变。

## 4. home 拔插口径

- 真实工程只读；`home-plug-test.mjs` 复制到系统临时目录，`node_modules` 用 junction，`docs/`、`data/`、`out/` 不复制。
- 只移动副本里的 `src/renderer/src/features/home`，共三态：基线（7）→ 移出（6）→ 恢复（7）。
- `try/finally` 保证：即使中途失败，也恢复 home 并重建正常版本；真实工程目录从未被移动。
- 快捷入口由 `shell.listPages()` 驱动，`QuickLaunchCard` 不硬编码兄弟页面 id；home 移出后 `.home-launch` 数量为 0。
- Electron 检查使用临时 `userData` 与假 Python CLI，不读真实配置、不弹真实文件对话框。

## 5. 新门禁 `manifest-service-undeclared`

- 只扫描 `src/renderer/src/features/<id>/`，不追溯 `src/renderer/src/pages/` 的四张 legacy 页面。
- 服务目录：`status.get` / `info.probe` / `dialog.pickMedia` / `settings.get` / `settings.patch` / `settings.test` / `settings.pickDirectory`。
- 使用判定：
  - 路由对象 `{ id, channel, method: 'statusGet' }`；
  - 直接属性访问 `api.infoProbe(...)`、`candidate?.settingsGet`。
- 声明判定：`feature.json.services` 里的字符串 id 或对象 `{ id, channel }` 任一命中即合规。
  - settings 用对象声明 4 项（`id` + `channel`）；
  - home 用对象声明 3 项（含 channel）。
- 违规夹具 `manifest-service-undeclared` 单独扫描 exit 1，命中 2 条（`settings.get` + `info.probe`）；合规夹具 exit 0。

## 6. 证据日志索引

| 文件 | 内容 |
|---|---|
| `logs/status-info.log` | 真实 Python status/info 5 项测试，exit 0 |
| `logs/home-contract.log` | 7/6 导航静态契约 4 项，exit 0 |
| `logs/home-electron.log` | 真实 home 的 Electron 基线：7 导航 / 6 快捷 / 9 卡 / 4 分段 |
| `logs/home-plug-*.log` | 临时副本三态拔插全过程（含 build 与检查摘要） |
| `logs/home-plug-console.log` | `npm run test:home:plug` 控制台尾段 |
| `logs/gate-self-test.log` | 12/12 夹具自测，exit 0 |
| `logs/gate-scan.json` | 真实工程 10 条规则逐条计数 |
| `logs/gate-scan.log` | 真实工程可读扫描结果，exit 1（仅旧红灯） |
| `logs/gate-fixture-undeclared.log` | 违规夹具 exit 1，2 条命中 |
| `logs/gate-fixture-good.log` | 合规夹具 exit 0，0 条命中 |

## 7. R3-90 集成补充（2026-11-27）

- `test:status-info` 从 5 项扩为 **10 项**：新增 `tools/status-info/status-service-real.test.ts` 5 项，覆盖 TS `getStatus()` / `probeMedia()` → 真实 Python 的只读链路（19/19 find_spec、142 cue、真实 ffprobe 音频、缺失文件不启动 Python）。
- 新增 `test:status-info:electron`：首页 → preload → IPC → status 服务 → 真实 Python 的完整 Electron 链路，断言首页 4 卡、状态行 19/19 + find_spec、配置与 fixture 哈希不变。
- 其余测试计数与门禁基线（21/4）不变；完整证据见 `round3-integration-report.md`。
