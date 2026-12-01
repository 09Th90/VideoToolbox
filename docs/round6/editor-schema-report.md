# editor-service.schema.json 起草报告（ADR-0003 §4/§5/§6/§7）

- 日期：2026-11-28（起草）；2026-11-28（ADR 裁决修正后复验）
- 依据：`docs/round6/editor-adr.md`（编辑部分 Accepted/冻结，§4/§6 已按主模型裁决修正）；结构模板 `contracts/media-service.schema.json`
- 交付物：
  - `contracts/editor-service.schema.json`（Draft 2020-12，只新增）
  - `docs/round6/probes/validate_editor_contract.py`（校验脚本，只新增）
  - `docs/round6/probes/editor-contract-validation.json`（校验输出）
- 边界遵守：未触碰 `src/`、其它 `contracts/`、`tools/gates/`、`package.json`；播放器协议（ADR §10 Open）不进 schema。

---

## 0. ADR 裁决修正（2026-11-28，4 项全部落实）

| # | 裁决 | schema/脚本落实 |
| --- | --- | --- |
| 1 | **AssStyle 改 21 键**（引擎 `ASS_DEFAULT_STYLE` 逐字，subtitle_editor_core.py:599） | required+properties 改为 21 键：新增 `outline_color:string`；`strike`→**`strikeout:boolean`**；`border_style` 收紧 `enum:[1,3]`；`pos_x/pos_y:number|null`。additionalProperties:false。正例（LoadSuccess style、render-ass 请求 style、脚本 style dict）均已含 `outline_color`/`strikeout`/`pos` 空值。负例新增：旧键名 `strike` 必须被拒、`border_style:2` 必须被拒 |
| 2 | **EditorCue 放宽**：endMs:int≥0，删 endMs>startMs 跨字段强约束与 invariant walker；speaker:string（空串=无归属，缺省/null 归一 ""） | endMs `minimum:0` + description 记引擎口径（duration=max(0,end-start) 容忍零长/倒挂，clamp_zero_length 专修）；speaker 改 `type:string`（default ""，描述记归一口径）；**校验脚本整体删除 cue_invariant_errors walker**。原「endMs≤startMs 被拒」两条负例改为**合法正例**：clamp-zero 请求例现携带零长句（5000→5000）与倒挂句（9000→8500）进 transform 入参，并新增 clamp-zero 成功例（引擎拉直为 start+40，extra.fixed=2，label「清理零时长」）。invalid-cues 负例改用结构非法：缺 text / endMs 类型错 / startMs<0 |
| 3 | **nothing-to-do 移出 ServiceError 错误码枚举**（冻结为 transform 成功 changed:false+label，非错误）；no-audio 确认不在枚举（成功 hasAudio:false） | ServiceError code 枚举 12→**11** 码，删除 nothing-to-do 及其错误例；ErrorEnvelope examples 删 nothing-to-do 例（7→6）；保留 TransformSuccess changed:false 例（「没有需要修复的重叠」）与新增 clamp-zero 成功例；Action/ActionShift/ActionFixOverlaps/ServiceError 描述中的双口径文案统一为单口径；负例新增两条：**`nothing-to-do` 与 `no-audio` 作为错误码必须被拒** |
| 4 | playRes [宽,高] 数组 default [1920,1080] 保持 | 未动（PlayRes def 与 render-ass/成功例均保持） |

## 1. 校验结果（裁决修正后复跑，全过）

运行：`D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe docs\round6\probes\validate_editor_contract.py`（jsonschema 4.26.0，`-I` 隔离运行）

| 指标 | 数值 |
| --- | --- |
| check_schema（Draft 2020-12） | 通过 |
| $defs 数 | **46** |
| examples 数 | **37**（逐条定向 $ref 校验全过；clamp-zero 正例含零长/倒挂 cue） |
| 负例矩阵 | **21 条**，**21/21 全部被拒** |
| transform action 请求例覆盖 | **12/12** |
| ErrorEnvelope 典型失败码覆盖 | 6 个（load-failed / save-failed / boundary-too-short / waveform-failed / timeout / invalid-request；nothing-to-do 已按要求移出） |
| 失败数 | 0（`ok: true`） |

## 2. $defs 清单（46）

| 分组 | $defs |
| --- | --- |
| 复用同款（media） | Version、RequestId、Path、TimeoutMs（编辑 params 不携带 timeoutMs，D12 固定超时；此 def 仅对齐保留，无引用）、ServiceError（结构同款，code 换编辑枚举 11 码）、LogEvent、ProgressEvent（scope const `'edit'`） |
| DTO（§6 冻结，裁决修正版） | EditorCue（int 毫秒；endMs≥0 容忍零长/倒挂；speaker:string 空串=无归属）、EditorMeta（load 结果）、SaveMeta（save 入参仅 newline/hasBom，§5.2 逐字）、AssStyle（21 键=引擎逐字，additionalProperties:false）、EditorStats、PlayRes（[宽,高]，对应引擎 `play_res=(1920,1080)`） |
| Action 判别联合（12） | Action（oneOf + discriminator propertyName=type）+ ActionShift / ActionShiftAll / ActionSetBoundary / ActionSplit / ActionMerge / ActionDelete / ActionInsert / ActionFixOverlaps / ActionClampZero / ActionRenumber / ActionStats / ActionRenderAss（各 type const + 专属字段 + additionalProperties:false） |
| 请求 | Request（oneOf 4 op）+ EditorLoadRequest / EditorSaveRequest / EditorTransformRequest / EditorWaveformRequest |
| Params | LoadParams{file}、SaveParams{file,cues,meta,mode,speakerMode?,style?,persistStyle?}、TransformParams{cues,action}、WaveformParams{file,peaksPerSec?=200} |
| Result | LoadResult{cues,meta,style,stats}、SaveResult{files,bakCreated}（+SaveFileEntry）、TransformResult{cues,changed,label,extra?}（+TransformExtra{index?,fixed?,stats?,ass?}）、WaveformResult{peaks,durationSec,hasAudio,sampleCount}（含 hasAudio↔peaks/sampleCount 条件分支） |
| 信封/事件 | 4 个成功响应（LoadSuccess/SaveSuccess/TransformSuccess/WaveformSuccess）、ErrorEnvelope（status 仅 failed\|timeout，result 恒 null，无 partial）、LogEvent、ProgressEvent |

## 3. examples 分布（37）

EditorCue 1、Action 1、Request 1、EditorLoadRequest 1、EditorSaveRequest 2（save / export-srt+split）、EditorTransformRequest 12（每 action 1；clamp-zero 例携带零长句+倒挂句入参）、EditorWaveformRequest 1、LoadSuccess 1（style 含 outline_color/strikeout/pos 空值）、SaveSuccess 1、TransformSuccess 6（平移 / 插入含 extra.index / 修复重叠含 extra.fixed / 统计含 extra.stats / 清理零时长含 extra.fixed / changed:false 提示文案）、WaveformSuccess 2（有音轨 / 无音轨 peaks:[]）、ErrorEnvelope 6、LogEvent 1、ProgressEvent 1。

## 4. 负例矩阵（21，全部被拒）

- 未知字段：load params 多字段 / action 分支多字段
- invalid-cues 结构非法：cue 缺 text / endMs 类型错（字符串）/ startMs<0 / speaker 类型错（123，只允许 string）
- 非法 action type：rescale（U-03 Frozen 裁剪项）
- 缺必填：save 缺 mode / log 事件缺 seq
- 非法值：newline "crlf" / requestId 含空格与 `!` / peaksPerSec=0 / save files bytes=-1 / border_style=2 / 旧样式键名 strike（裁决后键集只有 strikeout）
- 事件/信封口径：ProgressEvent scope="download" / ErrorEnvelope status="partial"（编辑无 partial）
- 错误码越界：engine-error（media 专属）/ **nothing-to-do（裁决后已移出枚举）** / **no-audio（确认非错误码）**
- 条件分支：hasAudio:false 却带 peaks

## 5. 口径与解释（照实）

1. **零长/倒挂 cue 合法**（裁决 2）：schema 不再表达 endMs>startMs；校验脚本相应删除 invariant walker，正例/负例全部由 jsonschema 单独裁决。clamp-zero 的请求/成功例按引擎语义成对给出（`end-start<40 → end=start+40`，subtitle_editor_core.py:500）。
2. **speaker 单类型**（裁决 2）：schema 只收 string；「缺省/null 归一 ""」是服务壳行为，schema 层以 optional + default "" 表达，null 不再合法（负例 speaker=123 仍拒）。
3. **nothing-to-do 单口径**（裁决 3）：仅存在于 TransformSuccess（changed:false + label 提示文案）；ServiceError 枚举 11 码 = 5 新增（load-failed/save-failed/invalid-cues/boundary-too-short/waveform-failed）+ 6 复用（invalid-request/not-found/unreadable/timeout/internal/response-too-large）。
4. **轻量语义收紧（非字段增删）**：merge indices `minItems:2`、delete/shift indices `minItems:1`、peaksPerSec 1..2000、alignment 1..9、border_style enum [1,3]（裁决 1 明确 1|3）。
5. **discriminator 关键字**：OpenAPI 风格注解，Draft 2020-12 允许未知关键字；jsonschema 4.26 check_schema 通过、校验按 oneOf 执行，仅作元数据。
6. **ErrorEnvelope status 仅 `failed|timeout`**：编辑 op 无 partial、无 canceled（§4 原文），与 media（含 canceled）不同款，系 ADR 有意差异。
7. `TimeoutMs` def 保留同款 media 定义但无引用（D12 固定超时：load/save/transform 30s、waveform 600s 看门狗，params 不携带）。

## 6. 复核入口

```bash
"D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe" \
  "D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round6\probes\validate_editor_contract.py"
# 期望：schemaDefs=46, examples=37, negativesRejected=21/21, actionsCovered=12/12, ok=true
```
