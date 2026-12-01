# C-0 冻结报告：实时字幕 + 悬浮窗（I7）盘点 / ADR / Schema 自检

- 日期：2026-11-30；轮次：Round9 冻结包。
- 边界：本包只写 `docs/round9/` 文档与 logs、`contracts/live-service.schema.json`（新建）；未改任何 `.py / .ts / .tsx` 与既有 `.json`；未 `npm run build`、未装包、未联网、未动生产 `data/`。
- 关联交付：`docs/round9/live-inventory.md`、`docs/round9/live-adr.md`、`contracts/live-service.schema.json`。

## 1. 交付清单

| # | 交付物（绝对路径） | 行数 / 规模 | 说明 |
|---|---|---:|---|
| A | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\live-inventory.md` | 125 行 | 77 条盘点，逐条 `文件:行号` 证据、TS 落点、parity 口径、可验证性档位 |
| B | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\live-adr.md` | 626 行 | D-1…D-7 裁决（四段式）+ 裁决修正 5 条 + 附录 A TS 接口冻结 |
| C | `D:\Agent Work\软件开发\视频工具箱-TypeScript\contracts\live-service.schema.json` | 795 行 | daemon 线协议：三类信封、7 op、7 事件 kind、Cue、12 段 config、status、10 错误码、22 个合法示例 |
| D | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\c-0-report.md` | 本文件 | 数字汇总、自检命令与输出、缺口清单、零改动证据 |

日志（`docs/round9/logs/`）：`c-0-selfcheck.json`（56 项断言明细）、`c-0-schema-check.log`（Python 复核）、`c-0-fingerprint-compare.json` + `c-0-fingerprint.log`（基线指纹比对）、`c-0-breakdown.json`（分组可验证性）；前置阶段留存基线：`baseline-before.json`、`env-probe.json`、`base-*.log/json`（本包未改动）。

## 2. 数字汇总（口径写明，第三方可复算）

### 2.1 盘点条目

| 口径 | 数字 |
|---|---:|
| 总条目数 | **77** |
| 页面控件 / 交互（L-01…L-34） | 34 |
| 悬浮窗行为（O-01…O-20） | 20 |
| 服务方法 / 音源工厂（S-01…S-16） | 16 |
| 事件 kind（E-01…E-07） | 7 |
| ID 去重后唯一数 | 77（无重复） |
| 「其他」兜底行 | 0 |

可验证性档位（口径：取盘点行最后一列的**行首档位**；括号内为部分可验说明，不改判主档位）：

| 档位 | 总数 | L 页面 | O 悬浮窗 | S 服务 | E 事件 |
|---|---:|---:|---:|---:|---:|
| 可 | 55 | 29 | 12 | 9 | 5 |
| 需真机 | 15 | 3 | 8 | 3 | 1 |
| 不可 | 7 | 2 | 0 | 4 | 1 |

- **覆盖缺口数：22**（口径：需真机 15 + 不可 7；本机冻结环境无法端到端复核的行为条数）。
- 缺口不等于未覆盖：22 条均在盘点表内有行、有 parity 口径与降级语义；缺口是验证环境限制，不是契约遗漏。

### 2.2 ADR

| 口径 | 数字 |
|---|---:|
| 裁决条数（D-1…D-7） | **7** |
| 每条四段式（裁决 / 理由 / 与 Qt 的偏差 / 验收点） | 7/7 齐全 |
| 裁决修正条目（R-1…R-5） | **5** |
| 附录 A 冻结类型 | LiveApi、LiveCue、LiveStatus、LiveStats、LiveSourceKind、LiveLogEntry、OverlayApi、OverlayState、LiveCommandAction、LiveCommandResult 等 10 个以上 |

### 2.3 Schema

| 口径 | 数字 / 取值 |
|---|---:|
| 顶层结构 | `type: object` + `oneOf` 三信封（Request / Response / Event）；根级无 `properties` |
| `$defs` 定义条目数（**定义计数口径：`$defs` 对象键数**） | **54** |
| 冻结 op（`Op.enum`） | 7：`live.start / live.stop / live.status / live.config.get / live.config.set / live.switchSource / live.quit` |
| 事件 kind（`EventKind.enum`） | 7：`started / cues / error / drop / config / source_switched / stopped` |
| config 段（`ConfigSnapshot.properties` 键数） | **12**：engine / audio / queue / source / backend / asr / translate / calib / state / sinks / srt / ui |
| 错误码（`LiveErrorCode.enum`） | **10**：invalid-request / invalid-source / invalid-device / wav-not-found / asr-unavailable / backend-unavailable / engine-error / already-running / timeout / internal |
| 合法示例（根 `examples` 数组） | **22**：7 请求帧 + 7 成功响应 + 1 错误响应 + 7 事件帧 |
| 每 op 至少一个请求示例 | 7/7 |
| 每事件 kind 至少一个事件示例 | 7/7 |

## 3. 自检结果（命令 + 输出，逐项）

### 3.1 Schema JSON 可解析（Node）

命令：

```powershell
node -e "JSON.parse(require('fs').readFileSync('D:\\Agent Work\\软件开发\\视频工具箱-TypeScript\\contracts\\live-service.schema.json','utf8')); console.log('JSON.parse OK')"
```

结果：exit 0，`JSON.parse OK`（纳入 `c-0-selfcheck.json` 断言 `schema-json-parse = ok`）。

### 3.2 Schema 结构复核（Python `json.load`）

命令（脚本 `%TEMP%\live-c0-schema.py`，输出留存 `logs/c-0-schema-check.log`）：

```powershell
python "C:\Users\LENOVO\AppData\Local\Temp\live-c0-schema.py"
```

实测输出：

```text
python json.load OK
defs= 54
examples= 22
ops= 7 ['live.start', 'live.stop', 'live.status', 'live.config.get', 'live.config.set', 'live.switchSource', 'live.quit']
kinds= 7 ['started', 'cues', 'error', 'drop', 'config', 'source_switched', 'stopped']
sections= 12
errorCodes= 10
example coverage: 7/7 ops, 7 /7 event kinds
```

### 3.3 盘点 / ADR / 附录结构断言（Node）

命令（脚本 `%TEMP%\live-c0-check.cjs`，明细 `logs/c-0-selfcheck.json`）：

```powershell
node "C:\Users\LENOVO\AppData\Local\Temp\live-c0-check.cjs"
```

实测汇总（`pass: true`，56 项断言全部 ok，`failed: []`）：

| 断言组 | 结果 | 关键数字 |
|---|---|---|
| `schema-json-parse` | ok | — |
| `schema-op-count-7` | ok | 7 op |
| `schema-event-kinds-7` | ok | 7 kind |
| `schema-config-sections-12` | ok | 12 段 |
| `example-request-<op>` ×7 | ok | 7/7 op 有请求示例 |
| `example-success-response-per-op` | ok | ok=7 |
| `example-error-response-present` | ok | err=1 |
| `example-event-<kind>` ×7 | ok | 7/7 kind 有事件示例 |
| `inventory-rows-77` | ok | L34 / O20 / S16 / E7 |
| `inventory-ids-unique` | ok | 77 ids / 77 unique |
| `inventory-no-other-row` | ok | 无「其他」兜底行 |
| `inventory-verifiability-covers-all` | ok | 55+15+7 = 77 |
| `adr-decisions-7` | ok | D-1…D-7 |
| `adr-section-<裁决/理由/偏差/验收点>` ×4 | ok | 各 7 处 |
| `adr-corrections-present` | ok | 5 条修正 |
| `appendix-type-*` ×10 | ok | 附录类型齐全 |
| `appendix-symbol-*` ×7 | ok | 通道 / preload 形状齐全 |
| `d1-enforcement-*` ×6 | ok | 六处执法点全部写入 ADR |

### 3.4 分组可验证性

命令（`%TEMP%\live-c0-breakdown.cjs` → `logs/c-0-breakdown.json`）：

```text
L:  可29 / 需真机3 / 不可2
O:  可12 / 需真机8 / 不可0
S:  可9  / 需真机3 / 不可4
E:  可5  / 需真机1 / 不可1
合计: 可55 / 需真机15 / 不可7（=77）
```

### 3.5 基线指纹比对（零写入证据）

命令（脚本 `%TEMP%\live-c0-fingerprint.py` → `logs/c-0-fingerprint-compare.json` + `c-0-fingerprint.log`）：

```text
total= 55 unchanged= 55 changed= 0 missing= 0 pass= True
```

- 比对口径：`baseline-before.json` 清单内 55 个文件，逐个重算 sha256 + size，与基线逐位比对。
- 另扫描 TS `src/`、Python `src/`、`tools/`、`package.json` 在基线时刻（10:45）之后被修改的产品文件：**0 个**；生产 `data/` 目录同期被修改文件：**0 个**。

## 4. 覆盖缺口清单（22 条，降级语义）

### 4.1 不可（7 条）——外网 ASR / 缺失引擎 / 真实采集链路

| ID | 行为 | 本机限制 | 诚实降级语义 |
|---|---|---|---|
| L-08 | 开始按钮真实启动 | 采集依赖 soundcard；后端依赖外网 / 缺失引擎 | 启动前置校验失败落到错误信封；缺依赖提示；不置 running 假态 |
| L-21 | 启动流程 start_live | 同上 | 采集 / 设备占用 / 引擎缺失 → `asr-unavailable` / `backend-unavailable` / `engine-error`；服务回滚到可重试停止态 |
| S-02 | `service.start` | 采集线程 + 后端不可用 | 启动失败不留「running 但无采集线程」假态；响应带错误码 |
| S-03 | `_start_source` 源装配 | loopback/mic 依赖 soundcard | 未知 / 不可用源 → `invalid-source`；wav 夹具分支可验 |
| S-06 | 采集循环 `_capture_loop` | 无真实音频输入 | 采集中断必须出 `error` + `stopped`；音源结束走排空收口 |
| S-08 | 段处理 `_handle` | 后端调用不可达 | 失败不中断循环；错误带 seq；异常分支夹具可触发 |
| E-02 | `cues` 事件真实字幕 | 无后端产出 | 信封形状静态校验；本机不伪造字幕帧 |

### 4.2 需真机（15 条）——声卡枚举 / 置顶窗物理交互 / 跨屏定位

| ID | 行为 | 所需真机条件 |
|---|---|---|
| L-02 | 设备下拉枚举填充 | 装有 soundcard 与真实音频设备的 Windows 机器（失败占位行本机可验） |
| L-03 | 刷新设备按钮 | 同上 |
| L-19 | 设备枚举 `refresh_devices` | 同上 |
| O-08 | 宽度自适应 `_fit` | 多显示器 / 光标所在屏（公式可单测） |
| O-11 | 回到底部 `move_to_bottom` | 跨屏定位（公式可单测） |
| O-13 | 穿透应用 `_apply_click_through` | 穿透后桌面交互实测（标志语义可静态审查） |
| O-14 | 拖拽按下 | 置顶透明窗鼠标交互 |
| O-15 | 拖拽移动 | 同上 |
| O-16 | 拖拽释放 | 同上 |
| O-17 | 滚轮调字号 | 滚轮事件（钳制公式可单测） |
| O-18 | 右键菜单 | 非穿透态菜单呼出 |
| S-04 | 运行中切源 `switch_source` | 真实采集运行态（离线配置分支可验） |
| S-15 | 音源工厂 `build_source` | loopback/mic 分支（wav 分支可夹具验） |
| S-16 | 设备枚举 `list_devices` | soundcard 可用环境（缺失时落降级占位） |
| E-07 | `source_switched` 事件 | 运行中切源（离线配置分支可验） |

## 5. 与既有裁决冲突的事实（裁决修正汇总）

详见 `live-adr.md` §3；本包**未改 Python 源**，以下均以源码为准回写裁决：

| 编号 | 冲突点 | 源码事实 | 处置 |
|---|---|---|---|
| R-1 | 既定事件枚举漏列 `stopped` | `service.py:250,285` 推送 `stopped`；`page.py:328-329` 显式处理 | schema / 附录 A 枚举补 `stopped` |
| R-2 | history 连接符写作「 · 」 | `overlay.py:112` 实际 `"  ·  "` | 逐字改为两空格 + 中点 + 两空格 |
| R-6 | history「取最近 2 条」 | `overlay.py:110` 跳过最新 1 条后取 `history_lines`(2) 条 | 修正为「排除最新终版后取最近 2 条」 |
| R-7 | 拖动 bounds 持久化被当作 parity 项 | Qt 不存 x/y，重启回底部；仅存宽高 | 定为 TS 新增能力，不计 Qt parity 缺口 |
| R-8 | `start.params.wav` 无对应服务方法 | 源码 WAV 路径先走 `source.wav` 热更新再启动 | 定为 daemon 便利形，语义等价，不新增服务方法 |

无其他方向性冲突：config 十二段、7 op、字号 / 配色 / 布局数值与源码一致。

## 6. 零改动与保护清单落实

- 本包写入仅限：`docs/round9/` 下 3 份文档 + 4 份 c-0 日志 / JSON、`contracts/live-service.schema.json`（新建）。
- 保护文件（D-7）：`subtitle_editor_core.py`、`features/_media_service.py`、`calib_core/**`、`features/pipeline/pipeline.py`、`features/library/page.py`、`features/library/media_registry.py`，均在 55 文件指纹清单内，`changed=0 / missing=0`。
- 学习库 `subtitle_learned_kb.json`：指纹一致（sha256 `a4323694…`，size 2,224,530）。
- 生产 `data/live_config.json`：指纹一致（sha256 `09b295e8…`，size 2,803）。
- 未执行 `npm run build` / 未装包 / 未联网；测试数据根口径在 ADR D-2 / D-7 冻结为 `%TEMP%`。

## 7. 交接给三个实现包的冻结边界

- **Python 壳包**：按 schema 实现 `_live_daemon.py` / `_live_cli.py`；7 op、事件信封、错误码逐字对齐；不 import Qt；不重写 `features/live/**`。
- **TS 主进程包**：`live-daemon.ts` 守护客户端 + `live-overlay.ts` 置顶窗 + `ipc/features/live.ts` handler；D-1 六处执法点接线；34→35 通道计数。
- **页面 UI 包**：`features/live` 积木；按附录 A 类型逐字实现；三平面订阅；断桥 / 降级如实提示，不 mock。
- 未决项（不阻塞本冻结包）：daemon 冷启动耗时实测、重启预算次数定稿、overlay 持久化文件首启迁移口径，留待实现包首跑后回填。

## 8. 回执口径对照

- 盘点条目数 / 分组 / 可验证性：§2.1、§3.4、`c-0-breakdown.json`。
- ADR 条数 / 修正条数 / 附录类型：§2.2。
- schema 定义数 / op / kind / 段 / 错误码 / 示例：§2.3、`c-0-schema-check.log`。
- 覆盖缺口数与降级语义：§4。
- 自检命令与输出：§3。
- 零改动证据：§3.5、§6、`c-0-fingerprint-compare.json`。
