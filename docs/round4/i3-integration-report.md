# I3 集成报告：Python 字幕单栈与 TS 第二实现安全退役

- 日期：2026-11-28
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`
- 输入：R4-00a、R4-01～R4-05 全部产物、冲突与未完成项
- 一句话结论：**20 业务通道 + 4 窗口通道接线完整，字幕生产只运行 Python 引擎；TS 第二引擎已删除；设置 4 组 / 21 字段 / 10 卡；门禁 0/0；subtitle 与 home 均完成真实工程目录拔插并恢复。** 但真实供应商、安装包、原生 GUI 仍未验，**不宣布整个迁移项目完成**。

## 1. 交付判定

| 验收项 | 结果 | 证据 |
|---|---|---|
| typecheck / build | **PASS** | `npm run typecheck`；`npm run build`（main 128.14 kB / preload 5.16 kB / renderer 114 modules） |
| settings / IPC / status-info / home | **PASS** | 46/46、12/12、10/10、4/4（`logs/i3-quick.log`） |
| settings 全变体 | **PASS** | `settings:python` 1/1；`settings:electron` cards=10 / passwords=2；`settings:real` 真实 Python + 临时数据根；`settings:plug` 7→6→7、10 卡不回归（`logs/i3-settings-variants.log`） |
| status / info Electron | **PASS** | `STATUS REAL ELECTRON PASS`：Python 19/19 模块在位，statusGet / infoProbe 真实链路 |
| 新 calib / smoke / ui / subtitle | **PASS** | calib 16/16；contract 7/7；subtitle python 8/8；SMOKE PASS；UI SMOKE PASS；SUBTITLE ELECTRON IPC PASS |
| 生产证据来自 Python | **PASS** | smoke 不注入 `VT_SUBTITLE_SERVICE_ENTRY`，走默认生产入口解析，仍 108 changes / byteEqual=true |
| 本地 mock 翻译 / ASR / 机械校准 / soft-burn-mkv | **PASS** | `test:subtitle:python` 1–5/8：108 改动零写入、DeepLx、DeepL、Whisper mock、真 ffmpeg 三容器 |
| subtitle 真实拔插 | **PASS** | 7 导航 / 5 段 → 6 导航 / 0 段（设置仍 10 卡）→ 7 导航 / 5 段 |
| home 真实拔插 | **PASS** | 7 导航 / 6 快捷 → 6 导航 / 无首页 / 默认回 download → 7 导航 |
| renderer 无保存密钥明文 | **PASS** | 设置 46/46；electron 检查 `settingsPasswords=2`；`config:get` 三密钥空串 |
| 主进程无 TS 字幕引擎依赖 | **PASS** | 五服务文件 + `calib-terms.json` 不存在；contract 静态断言；gate 0 |
| 设置 4 组 / 21 字段 / 10 卡 | **PASS** | `settings-contract` schema 4 组 / 21 字段；electron 检查 `settingsCards=10` |
| calib / AI / ASR / dirs 单源写回 | **PASS** | `settings:patch` 一次 runner；`config:set` 拒写四分区；calib 迁移不覆盖 |
| 门禁 0/0、未扩白名单 | **PASS** | 13 rules、16 fixtures、0 violations、0 files；仅收紧 `subtitle-engine-bypass` 与窗口契约识别 |

## 2. 冲突与未完成项裁决（I3 补齐）

| 冲突 | 处理 |
|---|---|
| R4-05 文档称有 `src/shared/window-contract.ts`，但树里缺失 | I3 新建：3 个 send + 1 个 event 常量；main/preload 改为只引用常量；门禁 `window-contract` 改为优先读取契约文件，并新增「main/preload 不得出现 win: 字面量」检查 |
| 旧 `ipc-contract` 测试按 main/preload 字面量统计窗口通道 | 改为从 `WINDOW_CONTRACT` 取 4 通道，main/preload 统计常量调用（3 + 1）；`test:ipc` 恢复 12/12 |
| R4-OPEN-01 称默认入口 `src/subtitle_service.py` 缺失 | **实际已在适配层修正**：`subtitle-python.ts` 默认 `src/features/_subtitle_cli.py`；smoke 显式 `delete VT_SUBTITLE_SERVICE_ENTRY` 后仍通过，证明生产默认入口可用。旧 baseline 文档的该条已过时 |
| `home-contract` 仍断言 4 个 legacy 页面 | subtitle 已迁积木，改为 3 个（download / edit / pipeline）；`test:home` 恢复 4/4 |
| `calib-settings-migration.md` §4.4 marker 示例与实现 schema 不同 | 采用已实现、已被测试固化的 schema：`version: 1` / `status: "completed"`；回写文档 |
| 文档仍称 `test:calib:legacy` 保留、旧引擎未删 | 按 I3 退役：脚本、测试、引擎、术语表全部删除；文档改为「已退役」 |

## 3. 20 通道与窗口平面

- 逐项明细见 `docs/round4/20-channel-matrix.md`（20 行，不按总数替代）。
- 归属：config 2、ffmpeg 1、subtitle 5、calib 2、translate 1、transcribe 1、compose 1、settings 4、status 1、info 1、dialog 1。
- compose 独立 5 条：mkv 透传、扩展名/容器不一致拒绝、失败信封保留 partialOutput、独立音轨 `merge_pair`、超时不当成功；另有 `test:subtitle:python` 真 ffmpeg soft/burn/mkv。
- 窗口平面 4 个通道独立计数：3 个 send + 1 个 event；字面量只在 `shared/window-contract.ts`。
- 字幕 5 个 IO 通道与 2 个原生对话框通道：契约、preload 白名单、处理器归属通过；**原生文件对话框的点击未自动验**，不虚报为运行时通过。

## 4. 生产证据（Python）

| 证据 | 数值 |
|---|---|
| `test:calib` | 16/16；4 个格式夹具 + 10 个旧模式键逐字节一致；机械校准 `108` 改动 |
| `test:smoke` | `ffmpegOk=true`、`modeCount=12`、`calibOk=true`、`changes=108`、`byteEqual=true`（12786 bytes） |
| `test:subtitle:electron` | `apiKeyCount=22`、`missing=[]`、`statsChanges=108`、`calibChanges=108`、`byteEqual=true`、`logCount=17` |
| `test:subtitle:python` | 108 改动零写入；DeepLx/DeepL 本地 mock；Whisper 127.0.0.1 mock；soft/burn/mkv 真 ffmpeg；AI 原子替换；超时/进程树/大响应 |
| 入口 | 默认 `src/features/_subtitle_cli.py`；smoke 不注入 `VT_SUBTITLE_SERVICE_ENTRY` |

> `108` 是 Python `rows.length` 权威口径；旧 TS/旧 CLI 的 `111` 已不用于生产验收。

## 5. TS 第二引擎退役

详见 `docs/round4/ts-engine-retirement-i3.md`。

删除前最后一次生产引用是 `features/calib.ts` 的 `uiModes()` → `calib-data.ts`：先把 12 项展示目录迁到 `shared/calib-modes.ts`，改完 handler 并 typecheck 通过后，才删除 `calib-data.ts` 与 `calib-terms.json`。其余四文件删除前生产引用为 0。

已删除：`calibrate.ts`、`calib-ai.ts`、`calib-data.ts`、`translate.ts`、`transcribe.ts`、`src/main/data/calib-terms.json`（108,743 bytes）；已移除 `copyCalibTerms` 构建插件、`test:calib:legacy`、9 个旧测试/生成脚本、`py_*` 旧期望夹具。

## 6. 配置所有权与迁移

详见 `docs/round4/config-ownership-i3.md`；契约细节见 `docs/round4/calib-settings-migration.md`（已按实现更新 marker）。

- AI / ASR / dirs / calib 的唯一真源：Python `<dataRoot>/data/ai_config.json`。
- 唯一写回：`settings:patch`；`config:set` 对四分区返回 `settings-owned-section`。
- calib 迁移：只补缺键，Python 已有值（含 `""` / `false` / `0`）一律跳过；非法源整批拒绝；目标写失败/marker 失败均不落 marker，可重试；重试幂等。
- 旧 `config.calib` 保留为历史快照，不清空、不覆盖、不再运行期读取。

### 必须单列的行为变化

1. **config 密钥值**：`config:get` 的 `ai.key` / `asr.key` / `translate.deeplKey` 由明文变为空串；`config:set` 保存非空 DeepL Key 会抛 `secret-not-writable`；DeepL Key 改为「仅本次运行」草稿（stdin，不落盘）。
2. **ASR per-run 覆盖退役**：`transcribe:run` 只接受 `language`；`mode/baseUrl/key/model/prompt/protocol/smartSplit/wordTimestamps/localModel/localModelDir` 全部 `override-ignored` 并记 warn 日志，不再生效。
3. calib AI 六旋钮运行期只读 Python；旧 `config.calib` 仅迁移一次。
4. 机械校准生产口径 111 → 108。
5. 翻译失败不写 `ERROR`，保留原文、`translated=null`，预览报错误计数。
6. 字幕服务 stdout 上限 32 MiB（不复用旧服务 128 KiB）。

因此：**12 个旧通道的签名/方法名/顺序不变，但不能宣称所有旧行为完全不变。**

## 7. 真实拔插证据

真实工程目录（不是临时副本）直接 `Move-Item` 移出 → `npm run build` → Electron 检查 → 移回 → 重建 → 复检。

### subtitle

`docs/round4/logs/i3-real-plug-subtitle.log`

```text
有 subtitle：navCount=7, subtitlePanes=5, settingsCards=10
移出：navCount=6, quickPages 无 subtitle, subtitlePanes=0, settingsCards=10
恢复：navCount=7, subtitlePanes=5
REAL SUBTITLE PLUG PASS
```

### home

`docs/round4/logs/i3-real-plug-home.log`

```text
有 home：navCount=7, homePresent=true, quickCount=6
移出：navCount=6, homePresent=false, startupId=page-download
恢复：navCount=7, homePresent=true, quickCount=6
REAL HOME PLUG PASS
```

另有临时副本自动拔插：`test:subtitle:plug`、`test:home:plug`、`test:settings:plug` 均 PASS（settings 7 导航 / 10 卡 → 6 导航 / 0 卡 → 7 导航 / 10 卡）；真实工程与副本结论一致。

## 8. 门禁基线

| 项 | 值 |
|---|---|
| 规则数 | 13 |
| 自测夹具 | 16/16 PASS |
| 全库扫描 | `violations=0`、`files=0`、`totals 0/0` |
| 白名单 | 未新增；`subtitle-engine-bypass` 反而收紧到 `calib-data` / `calib-terms` / 旧函数名 |
| 窗口契约 | `window-contract` 优先读 `shared/window-contract.ts`；main/preload 手写 `win:` 字面量即失败 |

日志：`docs/round4/logs/i3-gates.log`。

## 9. 未验项（继续开放）

1. **真实供应商**：Bing / Google / DeepL 官方 / DeepLx 远端 / 真实 AI 模型 / 真实 Whisper 服务均未请求；本轮只有本地 mock，不代表供应商可用。
2. **安装包 / 打包产物**：Python 根目录、`tools/python/python.exe`、`src/features/_subtitle_cli.py` 在安装包中的落位未验证；打包后默认入口解析未验。
3. **原生 GUI**：文件选择/保存对话框、窗口最大化/还原/关闭的鼠标点击未自动验。
4. **真实设置写入 / 真实数据迁移**：按边界未执行；生产 `config.json` / `ai_config.json` 未被本任务改动。
5. **跨平台**：仅 Windows 11 PowerShell 7 环境；macOS/Linux 未验。
6. **设置页 10 卡**：electron 检查 10 卡与 2 个密码框；真实逐卡交互（测试连接、目录选择）未点。

## 10. 下一轮建议

1. **真实供应商隔离验收**：用一次性凭据 + 独立数据根，分别跑 DeepL 官方、Bing、真实 Whisper、真实 AI 校准；每项单独记录，不用 mock 结果代替。
2. **打包与安装包**：验证 `electron-builder`/安装后 Python 根发现、入口路径、dataRoot 可写；把「默认入口探测」做成安装后 smoke。
3. **原生 GUI 自动化**：补窗口 3 按钮 + 字幕 2 个文件对话框 + 设置目录选择的真实点击；失败时保留截图与日志。
4. **模式目录防漂移**：为 `shared/calib-modes.ts` 增加与 Python `MODE_REGISTRY` 的只读一致性检查（或下一轮改为 Python 只读 `modes` 操作），避免 12 项展示目录与执行语义脱节。
5. **清理历史文档口径**：round2/round3 报告仍按当时事实记录旧引擎，可加「已被 I3 取代」索引；不要改写历史数据，只加指针。

## 11. 复跑命令

```powershell
cd 'D:\Agent Work\软件开发\视频工具箱-TypeScript'
npm run typecheck
npm run build
npm run test:settings
npm run test:ipc
npm run test:status-info
npm run test:home
npm run test:subtitle:contract
npm run test:calib
npm run test:subtitle:python
npm run test:smoke
npm run test:ui
npm run test:subtitle:electron
npm run test:subtitle:plug
npm run test:home:plug
npm run test:blocks:self
npm run test:blocks:scan
```
