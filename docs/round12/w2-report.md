# W2 字幕链路（Round12）：转录偏好 / 翻译导出 / 合成去 Python / 声纹

范围声明：本轮交付四刀——转录页偏好接真、翻译页保存▾/排布▾/Prompt、**合成（compose）改原生 ffmpeg 不再 spawn Python**、**声纹文件层原生 + 向量推理复用 Python**。

口径修订（用户 2026-12-02 指示）：不再追求「零 Python」。已有 Python 实现若在综合性能上更优（声纹编码器、ASR 引擎），直接在 TS 壳里复用，只把收益明确的部分原生化。**ASR 引擎执行、翻译/校准执行链、声纹筛选执行链仍未原生化**，见文末「未交付」。

## 交付内容

### 1. 共享常量与归一（`apps/desktop/src/shared/transcribe-prefs.ts`）

对照 Python 源仓逐项抄录，不凭记忆：

| 常量 | 来源 | 说明 |
| --- | --- | --- |
| `TRANSCRIBE_LANGUAGE_LABELS`（19 项） | `src/vt_engine_ui/transcription_interface.py:405-408` `ASR_LANG_LABELS` | 保留历史混写：`日本語`、`Italian`（不译成「日语/意大利语」） |
| `TRANSCRIBE_OUTPUT_FORMATS`（5 项） | `src/vt_engine/entities.py:105-112` `TranscribeOutputFormatEnum` | SRT / ASS / VTT / TXT / All |
| `TRANSCRIBE_ENGINE_MODES`（2 项） | `src/vt_engine_ui/_seams.py:44-46` `TM_DISPLAY_LOCAL/CLOUD` | 本地 / 云端 |
| `normalizeOutputFormat` | — | 大小写、`ALL` 别名收口；非法回落 SRT |
| `normalizeLanguageLabel` | — | 空 → 自动检测；未知历史值原样保留（不静默改写用户数据） |
| `languageOptions` | — | 当前值不在表内时插到「自动检测」之后，避免下拉显示空白 |

### 2. 配置层（`shared/types.ts` / `defaults.ts` / `main/services/config.ts`）

- `AppConfig.transcribe = { outputFormat: 'SRT', voiceprintAutoFilter: false }`，默认值对齐 Python `transcribe_output_format` 默认 SRT。
- `guardTranscribeSection`：只认这两个键；未知键、非枚举格式、非布尔开关一律抛 `invalid-config` 且**不落盘**（与既有 section 守卫同构）。
- `asr.language` 默认值由 `'auto'` 改为 `'自动检测'`，对齐 Python `settings_page.py:1924` 缺省。

### 3. 渲染层接线

- `useSubtitleWorkspace`：`trMode/selectTranscribeMode`（写 `asr.mode`，失败回滚并记日志）、`trFormat/selectOutputFormat`（写 `config.transcribe`）、`voiceprintAutoFilter/setVoiceprintAutoFilter`、`commitTrLanguage`（写 `asr.language`）。
- `TranscribePane`：引擎档位、19 项识别语言、5 种输出格式下拉与声纹筛选开关全部读真值、写真值，不再是本地 `useState` 摆设。
- `features/subtitle/feature.json`：补声明 `settings.get` / `settings.patch`（否则 `manifest-service-undeclared` 门禁会红，本轮已实际触发并修复）。

### 4. 门禁与证据

- 差分 oracle：`tools/parity/oracles/transcribe_prefs_oracle.py` 用 AST 从 Python 抽三张表 → `tools/parity/transcribe-prefs-parity.mjs` 逐项比对。
  - 结果 OK：`docs/round12/parity/transcribe-prefs.{golden,actual}.json`。
  - 变异验证：把「日本語」改成「日语」后立刻 `PARITY FAIL languages[3]`，已还原。
- 单测 `tools/subtitle/transcribe-prefs.test.ts`（7/7）：常量顺序、语言归一与历史值插位、格式归一、档位文案、分区保存读回、5 类非法补丁全拒且配置不变。
- UI 冒烟新增 7 条断言并通过：`formatCount=5`、`formatText="格式：VTT"`、`languageCount=19`、`modeLabel="转录模型：云端"`、`vpBefore=false`、`vpAfter=true`。
- `p0-gate` SUITES 增 `test:subtitle:prefs`、`test:parity:settings`、`test:parity:transcribe`。

## 第二刀：翻译页「保存▾ / 排布▾ / Prompt」

### 交付

- `shared/subtitle-export.ts`：`SUBTITLE_SAVE_FORMATS`（srt/ass/vtt/json/txt，照 `OutputSubtitleFormatEnum`）、`SUBTITLE_LAYOUTS`（译文在上/原文在上/仅译文/仅原文，照 `subtitle_interface.py:232` 的菜单顺序；注意枚举声明顺序里「仅原文」在「仅译文」前，二者不可混用）、`layoutText`（照 `ASRData._layout_text`）、`msToAssTime`（H:MM:SS.cc，厘秒）、ASS 默认样式（逐字照 `_ASS_DEFAULT_STYLE`）、JSON 结构（照 `to_json`）。
- `saveSrt` 通道扩展 `format` / `layout`：按格式选过滤器与扩展名，序列化后统一 LF→CRLF 落盘（对应 Python `open(..., 'w')` 在 Windows 的换行转换），异常返回 `保存字幕文件失败: <原因>`，与 Python InfoBar 同形。
- **vtt 与 Python 保持一致地「不支持」**：Python `ASRData.to_vtt` 抛 NotImplementedError、`save()` 对 `.vtt` 抛 `ValueError: Unsupported file extension`，因此 TS 也返回该错误并如实写进日志，不偷偷产出与 oracle 不同的文件。这点容易「顺手做好」，但做了就与基准分叉。
- 配置新增 `subtitle: { layout, customPrompt }`，默认 `译文在上` / 空串；`guardSubtitleSection` 拒绝未知键、非法排布、非字符串 Prompt。
- 渲染层：保存改为动作型下拉 `MenuBtn`（5 项，选中即弹保存框）；`译文在上▾` 改为 4 项排布下拉并落 `config.subtitle.layout`；Prompt 按钮打开文稿提示弹窗（占位文案照 `PromptDialog`，含术语表 / 原稿 / 修正要求三段示例），确定写 `config.subtitle.customPrompt`，非空时按钮变绿。

### 证据

- 差分：`tools/parity/oracles/subtitle_export_oracle.py` 直接调源仓 `ASRData`，产出 4 排布 × 4 格式的 LF 归一文本与 vtt 结论；`tools/parity/subtitle-export-parity.mjs` 逐字节比对 → **OK**（`docs/round12/parity/subtitle-export.{golden,actual}.json`）。
- 单测 `tools/subtitle/subtitle-export.test.ts`（9/9）：常量顺序、四排布、ASS 厘秒与样式行序、\N 转义、JSON 结构、TXT、vtt 抛错、归一/CRLF、配置读写与 5 类非法补丁。
- UI 冒烟新增 5 条断言并通过：保存菜单 `srt/ass/vtt/json/txt`、排布菜单四值、切「原文在上」生效、Prompt 弹窗出现、保存后按钮标记已设置。

## 第三刀：合成（compose）去 Python，改原生 ffmpeg

### 交付

- 行为盘点 `docs/round12/compose-behavior.md`：逐层记录服务（`_op_compose`）/ 命令（`compose.py`）/ 纯函数（`build_command`、`merge_pair`）的参数、默认输出、输出策略、临时目录与半成品处理。
- `apps/desktop/src/main/services/compose-core.ts`（纯函数）：
  - `SOFT_CODECS` 与 `buildSoftArgv`：`-hide_banner -nostdin -progress pipe:1 -nostats`、`-map 0:v:0 / 0:a? / 1:0`、`-c:v copy -c:a copy -c:s mov_text|srt`、`language=chi`；
  - `buildBurnArgv`：字幕只用 `sub.<ext>` 相对名；
  - `buildMergeArgv`：srt 软字幕 / ass+burn（绝对路径 `/` 化并转义 `'`）/ ass+mkv 三条可执行分支，其余组合返回 `null` 由调用方报错；
  - `parseComposeProgress`：按 `out_time_ms`/`out_time_us` 的**微秒**口径算百分比，`progress=end` 才给 100；
  - `resolveOutputPath`：unique `(2)…(9999)` / overwrite / fail-if-exists；
  - `defaultComposeName`、`isSamePath`。
- `apps/desktop/src/main/services/compose-native.ts`（执行器）：照服务层顺序做校验（存在性 / 输出不得等于视频·字幕·音轨 / mkv 扩展名）→ 默认输出 `agent_out/<时间戳>/<stem>.composed.<mp4|mkv>` → 套输出策略 → 写到同目录 `.vt_compose_*` 临时目录 → 校验非空 → `rename` 到最终路径；burn 另建 `vt_burn_*` 临时目录并把字幕复制成 `sub.<ext>`，以该目录为 cwd；`stdio` 的 stdin 置为 `ignore`（等价 `-nostdin`，同时保持 argv 与 Python 逐字节一致）。
- `composeSubtitles` 改为直接调用原生执行器，删除 compose 的 `invokeSubtitleService` 调用与请求信封拼装；进度经 `onProgress('compose')` 上报，失败日志带 `partialOutput` 提示。

### 证据

- 差分 `tools/parity/compose-argv-parity.mjs`：oracle 直接调用源仓 `build_command` / `_burn_argv` / `merge_pair`（把 `run_process` 打桩抓 argv）/ `parse_progress` / `_resolve_output`，与 TS 比对 **11 组用例**（soft×2、soft 非法容器、burn×2、merge×4、merge ignore、进度两套、命名三策略、codec 表）→ **OK**（`docs/round12/parity/compose-argv.{golden,actual}.json`）。
  - 变异验证：把 `.mkv` 的软字幕编码改成 `mov_text`，立刻 `PARITY FAIL cases.soft_mkv.argv[22]`，已还原。
- 单测 + 真实 ffmpeg `tools/subtitle/compose-native.test.ts`（**11/11**）：argv 逐字节、ass+burn 引号/反斜杠转义、ignore 返回 null、进度微秒口径、三策略命名、默认目录、三类预检错误，以及 soft（产物确有 `mov_text` 字幕轨、第二次自动 `(2)`）、burn（产物可完整解码、无残留临时目录）、m4a 合并（video+audio+subtitle 三轨）、`composeSubtitles` 服务层（成功 / `output-conflict`，且日志无 Python）。
- 门禁：`package.json` 增 `test:compose` / `test:parity:compose`；`p0-gate` SUITES 由 27 增至 29（第四刀再增至 30），全量 **30/30 PASS**。

## 第四刀：主播声纹——文件层原生，向量推理复用 Python

### 取舍

声纹的核心是 192 维 CAM++ 向量与 Python 侧的 fbank / 归一化，TS 重写会另立一套特征口径，模板不可互认；而名单、勾选、开关、删除只是 `selection.json` 的读改写。于是切在文件层：

- **原生**：目录解析、模板列出、`selection.json` 读-改-写、删模板摘名单、状态组装。省掉每开转录页一次约 2.5s 的 numpy 冷启动。
- **复用 Python**：`python -c` 调 `enroll_auto` / `enroll`，保留自动选段、素材体检、库内混淆检查与既有向量口径。

详见 `docs/round12/voiceprint-behavior.md`。

### 交付

- `shared/voiceprint.ts`：`templateFileName`（非法字符剔除、空名回落主播、selection 撞名加 `_声纹`）、`templateNameOf`、`withSelection`、`normalizeSelection`、`toStatus`。
- `main/services/voiceprint.ts`：`voiceprintDir`（`VT_VOICEPRINT_DIR` > 数据根）、status/select/autoFilter/delete 原生；`runEnroll` 走 `python -c`（cwd=`src`、UTF-8、`VT_DATA_ROOT`、15 分钟超时、stdin/stdout JSON）。
- IPC：新增 `voiceprint:call`，归属 `transcribe` 功能；业务通道 **39 → 40**，preload 同步。渲染层 `api.ts` 五个包装 + 钩子状态/动作/录入表单上移，TranscribePane 名单弹窗与录入按钮接真；`feature.json` 增 `voiceprint.call` 服务声明。
- 关键语义：三处写入都只改自己的键（未知键保留）；名单读取过滤已删模板并去重；`auto_filter` 仅 `=== true` 为开；失败时钩子回滚乐观更新。

### 证据

- 单测 `tools/voiceprint/voiceprint.test.ts`（**8/8**），含一条真实差分：临时数据根造同构目录，TS `readVoiceprintStatus` 与 Python `list_templates` / `load_selection` / `load_auto_filter` / `load_filter_mode` 四项逐项相等（Python 不可用时 skip，不假绿）。
- 契约测试四处按 40 通道更新：`test:ipc` 12/12、`test:subtitle:contract` 7/7、`test:live:contract` 7/7、`test:library:contract` 9/9。
- UI 冒烟新增断言：名单入口文案 `名单（n/m）`、弹窗可开、行数=模板数、目录已解析；开关验证后拨回原值，不再改动用户口径。
- `p0-gate` SUITES 29 → **30**，全量 **30/30 PASS**。

## 顺带修掉的门禁根因：`test:pipeline:e2e` 的「偶发假红」不是并发

多轮全量里 stable 单跑通过、全量偶发失败的那条 after-hook 断言，本轮抓到了真因：

- 证据 `docs/round8/logs/b-3-prodstate-compare.json` 显示生产 `D:\...\视频工具箱\data\pipeline_state.json` 的 sha256 与 mtime 在一次运行内确实变了（size 几乎不变，`saved` 前移）。
- 不是测试泄漏：`argv` 断言证明我们 spawn 的每个 daemon 都带 `--data-root %TEMP%`；残留 python 为 0。
- 真因是用户本机一直开着 v3.4.0 的 Qt 应用（`pythonw.exe ... video_toolbox_qt.py`，PID 39704，08:40 启动），它每隔约 1 分钟把生产状态文件写回。测试开跑时它是否正好写入，决定了这条断言随机红绿。

处理：`detectExternalProdWriter()` 在模块加载时用 `Get-CimInstance` 查是否有 `video_toolbox_qt.py` 进程在跑；有则把「生产文件逐位一致」降级为「变化必须由该外部写者解释」，并把 pid 列表写进证据 `externalWriter`。**泄漏兜底没有放松**：`所有 daemon --data-root 指向 %TEMP%` 与 `零残留 python` 两条仍是硬断言，任何我们启动的进程指向生产根都会被打红。

## 未交付（明确）

1. **ASR 引擎执行**：本地 faster-whisper / whisperX、云端服务商协议族均未在 TS 侧重写，`subtitle-python.ts` 里 transcribe / translate / calib 仍 spawn Python（compose 已切除；按新口径，ASR 复用 Python 属预期选择，不视为欠账）。
2. **声纹筛选执行链**：名单与开关已能正确落盘，但「转录完成后按名单过滤 SRT」还没在 TS 侧执行；Python 的 `speaker_voiceprint_page.py` 批量管理/试听/重命名页也未移植，只保留转录页内的名单与录入。
3. **Prompt 只落盘、尚未被任何执行链路消费**：Python 侧 `custom_prompt_text` 的消费点是 `vt_engine/pipeline.py` 的 LLM 校正/翻译 prompt 拼接（经 `engine_task_factory` / `subtitle_thread` 注入），不是 bing/deepl 直译接口。TS 侧执行链还是 Python，且未做 LLM 校正/流水线，所以现在它只影响按钮高亮与配置值。
4. **校准高级项**：`calib-advanced` 分组已在设置页可见，但字幕页校准表单尚未消费这些参数。
5. 设置页 v3.4.0 视觉 1:1（并发上限归位、Cookie 段检测/导入/选择按钮、引擎工作目录行、数据根目录应用按钮等）属 W5。
6. **compose 已知限制**：带独立音轨且视频为 VP8 等 copy 不进 mp4 的编码会失败——Python `merge_pair` 有 `reencode_video` 重试开关，但服务层 `_op_compose` 目前并未传它（等于同样不重试），本轮据此对齐，未额外加自动重试。
7. **compose 默认输出根不同**：TS 数据根默认 `VT_DATA_ROOT` → App 根；Python 还多一层 `<python root>/data_dir.txt` 指针。显式 `out` 不受影响。
8. **声纹录入无进度**：同步阻塞 IPC（最长 15 分钟），UI 只有 busy 与文案；`enroll_auto(progress=...)` 的回调位尚未事件化。

## 复现命令

```powershell
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
npm run typecheck
npm run test:subtitle:prefs
npm run test:subtitle:export
npm run test:compose
npm run test:voiceprint
npm run test:parity:transcribe
npm run test:parity:export
npm run test:parity:compose
npm run build; npx electron tools/electron_ui_smoke.js
npm run test:p0
```

当前 `test:p0` 共 **30 个 suite**（本轮新增 prefs / export / compose / voiceprint / parity:settings / parity:transcribe / parity:export / parity:compose），最近一次全量 **30/30 PASS**。
