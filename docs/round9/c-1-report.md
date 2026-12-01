# C-1 报告：Python live 常驻服务壳（无 Qt）

- 轮次：Round9 I7 · D-2（TS 主进程驱动 Python daemon，NDJSON stdio 线协议）
- 证据：`docs/round9/logs/c-1-python-selfcheck.json`（39 项断言全绿，`pass: true`，退出码 0）
- 解释器：捆绑 `tools\python\python.exe`（3.12.10，numpy 2.5.2，soundcard 可导入）；全程未使用 PATH 上的裸 `python`
- 冻结物：`docs/round9/live-adr.md`（D-2 + R-1/R-8）、`contracts/live-service.schema.json`、`docs/round9/live-inventory.md` S/E 段，均未改动

## 1. 交付物（绝对路径）

| # | 路径 | 说明 |
|---|------|------|
| 1 | `D:\Agent Work\软件开发\视频工具箱\src\features\_live_daemon.py` | 常驻 daemon：NDJSON 帧、requestId 关联、事件 seq、单实例锁、prod 配置拒绝、假 ASR 装配、7 op 分发 |
| 2 | `D:\Agent Work\软件开发\视频工具箱\src\features\_live_cli.py` | argparse 入口（daemon 拉起 / 人工调试），薄壳模板照 `_pipeline_cli.py`；已在 `agent_cli.py` 注册为 `live-service` 子命令（与 pipeline/editor/library 同款，不新增 FeatureSpec） |
| 3 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\live\live-python-selfcheck.py` | 可复现自检；机器可读 JSON 落 stdout 与 `--json` 路径，后续可包成 `.test.ts` |
| 4 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\logs\c-1-python-selfcheck.json` | 自检证据（指纹、计数、样例 cue、schema 校验结果） |
| 5 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\c-1-report.md` | 本报告 |

## 2. 复现命令（Windows + PowerShell 7）

```powershell
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" `
  "D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\live\live-python-selfcheck.py" `
  --json "D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\logs\c-1-python-selfcheck.json"
```

- 数据根全部落在 `%TEMP%\vt-live-selfcheck-<随机>\`；`--keep-temp` 可保留临时根排查。
- 隔离 env：`VT_DATA_ROOT` 指临时根、`PYTHONPATH` = netguard 目录 + KB 重定向 shim 目录 + `src`；`VT_NO_SYNC=1`、`VT_NO_CALIB_SYNC=1`；KB / 校准路径经 shim 钉到临时文件。
- 负向启动例（均退出码 3，stderr 一行 explain，不进协议帧）：

```powershell
# 测试旗标 × 生产配置（无 --data-root、无 --allow-prod-config）→ refuse-prod-config
& "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" `
  "D:\Agent Work\软件开发\视频工具箱\src\features\_live_daemon.py" `
  --fake-asr --fixture-wav "<夹具绝对路径>"

# 旗标不成对 → invalid-request；夹具缺失 → wav-not-found
```

## 3. 八项自检数字表

| # | 自检项 | 结果 | 实际数字 / 样例 |
|---|--------|------|----------------|
| 1 | 全链 started → interim + final → stop(drain) → 非 running | ✅ | started×1；interim **1** 条、final **3** 条；cues seq `[1,1,1,2]`（非递减，interim 与所属终版共享段 seq）；stop 后 `running=false`；stopped 事件 reason=`stop` |
| 1a | cue 样例（firstInterim / firstFinal） | ✅ | interim：`main="fixture interim 1", sub="", backend="local", interim=true, t0_ms=0, duration_ms=2000`；final：`main="夹具译文第1段", sub="fixture transcript segment 1", backend="local", degraded=false, interim=false, duration_ms=2600`；main/sub 均有内容 |
| 2 | 回滚：缺失 wav | ✅ | 错误帧 `wav-not-found`（retryable=false）；随后 `status.running=false`；quit 退出码 **0** |
| 2 | 回滚：非法采样率 wav（8kHz/mono/s16le） | ✅ | 错误帧 `invalid-source`，detail=`8000Hz/1ch/16bit: <临时路径>`；`status.running=false`；quit 退出码 **0**；无残留 python 进程 |
| 3 | 热更新白名单 | ✅ | applied=`["calib.mode","audio.gain"]`；rejected=`["ui.not_a_key","source.device"]`（非白名单键 + 类型不符）；`config.get` 回读 `calib.mode=ak`、`audio.gain=9.0` |
| 4 | switchSource：wav→wav（不同文件） | ✅ | 响应 ok，`source_switched` 事件 payload `{source:"wav", device:""}` |
| 4 | switchSource：wav→mic | ✅（见 §5 偏差 B） | 本机 soundcard 可用且存在 2 个麦克风设备，mic 音源装配成功（`source.name="soundcard", kind="mic"`）；错误码映射 `asr-unavailable/backend-unavailable` 分支在位，无设备/缺依赖环境会走该路径 |
| 5 | quit 收口 | ✅ | quit 帧：**31.0 ms** 内退出，码 **0**；stdin EOF：**15.0–32.0 ms** 内退出，码 **0**（时序抖动，两次复测区间） |
| 6 | fake ASR 0 socket | ✅ | netguard attempts 日志行数 **0**；拦截 `socket.socket.connect` / `create_connection` / `getaddrinfo` / `gethostbyname`；未下载模型、未开外网 |
| 7 | 零写入 | ✅ | KB `subtitle_learned_kb.json`：sha256 `a4323694…fe7ad6b7`、size **2224530**、ticks `639315213880634099`，与基线逐位一致；生产 `data\live_config.json`：sha256 `09b295e8…dae354ce4`、size **2803**、ticks `639311829229762274`，一致；临时根之外新增文件 **0**、变更文件 **0** |
| 8 | 无 Qt | ✅ | 独立子进程导入 `features.live.service` 后 `sys.modules` 中 PySide6 / PyQt6 / shiboken6 清单为空；ready 握手帧 `qtModules=[]` |

### 3.1 附加契约校验（jsonschema 4.26.0，schema 2020-12）

| 校验面 | 帧数 | 错误 |
|--------|------|------|
| 信封（Request / Success / Error / Event oneOf） | 49–50（随时序浮动，本次证据 49） | 0 |
| 内嵌 `Status`（router/bus/source/vad/local/cloud/calib/sinks/srt） | 全部 ok 响应 | 0 |
| 内嵌 `ConfigSnapshot`（十二段） | config.get 响应 | 0 |

## 4. 实现口径（对齐冻结物）

- **7 个 op**：`live.start` / `live.stop` / `live.status` / `live.config.get` / `live.config.set` / `live.switchSource` / `live.quit`。
  - 请求 `{requestId, op, params}`；成功 `{requestId, ok:true, result}`；失败 `{requestId, ok:false, error:{code,message,detail,retryable}}`；事件 `{seq, type, payload}`，type ∈ started/cues/error/drop/config/source_switched/stopped（R-1：`stopped` 为源码实有事件）。
  - 信封严格 `additionalProperties:false`：响应帧不带 version/op/status/error-null 等额外字段。
- **参数**：`--data-root`（导入引擎前落 `VT_DATA_ROOT`）、`--live-config`、`--fake-asr`、`--fixture-wav`、`--log`、`--allow-prod-config`。
- **测试旗标校验**：`--fake-asr` 与 `--fixture-wav` 必须成对；只给一个 → 拒绝启动；夹具不存在/非绝对路径 → 拒绝；测试旗标 × 生产配置路径且未豁免 → `refuse-prod-config`（口径对齐 pipeline `--allow-prod-state`）。产品 argv 永不含这两个开关。
- **假 ASR**：不加载引擎、不开 socket；夹具 wav 按 `audio.frame_ms` 切框，走既有 VAD / 分段 / sinks 链路；占位文案经真实 `Cue` 构造产出，不绕过 sinks。
- **R-8 便利形**：`start.params.wav` 先热更新 `source.wav` 再 `start`，未新增服务方法。
- **回滚**：`_start_source` 失败沿用源码回滚到停止态；壳层把异常映射为错误帧，单帧异常不杀 daemon。
- **config.set**：只接受 `HOT_KEYS`，其余进 `rejected`；返回 `{applied, rejected, status}`，并补发 `config` 事件。
- **状态归一**：`router.events` 列表 → 整数；`router.backend` 实现名 → 枚举 `cloud/local/null`；`calib.normalized` → 整数；`sinks` 归一为 `[{name, records}]`；`srt` 归一为 `{path, records}`。
- **收口**：`quit` = stop(drain) + 关线程池 + flush `--log` + 退出码 0；stdin EOF 同样按正常收口退出 0。
- **零写入护栏**：配置文件落在生产 `data\` 且未豁免时，热更新只进内存不落盘（实例级 `save` 占位）；学习库经 shim 重定向到临时文件。

## 5. 与裁决 / schema 的偏差与注意事项（TS 侧必读）

### 5.1 偏差清单

| # | 点 | schema / 裁决口径 | 本壳实际 | 说明 |
|---|----|-------------------|----------|------|
| A | `stop.drain` 缺省值 | schema `StopParams.drain` 描述「缺省 false 立即停止」 | 壳层缺省 **True**（仅 `params.drain === false` 才立即停止），按任务书 `stop(params.drain!==false)` 口径实现 | **TS supervisor 调用 stop 时请显式传 `drain` 布尔值**，不要依赖缺省；若验收要求与 schema 描述一致，可在壳层改回缺省 false（一处改动：`_op_stop` 的 `params.get("drain", True)`） |
| B | mic 不可用预期 | 任务书预期 wav→mic 返回 `asr-unavailable` | 本机 soundcard 可导入且枚举到 2 个麦克风（Intel 智音阵列、ROG Theta），mic 音源装配**成功**；错误映射分支在位：`ImportError/ModuleNotFoundError/RuntimeError` → `asr-unavailable`，其余 → `engine-error` | 无麦克风/无依赖的环境会走错误帧；TS 侧不要把「mic 装配成功」误判为 ASR 就绪——ASR 后端是否可用以 `stats.asr_configured` / `stats.local_configured` / router 状态为准 |
| C | `stopped` 可能连发 | 事件语义上一次停止一帧 | 音源自然结束（WAV 播完）源码内部已推一次 `stopped`，随后显式 `stop` 收口可能再推一次；本轮证据 `stopped` 计数 2 | TS 侧按 `status.running` 去重收口，不要以 `stopped` 帧数判定停止次数 |
| D | 切换竞态（源码既有，非壳层引入） | `switch_source` 期望平滑换源 | 旧音源采集线程退出时 `finally` 会调 `stop(drain=True)`，极端时序下可能把新源一并收口；本轮 wav→wav 响应与 `source_switched` 事件均正常 | 属 `features/live/**` 既有行为，本包未改；TS 侧切换后应以 `live.status` 复核 `running` 与 `source.name` |
| E | 握手/收口控制帧 | schema 三类帧不含控制帧 | 额外发送 `{"event":"ready",...}`（pid/protocol/startupMs/configPath/fakeAsr/qtModules）与 `{"event":"bye", clean}`，与 pipeline daemon 同范式 | schema 校验已跳过这两类帧；TS supervisor 按 pipeline 同款握手处理 |

### 5.2 协议细节提示（与 schema 无出入的实现约定）

- `requestId` 原样回带；未知 op / 非对象 params / 坏 JSON → `invalid-request` 错误帧（坏 JSON 无 requestId 时为 `null`）。
- 错误码枚举：`invalid-request` / `invalid-source` / `invalid-device` / `wav-not-found` / `asr-unavailable` / `backend-unavailable` / `engine-error` / `already-running` / `timeout` / `internal`；仅 `timeout` 标 `retryable=true`，其余 `false`。
- `Cue.backend` 取值 `cloud/local/fallback/null`；`fallback_from` 终版为 `null`，interim 可能为空串 `""`（schema 允许字符串）。
- `config.get.result.config` 为十二段快照（engine/audio/queue/source/backend/asr/translate/calib/state/sinks/srt/ui），占位符 `{app}` / `{data}` 不展开。
- `live.start` 便利形 `params.wav` 必须是绝对路径；壳层启动前预检 16kHz/mono/s16le，不合规直接 `invalid-source`，不会进到采集线程首帧才爆。
- 进程退出码：正常 quit / EOF = 0；启动期单实例冲突 = 2；prod 拒绝 / 旗标不成对 / 夹具缺失 = 3；致命崩溃 = 1（写 `<data-root>\live_daemon.crash.json`）。

## 6. 补丁记录（`features/live/**` 最小改动，仅 1 处）

| 文件 | 改动 | 理由 | 对 Qt 页行为影响 |
|------|------|------|------------------|
| `src\features\live\service.py` `apply_hot_update`（L365） | `except (TypeError, ValueError)` 扩大为 `except (TypeError, ValueError, AttributeError)` | 源码 VAD 运行期属性名 `min_rms` 与配置键 `vad_min_rms` 不一致，热更新任一 `audio.*` 键时 `getattr(self.vad, "vad_min_rms")` 抛 `AttributeError`，原 except 接不住，整帧崩成 `internal`；补接后跳过该字段 | 配置层 `applied` 照常生效；被跳过的 `vad_min_rms` 原本就因属性名不匹配不会落到 VAD 实例，Qt 页行为无变化；其余字段（gain/noise_ratio/silence_ms 等）反射路径不变 |

除上表补丁外，另在 `src\agent_cli.py` 按 pipeline/editor/library 同款方式注册 `live-service` 子命令（仅两行 import + 调用，无业务逻辑）。

未改动冻结清单：`subtitle_editor_core.py`、`features/_media_service.py`、`calib_core/**`、`features/pipeline/pipeline.py`、`features/library/page.py`、`features/library/media_registry.py`；未改任何 TS `.ts/.tsx`；学习库与生产 `data\` 零写入（§3 第 7 项逐位比对）。

## 7. 已知限制（如实记录）

- 本机无 `tools/live_engine`（crispasr / 模型缺失），云端 ASR 需外网且被禁；真实 ASR 路径本机必然不可用，壳层不伪造 ready、不 sleep 假装转写。本轮全链 cue 均来自 `--fake-asr` 夹具后端。
- 假后端同时顶替 local/cloud 装配位，`stats.local` 与 `stats.cloud` 均为夹具统计；`asr_configured=false` 如实反映真实 ASR 未配置。
- 自检 fixture 为正弦波占位文案，仅验证链路结构（Cue 构造、VAD 分段、sinks 写出、事件帧），不代表真实转写质量。
