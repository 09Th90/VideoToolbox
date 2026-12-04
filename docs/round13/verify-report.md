# Round13 独立验收报告

- 验收时间：2026-12-02 14:30–14:55（Asia/Shanghai）
- 目标仓：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 源仓（只读 oracle）：`D:\Agent Work\软件开发\视频工具箱`
- 运行环境：Node 24.22.3（`.tools\node-v24.22.3-win-x64`）、Python 3.13.18、ffmpeg / ffprobe 在 PATH
- 验收方式：独立复跑测试、独立读代码、独立变异验证；未采信任何既有汇报。
- 原始日志目录：`.cache/round13/verify/`（`*-native.log`、`voiceprint-filter.log`、`parity-*.log`、`ipc-*.log`、`mutation-*.log`、`git-status-*.txt`）。

---

## 1. 复跑结果表（全部来自本次本人运行）

| # | 套件 | 命令 | tests | pass | fail | 退出码 | 日志 |
|---|------|------|------:|-----:|-----:|-------:|------|
| 1 | 合并原生化（core + native） | `node --import tsx --test tools/merge/merge-core.test.ts tools/merge/merge-native.test.ts` | 17 | 17 | 0 | 0 | `merge-native.log` |
| 2 | 切片原生化（core + native） | `node --import tsx --test tools/split/split-core.test.ts tools/split/split-native.test.ts` | 24 | 24 | 0 | 0 | `split-native.log` |
| 3 | 视频库原生化（core + native） | `node --import tsx --test tools/library-native/library-core.test.ts tools/library-native/library-native.test.ts` | 16 | 16 | 0 | 0 | `library-native.log` |
| 4 | 声纹筛选执行链（decide/run/real/chain） | `node --import tsx --test tools/voiceprint/filter-decide.test.ts tools/voiceprint/filter-run.test.ts tools/voiceprint/filter-real.test.ts tools/subtitle/voiceprint-chain.test.ts` | 22 | 22 | 0 | 0 | `voiceprint-filter.log` |
| 5 | 合并 parity 差分 | `node tools/parity/merge-parity.mjs` | — | — | 0 差异 | 0 | `parity-merge.log` |
| 6 | 切片 parity 差分 | `node tools/parity/split-parity.mjs` | — | — | 0 差异 | 0 | `parity-split.log` |
| 7 | 视频库 parity 差分 | `node tools/parity/library-parity.mjs` | — | — | 0 差异 | 0 | `parity-library.log` |
| 8 | IPC 契约（`npm run test:ipc` 等价命令） | `node --import tsx --test tools/settings/ipc-contract.test.ts` | 12 | 12 | 0 | 0 | `ipc-contract.log` |
| 9 | IPC 注册表（通道清单 / 归属 / 挂载） | `node --import tsx --test apps/desktop/src/main/ipc/ipc-registry.test.ts` | 42 | 37 | 5 | 1 | `ipc-registry.log` |
| 附 | compose 原生单测（旁证，非四条链路之一） | `node --import tsx --test tools/subtitle/compose-native.test.ts` | 11 | 11 | 0 | 0 | `compose-native.log` |

parity 输出原文：

```
[parity] OK   merge（scan / pair / selection / force / resolveSub / naming / argv / codecAuto）
[parity] OK   split（points×7 / durations×6 / 混用 / 解析 / 白名单 / argv / 命名 / 时间格式）
PARITY OK  ...docs\round13\parity\library.golden.json  ≡  ...docs\round13\parity\library.actual.json
```

> 第 9 项的 5 个失败全部集中在 compose 行为用例，与四条 Round13 链路无直接关系，详见 §3 发现 F-1。通道数量 / 归属 / 旧 12 兼容 / preload 白名单等契约断言全部通过。

---

## 2. 五条问题逐条结论

### 问题 1：差分是不是真差分（是否真调源仓 Python，而非手抄期望值）

**结论：是真差分。** 三条 parity 脚本都以 `spawnSync('python', oracle.py)` 起真实 Python 进程，`cwd` 指向源仓 `src`；oracle 内 `sys.path.insert` 源仓目录后 `import` 源仓模块并调用其函数。TS 侧 actual 调用的是 TS core/native 真实实现，最后由 `compare.mjs` 做递归结构化比对。

**证据：合并链路**
- `tools/parity/merge-parity.mjs:19` `PY_SRC = path.resolve(ROOT, '..', '视频工具箱', 'src')`；`:65-66` `run('python', [merge_oracle.py], { cwd: PY_SRC })`。
- `tools/parity/oracles/merge_oracle.py:24` 解析 `SRC=.../视频工具箱/src`；`:27` `sys.path.insert(0, SRC)`；`:29-30` `from features import _media_service as svc`、`from core.download import media`。
- 真实调用源仓函数：`:104 media.merge_pair(...)`、`:118 media.scan_media(FIXTURE)`、`:128 media.smart_pair(...)`、`:158 svc._resolve_sub(...)`、`:175 svc._unique_merge_out(...)`。
- TS 侧 `tools/parity/merge-actual.mts:13-20` 从 `merge-core` 导入 `buildMergeArgv / finalMergeOutput / pairMedia / resolveSubtitle / scanMediaDir / uniqueMergeOutput` 真实函数（`:59/:69/:105/:122/:127`）。
- 注意（备注，非阻断）：`merge_oracle.py:207-212` 的 `codecAuto` 分支与 `merge-actual.mts:142-146` 两侧各自内联实现 aac/opus 标签规则，**未**调用源仓函数；该子项不是源仓 oracle 差分，其余分支均为真调用。

**证据：切片链路**
- `tools/parity/split-parity.mjs:22` `PY_SRC`；`:42-43` spawn oracle，`cwd: PY_SRC`。
- `split_oracle.py:20` `SRC`；`:23` `sys.path.insert`；`:25` `import features.split.video_split as vsp`。
- 真实调用：`:34 vsp.plan_split`、`:41 vsp.parse_hms`、`:48 vsp.parse_duration`、`:55 vsp.classify`、`:62 vsp._target_ext`、`:109 vsp.tokenize`、`:129-130 vsp._copy_cmd / _encode_cmd`、`:139 vsp._unique`、`:147-149 vsp.hms`。
- TS 侧 `split-actual.mts:11-24` 导入 `split-core` 同名纯函数。

**证据：视频库链路**
- `tools/parity/library-parity.mjs:110-111` `run('python', [oracle], { cwd: pySrc })`；`:65/:120` 另起 ffmpeg 造夹具。
- `library_oracle.py:17` `sys.path.insert(0, os.getcwd())`；`:19` `from features.library import _library_service as svc`；`:47 svc.thumb_cache_name(p)`、`:52 svc._op_scan({folder}, emitter, None)`。
- TS 侧 `library-actual.mts:10-11` 导入 `thumbCacheName`（library-core）与 `runLibraryScan`（library-native），`:21` 真实执行扫描。

**比对器真实性**：`tools/parity/compare.mjs:56-105` 递归 walk：对象按键集合比对（缺键/多键都报差异，`:66-71`）、数组按顺序逐项比（`:77-84`）、数字容差 1e-6（`:49-54`）、字符串/布尔/null 严格相等（`:89`）。非“只看退出码”式假差分。

### 问题 2：测试是不是真跑 ffmpeg（有无桩冒充）

**结论：native 单测真 spawn ffmpeg/ffprobe 并校验产物；core 单测为纯 argv/表断言（设计如此）；chain 测试按文档注入假执行器，真实 Python 引擎由 filter-real 覆盖。**

**证据：合并**
- `tools/merge/merge-native.test.ts:29` `spawnSync(ffmpeg, [...])` 生成 1s 夹具；`:79-95` 用 ffprobe 读流并断言视频/音频流存在。日志中真实用例耗时 0.5–1.1s，非空转。
- core 侧 `merge-core.test.ts:128-154` 只断言 `buildMergeArgv` 参数数组，不 spawn。

**证据：切片**
- `tools/split/split-native.test.ts:22-31` ffmpeg 造夹具；`:52-58` ffprobe 读时长；`:117-121` 用 `ffmpeg -i <out> -f null -` 空复用解码校验产物可解。整套日志 20.6s。
- core 侧 `split-core.test.ts:152-181` 仅 deepEqual argv。

**证据：视频库**
- `tools/library-native/library-native.test.ts:23-31` ffmpeg 造 1.5s 夹具；`:128-131` 断言缩略图 JPEG 魔数 `FF D8 FF`；`:134-139` ffprobe 断言宽度 260。
- core 侧 `library-core.test.ts:108-126` 仅断言 `probeDurationArgv / thumbArgv` 参数。

**证据：声纹**
- `tools/voiceprint/filter-real.test.ts:88` 真实 spawn Python 引擎；本次运行未走 skip 分支（用例耗时 2.98s）。证据文件 `.cache/round13/voiceprint/filter-real.json`：`envelope.ok=true`，6 项 checks 全部 `pass`（total=keep+review+drop、recall、keep_ratio、templates 回显、mode 回显）。
- `tools/subtitle/voiceprint-chain.test.ts:5-6` 头注明确：该套件注入假 runner / 假 filter 做接线断言；真实引擎在 filter-real 覆盖。
- `voiceprint-filter.ts` 全文仅 `readFileSync`（`:128`）与 `existsSync`（`:334`），**没有任何写文件调用**，筛选结果不落原 SRT。

### 问题 3：partial / 失败语义四件事是否成立

**结论：四件事在代码中均成立。**

| 语义 | 结论 | 证据 |
|------|------|------|
| partial 不当成功 | 成立 | 合并：`merge-native.ts:282-283` 计数 `okCount/failCount`；`:405` `okCount===0` 判失败；`:408-416` 有失败时返回 `{ ok: false, status: 'partial', partialOutput: true }`，不置 `ok:true`。切片：`split-native.ts:592` 全失败 `ok:false`；`:605-606` 部分失败 `ok:false, status:'partial'`。 |
| 失败段不进 outputs | 成立 | 切片：`split-native.ts:517` 校验不过 `fs.rmSync(out, {force:true})` 删除坏文件（`:519` 注释“校验不过的段必须删除，不得出现在 outputs”）；`:550` 失败进 `failed.push(...)`；`:563` 仅成功产出才 `outputs.push(...)`。合并：`merge-native.ts:388` 失败项 `output: null`，`:382` 成功才回填 `finalOut`。 |
| aborted 不覆盖成品 | 成立 | `subtitle-python.ts:1068-1076` `stats.aborted` 时记日志“成品未改动”并 `continue`，不写成品；`voiceprint-filter.ts:287-291` 统计缺 `aborted` 字段按错误收口；chain 用例 `voiceprint-chain.test.ts:196-210` 断言 aborted 后原 SRT 字节不变。 |
| 筛选失败不改原 SRT | 成立 | `subtitle-python.ts:1039/:1043/:1062-1064` 无 out / 报错时记 warn“原字幕保留未改动”并 `continue`；`voiceprint-filter.ts` 无写文件调用（见问题 2）；chain 用例 `:166-180` 断言失败信封下原 SRT 完整保留。 |

### 问题 4：回退开关是否存在且优先级正确

**结论：三条开关路径均存在，优先级为「deps 注入 > 环境变量 > 默认 native」；运行时实测符合。**

**证据与运行时实测**（脚本 `.cache/round13/verify/engine-check.mts`，输出见下）：

- 媒体引擎：`media-python.ts:69-74` `resolveMediaEngine` —— `deps.engine` → `deps.runner` → `env.VT_MEDIA_ENGINE`（`python`/`PYTHON` 归一）→ 默认 `native`；非法值回落 `native`。
- 视频库引擎：`library-python.ts:55-60` `resolveLibraryEngine` 同形，环境变量 `VT_LIBRARY_ENGINE`。
- 声纹开关：`subtitle-python.ts:1016-1019` `VT_VOICEPRINT_FILTER=off`（trim + 小写比较）提前返回，不进入筛选链。

实测输出：

```
media default => native
media env=python => python
media env=PYTHON upper => python
media env=garbage => native
media deps.engine=python beats env => python
media deps.runner beats env => python
library default => native
library env=python => python
library deps.engine=native beats env => native
```

接线点：`media-python.ts:1076`（merge）、`:1307`（split）按解析结果走 native 或 Python；`library-python.ts:627`（scan）、`:695`（thumbs）同理。

### 问题 5：是否无新增 IPC 通道

**结论：契约层无新增通道；Round13 涉及的 5 个通道均已在契约内。注册表套件 5 个失败是 compose 执行器行为用例陈旧，不是通道注册问题。**

- `npm run test:ipc` 等价命令复跑：`tools/settings/ipc-contract.test.ts` **12/12 通过，退出码 0**。
- 注册表 `ipc-registry.test.ts`：42 项中通道契约类断言全绿——“40 通道 = 旧 12 逐字保留 + …”“旧 12 通道逐项兼容”“preload 白名单 40 个 invoke 方法”“处理器表与归属表逐项一致”“21 个功能挂载后恰好注册 40 个通道”。
- 契约清单核对：`apps/desktop/src/shared/ipc-contract.ts` 中 `merge:run`（`:135`）、`split:run`（`:136`）、`library:scan`（`:145`）、`library:thumbs`（`:146`）、`voiceprint:call`（`:121`）均在册；未发现 Round13 新增 invoke 通道。
- 全仓 grep `ipcMain.handle`：处理器只出现在注册表/host 注册处，无绕过注册表的裸 `handle`；`ipcMain.on` 仅为窗口事件（send 通道），不计 invoke。

### 问题 6：源仓是否被写入

**结论：本次验收窗口内源仓 `src/` 与 `data/` 零写入；当日 `src/` 下仅有 4 个 `calib_core/` 改动，时间戳早于本次验收，属其他工作流。**

执行命令与结果：

```powershell
# 当日 src 下新增/改动（排除 __pycache__）
Get-ChildItem -LiteralPath 'D:\Agent Work\软件开发\视频工具箱\src' -Recurse -File |
  Where-Object { $_.LastWriteTime -ge (Get-Date '2026-12-02 00:00:00') -and $_.FullName -notmatch '__pycache__' }
```

结果：4 个文件，全部位于 `src/calib_core/`（`_doc.py` 13:07:59、`engine.py` 12:26:07、`data/bilingual.py` 13:05:07、`data/modes.py` 13:04:56），与合并/切片/视频库/声纹四条链路无关；源仓 `git status` 中这 4 个为 `M`，无 `??` 新源码文件。

```powershell
# 验收窗口（14:30）之后 src + data 是否被写入
$cutoff = Get-Date '2026-12-02 14:30:00'
# 递归扫描 src、data，LastWriteTime >= cutoff 且排除 __pycache__
```

结果：**count=0**（src 与 data 均无 14:30 之后的改动）。本次 parity / 测试写入均落在目标仓 `.cache/round13/` 下。

---

## 3. 发现的不符项 / 疑点

### F-1【风险】IPC 注册表 5 个 compose 行为用例失败（37/42），疑似陈旧用例未跟随 compose 原生化

- **现象**：`ipc-registry.test.ts` 退出码 1，5 个失败用例全部在 compose 段落：
  1. `compose：成功时把 mode=mkv / 绝对 out 原样交给服务，结果按契约回填`（断言 `result.ok` 实际 `false`，期望 `true`，`ipc-registry.test.ts:450`）
  2. `compose：输出扩展名与容器不一致 / 编码覆盖 → 本地拒绝或 override-ignored`（`:502`）
  3. `compose：失败信封保留 error / partialOutput，绝不伪报成功`
  4. `compose：独立音轨走 merge_pair，mode=mkv 显式映射且输出必须是 .mkv`
  5. `compose：超时信封只回 ok=false，不把半成品当成功`
- **根因定位**：`subtitle-python.ts:1293` `composeSubtitles` 现在无条件调用 `runComposeNative(...)`，不再读取测试注入的 `deps.runner`；而注册表 compose 用例按旧 Python 接线注入假 runner + 文本夹具（`.mp4` 内容为 `video-fixture`）。原生路径真实 spawn ffmpeg 解析文本夹具失败（日志可见 `ffmpeg 退出码 3199971767` / `moov atom not found`），故 `result.ok=false`。
- **旁证**：`tools/subtitle/compose-native.test.ts` 11/11 通过（含真实 ffmpeg 三轨合并用例），说明原生 compose 本身可用；失败的是注册表内仍按旧接线写法的行为用例。
- **影响面**：不涉及本次验收的四条链路（merge/split/library/voiceprint），不影响通道注册与归属；但 `npm run test:ipc` 之外的注册表套件当前为红，建议后续把这 5 个用例改造为原生路径夹具（真实 ffmpeg 素材或注入 native 层依赖），或明确标注其为旧接线遗留。
- **分级**：风险（非阻断四条链路；阻断全量门禁全绿）。

### F-2【备注】merge parity 的 `codecAuto` 子项两侧内联实现，未走源仓 oracle

- `merge_oracle.py:207-212` 与 `merge-actual.mts:142-146` 各自内联 aac/opus 标签判定；该子项不构成“源仓函数 vs TS 实现”的真差分。其余扫描/配对/字幕归一/命名/argv 分支均为真调用。建议后续在源仓补一个对应判定函数纳入 oracle。

### F-3【备注】契约头注通道数陈旧

- `ipc-contract.ts:12` 头注写“当前共 37 个通道”，但注册表实测契约为 40 个通道（`:121` voiceprint、`:153-154` agentHost 等后续加入）。仅注释漂移，不影响代码与测试。

### F-4【备注】filter-real 存在跳过分支，本次未触发

- `filter-real.test.ts` 在 Python oracle / 引擎依赖缺失时会 `t.skip`；本次运行依赖齐备，真实 spawn 执行并通过（证据 JSON 6 项 checks 全过）。若后续 CI 缺依赖，该用例会静默跳过，需留意门禁覆盖率口径。

### 未发现问题的项

- 四条链路 native 执行器未发现用桩冒充真实 ffmpeg；partial / 失败 / aborted / 原 SRT 保护语义代码与测试一致；三条回退开关优先级运行时实测正确；未发现新增 IPC 通道；验收窗口内源仓无写入。

---

## 4. 本次明确没有跑的内容

- 未跑 `npm run test:p0`（全量门禁，由 Organizer 统一执行）。
- 未跑 `npm run build` / 任何 Electron 打包构建。
- 未跑 `npx electron ...` / UI 冒烟 / 窗口挂载实测。
- 未修改源仓 `D:\Agent Work\软件开发\视频工具箱` 任何文件；未新增 IPC 通道；未改动 `data/` 下真实用户数据（仅读取文件时间戳用于核验）。
- 未改动四条链路之外的业务代码；变异实验涉及的两个源码文件已原样还原（哈希与基线一致，详见 `verify-mutation.md`）。
