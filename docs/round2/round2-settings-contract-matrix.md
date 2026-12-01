# 第二轮设置契约测试矩阵与结果

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 测试时间：2026-11-27 16:27–16:49（UTC+8；16:46–16:49 为交付前完整复跑）
- 性质：测试 / 门禁建设；未修改 `src`、Python 源码与既有测试断言。
- 约束：不触碰真实 `ai_config.json`、不写 `%APPDATA%\视频工具箱`、不调用真实 AI / ASR。
- 口径说明：`test:settings` 验证 TS 设置服务 + fake runner 的补丁规范化；其中密钥用例按 `contracts/settings-service.schema.json` 的 `secret` / `clearSecret` 契约断言，并额外覆盖界面遗留 `key` 别名。

## 命令与总结果

| 命令 | 结果 | 用例 | 日志 |
|---|---:|---:|---|
| `npm run test:settings` | PASS | 26/26 | `logs/test-settings-npm.log` |
| `npm run test:ipc` | PASS | 10/10 | `logs/test-ipc-npm.log` |
| `npm run test:blocks:self` | PASS | 10/10 夹具 | `logs/test-blocks-self.log` |
| `npm run test:blocks:scan` | 红灯（预期） | 21 / 4 | `logs/test-blocks-scan.log`、`logs/gate-round2-rescan-20261127-164852.json` |
| `npm run test:settings:electron` | PASS | 9 卡 / 2 密码框 | `logs/test-settings-electron.log` |
| `npm run build`（Electron 冒烟前置） | PASS | typecheck + build | 同上 |

> `test:blocks:scan` 的退出码 1 是“发现红灯”的约定，不是测试脚本崩溃；当前红灯均为既有技术债，见基线报告。

> 可重复性抽查：`test:settings` 连续运行 3 次均为 26/26、exit 0（`logs/test-settings-repeat-check.log`）。

## 交付物与 npm 入口

### 测试 / 门禁脚本

| 文件 | 用途 |
|---|---|
| `tools/settings/settings-contract.test.ts` | 设置 schema、单源补丁路由、保留/更新/清除密钥、fake runner 服务契约 |
| `tools/settings/settings-secret.test.ts` | argv / stdin / stdout / stderr / 异常 / 日志六通道密钥安全与负向对照 |
| `tools/settings/ipc-contract.test.ts` | 旧 12 通道与新增 4 通道、窗口 4 通道、preload / 注册顺序 |
| `tools/electron_settings_smoke.js` | 临时 `userData` + 临时假 CLI 的 Electron 设置页冒烟 |
| `tools/gates/fixtures/settings-dual-write/` | 故意双写（页面 `configSet` + 服务写 `ai_config.json`） |
| `tools/gates/fixtures/settings-secret-leak/` | 故意把密钥写入 console / stdout / stderr / argv / 异常 |

### package.json scripts（本轮只新增，不改既有脚本）

| script | 实际命令 | 约定 |
|---|---|---|
| `test:settings` | `node --import tsx --test tools/settings/settings-contract.test.ts tools/settings/settings-secret.test.ts` | 全部通过 → 0；任一断言失败 → 1 |
| `test:ipc` | `node --import tsx --test tools/settings/ipc-contract.test.ts` | 全部通过 → 0 |
| `test:blocks:self` | `node tools/gates/check-blocks.mjs --self-test` | **只扫描夹具**；全部符合预期 → 0，否则 1 |
| `test:blocks:scan` | `node tools/gates/check-blocks.mjs --root . --json` | 无红灯 → 0；发现红灯 → 1（当前 1 为既有红灯，不是脚本崩溃） |
| `test:settings:electron` | `npm run build && electron tools/electron_settings_smoke.js` | 临时目录冒烟通过 → 0；真实配置目录被触碰 → 非 0 |

## 设置契约测试矩阵（26 条）

### A. Schema / 归属 / 补丁（7 条）

| 用例 | 断言 |
|---|---|
| 真实分片 3 组 / 15 字段 | `dirs` / `ai` / `asr` 三组齐全；`parseSettingsFragment` 无 issue；合并无 issue |
| key 与默认配置 | 每个 key 在 `DEFAULT_CONFIG` 同分区存在；`settings/feature.json` 的 `settings` 与模型 key 一一对应 |
| 分组分区隔离 | 每个分组只出现一个分区，字段分区等于分组 id |
| secret 字段契约 | `ai.key` / `asr.key` 必须 `type=secret`，默认值为空串 |
| 每组补丁只打包本分区 | 传 effective 时只提交本组改动；`buildSettingsPatch` 只生成当前分组的分区；`dirs.dataRoot` 单独走顶层 `dataRoot`（`path` / `reset` + `migrate`），不混入 `dirs`；空 secret 整键省略 |
| 密钥留空 / 更新 | 留空 → 补丁中无 `key` 字段（保留）；非空 → 写入新值 |
| 掩码与递归脱敏 | `maskedDisplay` 默认固定圆点、空值不显示；`redactSettings` 覆盖嵌套 `key/secret/token/password` |

### B. TS 设置服务单源 / 写回（8 条）

| 用例 | 断言 |
|---|---|
| `settings:get` | fake runner 调用一次，argv `settings get --json`；Python 回传明文 key 被丢弃，只回 `configured + 掩码` |
| patch 保留 | 只改 `ai.baseUrl` → stdin 无 `secret` / `key` / `clearSecret`；argv 无密钥；`changed=['ai.baseUrl']` |
| patch 更新（契约字段） | 新密钥按 `ai.secret` 只进 stdin；argv 无明文；返回值无明文；`changed` 含 `ai.key` |
| patch 旧 key 别名 | 界面遗留 `ai.key` 被映射为 `ai.secret`，stdin 不出现原样 `key` |
| patch 清除 | `{ai:{clearSecret:true}}` 经 stdin 写入；不发送 `secret` 值；快照 `configured=false`、`masked=''` |
| AI / ASR / dirs 单源 | 一次 patch 只调用一次 runner；stdin 同时含 `ai/asr/dirs` 三区；无第二条写回 |
| 非法补丁本地拒绝 | 空补丁 / 未知分区 / 未知字段 → `empty-patch` / `invalid-patch`，runner 调用 0 次 |
| `settings:test` | `--target ai` + 草稿 `ai.secret` 走 stdin；fake runner 返回 `passed=true`，不发起真实网络请求 |

> `dirs.dataRoot` 的 `path` / `reset` / `migrate` 断言并入 A 的“每组补丁”用例：它是顶层 `dataRoot`，不是 `dirs` 分区字段，避免测试误把数据根当普通目录写回。

### C. 源码路由 / 兼容层（5 条）

| 用例 | 断言 |
|---|---|
| 设置积木不直连 | `features/settings` 下无 `.configSet(`、无 `ipcRenderer`、无 `writeFile*` |
| 无第二配置源 | 生产 `src`（排除 `*.test.ts` / `*.spec.ts`）不出现 `ai_config.json` |
| 新服务不写文件 | `services/settings.ts` 无 `writeFile*`、无 `ai_config.json`、不引用旧 `getConfig/updateConfig` |
| 旧 config 兼容层 | `config:get/set` 仍由 `features/config.ts` 独占；不接手 settings 通道 |
| 网络默认 mock | `settings.ts` / `python-cli.ts` 无 `fetch`、无 `http(s).request`、无 `node:http(s)` 引用 |

## 密钥安全矩阵（6 通道）

| 通道 | 构造 | 断言 |
|---|---|---|
| argv | fake runner 记录 `request.args` | 不含任何密钥；密钥只在 stdin |
| stdin | 更新补丁 | 明文只出现在 stdin，作为设计允许的唯一传输通道 |
| stdout / 返回值 | Python 信封故意回传明文 key | `get` / `patch` 返回值仅 `configured + 掩码`，JSON 无明文 |
| stderr | fake runner `code=3`，stderr 带明文 | `result.error` 与整个失败返回值均无明文 |
| 异常 | 临时 Node 子进程以 `exit 1` 把明文写 stderr | `PythonCliError` 的 detail 已被 `redact`，失败返回值无明文 |
| 日志 | patch 调用期间替换 `console.*` 收集输出 | 收集日志无明文；服务未打印密钥 |

负向对照：同一检测器对 6 个伪造泄漏字符串逐一 `throw`，证明“构造泄漏时断言会失败”，不是只做正向通过。

## IPC 12 + 4 矩阵（10 条）

### 旧 12 通道（逐字固化，单独断言）

`config:get`、`config:set`、`ffmpeg:check`、`calib:modes`、`subtitle:pickVideos`、`subtitle:probe`、`subtitle:pickSrt`、`subtitle:saveSrt`、`subtitle:writeSrt`、`calib:run`、`translate:run`、`transcribe:run`

- 契约常量、`FEATURE_IPC_CHANNELS` 旧 6 功能归属、`PRELOAD_INVOKE_CHANNELS` 旧方法三重一致；
- 旧 6 功能挂载后恰好 12 个处理器，settings 4 不得覆盖旧 12；
- 旧功能不注册 settings 通道。

### 新增 settings 4 通道（独立断言，不替代旧 12）

`settings:get`、`settings:patch`、`settings:test`、`settings:pickDirectory`

- `FEATURE_IPC_CHANNELS.settings` 恰好 4 个；`IPC_CHANNELS` 常量与 preload 方法逐项一致；
- 7 个功能合计注册 16 个通道；
- `settings:get/patch/test` 各走自己的 fake 服务，互不替代；
- `pickDirectory` 只调用目录选择，不触发 get / patch / test。

### 窗口 4 通道（附加覆盖）

`win:minimize`、`win:toggle-maximize`、`win:close`、`win:maximized`

- 仍为契约外独立平面，不进入 16 通道、不归属任何功能；
- 主进程 3 个 `ipcMain.on` + 1 个 `win:maximized` 推送，preload 4 个方法。

## Electron 设置页冒烟

- `app.setPath('userData', <temp>)` 在加载主进程前执行；`config.json` 只写入临时目录；
- 临时 Node 假 CLI 返回设置快照，不启动 Python / 不请求 AI / ASR；
- 结果：9 张设置卡、2 个密码框、`settings:get` 成功、`config:get` / `config:set` 均成功；
- 冒烟内断言真实 `%APPDATA%\视频工具箱` 的 mtime/size 未变化，输出“真实配置目录未被触碰: yes”。

## 门禁自测与负向夹具

| 夹具 | 期望 | 结果 |
|---|---|---|
| `good` | 无规则 | PASS |
| 8 个既有夹具 | 各自对应 1 条规则 | 8/8 PASS |
| `settings-dual-write` | 触发 `settings-dual-write` | PASS（故意直连 `configSet` + 写 `ai_config.json`，门禁失败；单独扫描 4 条 / 退出 1） |
| `settings-secret-leak` | 触发 `settings-secret-leak` | PASS（故意把 `values.ai.key` 写进 console/stdout/stderr/argv/异常，门禁失败；单独扫描 5 条 / 退出 1） |

合计 `SELF-TEST PASSED`，10/10。单独扫描证据（本轮复跑）：`logs/fixture-dual-write-scan-20261127-164827.json`、`logs/fixture-secret-leak-scan-20261127-164827.json`；自测汇总：`logs/test-blocks-self.log`。

## 验收对照

| 验收项 | 证据 | 结果 |
|---|---|---|
| `test:settings` 覆盖保留 / 更新 / 清除密钥与配置单源路由 | 26/26：`patch 保留`、`patch 更新`、`patch 清除`、`AI/ASR/dirs 单源写回`、`非法补丁本地拒绝` | PASS |
| `test:ipc` 覆盖旧 12 通道与新增 4 通道，且不互相替代断言 | 10/10：旧 12 单独三重一致、旧 6 功能恰好 12 个；settings 4 单独四重一致、7 功能合计 16 个；两套集合互斥 | PASS |
| `test:blocks:self` 8/8 或更多夹具全部通过 | 10/10：8 个既有 + 2 个新增，`SELF-TEST PASSED`，exit 0 | PASS |
| 故意构造双写 / 密钥泄漏夹具时测试必须失败 | 双写夹具单扫 4 条 / exit 1；泄漏夹具单扫 5 条 / exit 1；均只触发目标规则 | PASS |
| 未运行真实 AI / ASR 请求，未改真实配置 | 设置测试只注入 fake runner；网络断言禁止 `fetch` / `http(s).request`；Electron 冒烟 `userData` 指向 `%TEMP%` 并输出“真实配置目录未被触碰: yes” | PASS |

### 改动边界

- 本轮只新增/修改：`package.json`（新增 scripts）、`tools/settings/*`、`tools/electron_settings_smoke.js`、`tools/gates/fixtures/settings-*`、`docs/round2/*`。
- 未修改 `src` 业务源码、Python 源码、既有测试断言。
- 未为过门禁扩大白名单；新增两条规则只扫描设置相关路径，既有 7 条规则语义未改。

## 已知缺口（本轮不修业务）

> 后续：第二轮设置集成已补上缺口 1 的 UI 清除入口，并新增启动自动发现、config 所有权守卫、真实 Python/Electron 测试与 settings 拔插；以 `round2-settings-integration-report.md` 为准。

1. **设置页没有显式“清除密钥”入口**：服务层已支持 `clearSecret:true`（测试覆盖），但 `buildSettingsPatch` 把空串当作“保留旧值整键省略”，页面只有“留空=保留”，没有“清除”按钮。测试锁定服务契约，不宣称 UI 清除已完成。**（已修复：设置页新增「清除已保存密钥 / 撤销清除」按钮）**
2. **旧窗口 4 通道仍是契约外裸 IPC**：门禁仍报 8 条（主进程 + preload 各 4），属既有技术债，未为过门禁扩白名单。
3. **字幕页仍直连 `window.api / window.filePath`**：门禁 13 条，既有技术债，未在本轮迁移。
4. **Electron 冒烟不在 `test:settings` 内**：避免单元测试依赖构建/图形环境；单独用 `test:settings:electron` 执行。

## 未触碰证明

- 工程根 `config.local.json`、`ai_config.json` 均不存在；
- 真实 `%APPDATA%\视频工具箱` 未被冒烟修改（脚本内 mtime/size 断言；该目录当前不存在）；
- Python 工程 `data\ai_config.json` 在本轮复跑（16:46–16:50）前后 SHA256 与 mtime 不变，证据见 `logs/real-config-untouched-check.log`；其当前 mtime 为 `2026-11-27T16:43:25`，早于本轮复跑，来源不在本轮测试命令窗口内，故不把该时间点计入本轮写入；
- 所有设置读写走 fake runner / 临时 Node 假 CLI；无真实 AI / ASR 请求。
