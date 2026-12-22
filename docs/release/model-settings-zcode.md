
# 模型设置 ZCode 化改造（2026-12-03）

> 范围：全局 AI 模型服务卡（ZCode 式）+ 模型 / 上下文自动识别。
> 澄清结论（优先于截图字面）：模型服务配置**归入「全局 AI」设置卡**；思考强度只保留「AI 校准」原有下拉（拉条方案已撤，见 §8）。
> 截图 2/3 来自旧安装版界面；本改造以当前 TS 源码为基线（设置单源 settings-store + 声明式分组）。

## 1. 形态

- **全局 AI 卡顶部 = 模型服务卡**（`ModelServiceCard`）：提供商预设 → 端点下拉（预设地址 + 「自定义地址…」）→ 模型下拉（获取模型自动填充）→ API Key（只写不读 / 留空保持 / 清除）→ 上下文窗口徽标 + 手动覆盖。
- 连接三键（`ai.baseUrl / ai.textModel / ai.key`）schema 字段保留作单源与契约，渲染由模型服务卡接管（`hiddenKeys`）；保存仍走卡片「保存并应用」→ `settings:patch`，**不新增写路径**。
- **思考强度**：不在模型服务卡；仍在「设置 → AI 校准」按五档枚举下拉维护（`calib.reasoningEffort`，全局单源）。
- 字幕校准页高级项提示改指「设置 → 全局 AI」（模型服务）与「设置 → AI 校准」（思维链 / 分块等）；**v2 链路行为零改动**。

## 2. 自动识别（主进程 `services/ai-discover.ts`，IPC `ai:discover`）

- `GET {base}/models`（OpenAI 兼容；base 剥 `/chat/completions` 与 calib-ai-config 同口径）；仅当请求 base 与设置保存 base 一致时带 Bearer；15s 超时；单飞 + 60s 缓存。
- **metadata 键兼容**：上下文 `context_length / context_window / max_context_length / max_context_tokens / input_token_limit`；档位 `reasoning_efforts / supported_efforts / thinking_levels / reasoning_effort_levels`。
- **来源明示**：`source='endpoint'` 仅当端点真的给了该模型 metadata；否则 `source='fallback'`（含端点不可达 / 空列表 / 无 metadata），UI 徽标与 toast 明示，不假装端点识别。
- **SSRF 闸**：仅 http(s)；拒私网 / 本机 / 链路本地 / CGNAT IP 字面量与 localhost/.local/.internal 等名字；`VT_AI_DISCOVER_ALLOW` 白名单只豁免名字启发，**不豁免内网 IP**。
- **redact**：错误信息经 `redactSettingsText` 去除密钥明文；密钥永不回流渲染层。
- 发现快照持久化只读键 `ai.discovered={model,contextTokens,efforts,source,at,models}`（`writeAiDiscovered` 原子写；`settings:patch` 拒绝该键）。

## 3. 提供商预设与启发兜底表（`shared/ai-model-caps.ts`，主进程 / 渲染层 / 测试共用）

| 提供商 | 预设端点 |
|---|---|
| DeepSeek | `https://api.deepseek.com`、`https://api.deepseek.com/v1` |
| Z.ai · BigModel | `https://open.bigmodel.cn/api/paas/v4`、`https://open.bigmodel.cn/api/coding/paas/v4` |
| Kimi · Moonshot | `https://api.moonshot.cn/v1` |
| 火山引擎 · 方舟 | `https://ark.cn-beijing.volces.com/api/v3` |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| MiniMax | `https://api.minimaxi.com/v1` |
| 腾讯混元 | `https://api.hunyuan.cloud.tencent.com/v1` |
| 百度千帆 | `https://qianfan.baidubce.com/v2` |
| OpenAI | `https://api.openai.com/v1` |
| 自定义 | 无预设，手填 |

启发兜底（**端点 metadata 优先**；下表为启发值，文档注明）：

| 模型前缀 | 上下文 | 思考档位 |
|---|---|---|
| deepseek | 128K | low/medium/high |
| glm-4.7 | 200K | 全五档 |
| glm（其它） | 128K | 全五档 |
| kimi / moonshot | 256K | low/medium/high |
| minimax | 245K | 全五档 |
| qwen / hunyuan / ernie / doubao / gpt | 128K | 全五档 |
| o3 / o4 | 200K | low/medium/high |
| 未知 | 128K | 全五档 |

## 4. 思考强度语义

- 全局枚举五档 `low|medium|high|xhigh|max` 不变（store / 校验 / Python 契约 / 旧中文别名迁移全保留）。
- 界面只保留「AI 校准」组的五档枚举下拉（原 `groups/calib.json` 字段，未改动）；模型服务卡不再显示思考强度。
- 端点 `/models` 的 `reasoning_efforts` 等 metadata 仍照常解析并落 `ai.discovered.efforts` 快照（只读留痕），只是不再驱动任何 UI。
- 上下文运行时解析 `readCalibContextTokens()`：env `VT_CALIB_CONTEXT_TOKENS`（门禁口）> `ai.contextTokens` 手动 > 发现快照（同模型）> 启发兜底；Host `ContextBuilder` 两处（SUMMARY / proposer）改读 `params.proposer.contextTokens`（Main 经 `buildHostProposer` 注入），替换硬编码 128_000；v2 Python 引擎不读该值。

## 5. 契约与门禁

- 新增通道 `ai:discover`（settings 功能 6 通道）；preload `window.api.aiDiscover`；白名单 44 invoke。
- 新增设置键 `ai.contextTokens`（number 0–2_000_000，0=自动）入 schema / feature.json / DEFAULT_CONFIG；`ai.discovered` 仅快照只读。
- 测试：`tools/settings/model-discover.test.ts`（8 项：metadata / fallback / SSRF / redact / 单飞缓存 / 上下文解析 / 补丁校验）；settings 六套件 94 项（51+8+20+7+4+13）、schema-smoke（32 字段 / calib 7 字段同步）、routing-smoke 全绿。
- Electron 四形态（1 / settings / rollback / 0）：settings 形态新增断言——模型服务卡含提供商下拉 / 获取模型；布局几何 4 条；端点下拉无重复地址且有「自定义地址」入口；设置页无思考强度拉条残留；`aiDiscover` 无密钥回退 fallback 不伪报；截图留痕 `%TEMP%\vt-calib-e2e-shots\settings-ai-zcode.png`，归档副本 `docs/release/model-settings-zcode-ui.png`。
- gate:w8 复跑 **8/8 PASS**（`docs/gates/w8-results.json`）。

## 6. 留痕不做项

- 真实端点 A/B（含 /models metadata 真值核对）待用户提供密钥后执行；当前以 stub 与 fallback 口径验收。
- v3 默认开与旧 CalibJobService 门面移除仍留待 beta 后发布窗口（W8 口径不变）。

## 7. 显示 bug 修复（2026-12-03 验收反馈，截图 433c2664）

- **症状**：API 请求地址下拉溢出卡片右缘被裁切；上下文窗口数字框塌缩成只剩 spinner；上下文徽标不显示；标签折行三行；模型下拉空占位「（先获取模型或手填）」。
- **根因**：模型卡复用了设置组行骨架——22px 固定行高、`.stg-fields .field-note{display:none}` 等组作用域规则把控件宽度与行内说明吞掉。
- **修复**：
  - `ModelServiceCard` 改自包含 `ms-row / ms-label / ms-ctl / ms-note-line` 骨架，settings.css 专用规则：下拉 `flex:1 1 220px; min-width:0; max-width:100%`（触发器内文本 ellipsis）、数字框固定 120px、行内说明恒显、标签 108px 单行。
  - 模型为空时下拉按提供商默认模型给兜底候选（`PROVIDER_DEFAULT_MODEL`，仅候选不自动写回）。
  - 顺带修复 `useGroupActions.ts` 坏引用 `require0()` → 正常导入 `buildTestDraft`（否则 tsc / build 失败）。
- **回归护栏**：e2e settings 形态新增几何断言（退出码 34–37）：下拉不溢出卡片 / 数字框宽 ≥100px / 行内说明可见 / 标签单行。

## 8. 按验收反馈撤销两项（2026-12-03，截图 e2a8cf24 / 56669107）

- **端点下拉去掉重复项**：原实现把「当前自定义地址」再塞一条进菜单，导致同一地址在触发器和菜单里各出现一次（截图 1）。现在下拉只列该提供商的预设地址 + 一条「自定义地址…」；当前值为自定义时触发器显示「自定义地址」，实际 URL 只在下方输入框出现一次（`Combo` 新增 `displayText`，默认行为不变）。选中「自定义地址…」不再清空已填地址。
- **思考强度拉条整体移除**：用户判定「根本无法实现」。根因是档位本应来自端点 `reasoning_efforts` metadata，而实际端点普遍不返回，只能回落到启发表；加上思考模式关闭时拉条禁用、拖动即整组落盘，交互上等于不可用。已删除 `EffortSlider.tsx` / `schema/effort.ts` / `effort-slider.test.ts` / `test:settings:effort` 脚本 / 相关 CSS（`.effort-*`、`.stg-field-override`）/ `SchemaGroupCard.fieldOverride`；`calib.reasoningEffort` 回到「AI 校准」组原五档枚举下拉，配置与 Python 契约不变。
- **验证**：e2e settings 形态用真实自定义地址场景断言「菜单无重复地址 + 触发器文案 = 自定义地址 + 设置页无拉条节点」（退出码 39–42），全 PASS；settings 六套件 94 项、schema/routing smoke 全绿；`npm run build` 绿。

## 9. 校准作业 MCP 起不来（2026-12-03，截图 6272a895）

- **现象**：跑字幕校准直接失败，日志 `[错误] MCP 进程退出（code=2）：python.exe: can't open file 'D:\Agent Work\软件开发\视频工具箱-TypeScript\apps\desktop\python\calib_mcp_server.py': [Errno 2] No such file or directory`，并伴随中文路径乱码。
- **根因**：`resolveCalibRuntime` 非打包态直接拿 `process.cwd()` 当运行时根，而 electron-vite 启动的 cwd 是 `apps/desktop`，于是被拼成不存在的 `apps/desktop/python/`；MCP 服务器实际在仓库根 `python/`。乱码是 Python 按系统 ANSI 码页写 stderr、Node 按 UTF-8 解码所致（路径本身没错，只是显示花了）。
- **修复**：
  - `calib-runtime.ts` 非打包态从 cwd / appPath 逐级向上找含 `python/calib_mcp_server.py` 的目录作为运行时根（最多 6 层，找不到才回落 cwd）；打包态逻辑不变。
  - `packages/calib-workflow/src/mcp-client.ts` 给 MCP 子进程补 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8`，stderr 不再乱码；启动失败信息附带完整命令行，便于定位。
  - `CalibPane` 底注改为「模型服务见设置 → 全局 AI，思考强度与分块见设置 → AI 校准」，并允许两行显示（原来单行省略，后半句被裁掉）。
- **真实作业验证**（不是 stub）：把进程 cwd 切成 `apps/desktop` 复现原失败条件，用真实字幕 `D:\原片\Arknights Endfield 1.7 - Fungal Rule Everlasting Reaction\...en.zh.srt` 走真实 `CalibJobService` → Python MCP 引擎：17 chunks / 17 commits，`state=done`，产物 `*.calib.srt` 生成，MCP 退出 0 次；产物与源的 66 条时间轴、序号列、BOM 逐条一致（无密钥时只跑机械基线，正文不变）。

## 10. 校准在 PROPOSE 阶段报代理字符（2026-12-03，截图 edfa5c06）

- **现象**：MCP 已能起来（OPEN / PLAN / PREPARE 三个阶段都过），进 PROPOSE 立刻失败：`[错误] 'utf-8' codec can't encode character '\udca8' in position 92: surrogates not allowed`。
- **定位过程**：
  - 先确认失败点在 PROPOSE，而该阶段唯一的 Python 调用是 LLM 桥接（`calib_mcp_server.py --llm-chat`，提示词经 stdin、回复经 stdout 走 JSON）。`grep` 全仓确认 PROPOSE 不碰 MCP 工具调用。
  - 用真实字幕复现提示词：`buildLlmProposePrompt` 在 `mode=bi`、`style=term` 下的 payload 共 4252 字符、0 个代理字符 —— 说明字幕与提示词本身干净，问题出在桥接进程的编解码边界。
  - 直接拿这份 payload 喂桥接：把 stdin 设成 `cp936` 时报 `'gbk' codec can't decode`，设成 `cp936:surrogateescape` 时中文被读成乱码并夹带落单代理字符 —— 之后 `body.encode("utf-8")`（发 HTTP 前那步）必然抛 `surrogates not allowed`，位置正好落在系统提示词那段中文里，与截图一致。
- **根因**：桥接子进程没有固定 stdio 编码，Python 跟随系统 ANSI 码页（cp936）解码 UTF-8 提示词；中文被读成乱码，个别字节在 surrogateescape 下变成 `\udcXX` 孤立代理字符，随后 `str.encode('utf-8')` 直接抛异常，整个作业被判失败。MCP 子进程上一轮已经补过 `PYTHONUTF8`，LLM 桥接这条支路漏了。
- **修复**：
  - `apps/desktop/src/main/services/calib-llm.ts`：桥接子进程无条件注入 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8`（不继承外部可能存在的非 UTF-8 值）；新增 `sanitizeLoneSurrogates()`，发出去的 messages 与收回来的 content / error 都过一遍清洗（合法代理对原样保留，落单的换 U+FFFD）。
  - `python/calib_mcp_server.py`：入口先 `_force_utf8_stdio()` 把 stdin/stdout/stderr 重配为 UTF-8（errors=replace）；`send()` / `log()` 统一走 `_scrub_text()`；`_llm_chat` 在 `json.load` 后、`encode('utf-8')` 前先清洗 messages，保证「提示词里混进代理字符」不会再变成崩溃。
  - `python/sync_bridge.py`：同步桥入口同样固定 UTF-8 输出；`sync-service.ts` 的 `buildSyncEnv` 一并补 `PYTHONUTF8` / `PYTHONIOENCODING`，同类问题不再复发。
- **真实作业验证**（真实 API Key、真实端点、真实字幕，非 stub）：`CalibJobService` + 真实 `createCalibProposer` 跑 `...en.zh.srt`（66 cue）：`state=done`、2 chunks / 2 commits、耗时约 31 s、产物 5357 B；产物与源逐条比对：66 条 cue、序号列 0 处不同、时间轴 0 处不同，正文 6 条被模型真实改写（如 `真菌莱利永恒是` → `《Fungal Riley Everlasting》是`、`挣扎。` → `洛塔。`、`合唱不错。` → `副歌不错。`）。
- **回归**：`tools/runtime/runtime.test.ts` 新增 2 项 —— 代理字符清洗单测；桥接在「提示词含 `\udca8`」且端点不可达时必须回 `LLM 连接失败` 而不是 `surrogates not allowed`（5/5 通过）。另用两组合成输入直接打桥接：孤立代理字符转义、stdin 里塞非法 UTF-8 字节 `0xA8`，均返回结构化错误而非崩溃。

## 11. 产物落点 / 无效校准观感 / 设置数值不一致（2026-12-03，截图 ab1c133a / 7f13cf4f / 3fa37199 / 6a490697）

三件事一起收口，原则是「界面上看到的数字，就是运行时真正用的数字」。

**11.1 产物写到 calib-jobs 工作目录（目录位置错误）**
- 现象：日志 `[输出] C:\Users\...\Roaming\视频工具箱\calib-jobs\job-…\xxx.calib.srt`，用户拖入的是 `D:\原片\…`。
- 根因：`CalibJobService.start` 在调用方没给 `outPath` 时，产物默认落在作业工作目录（`calib-jobs/<jobId>/`），只有手动点「另存」才会写到源目录。
- 修复：默认产物改为**源字幕同目录**的 `<原名>.calib.srt`；作业中间件（`run.events.jsonl` / `workflow-report.json`）仍留在 `calib-jobs/<jobId>`。源目录不可写时回落到作业目录，不让一个落点把整条作业跑废。
- 验证：源复制到临时目录、不传 `outPath` 跑真实作业 → `outputPath = <源目录>\sample.en.zh.calib.srt`、文件存在、`state=done`。

**11.2 「根本没有校准字幕」**
- 核查结论：产物**确实改了**。用真实字幕跑完后逐条比对：66 条 cue，序号与时间轴 0 处不同，正文 6 条被真实改写（`真菌莱利永恒是` → `《Fungal Riley Everlasting》是`、`挣扎。` → `洛塔。`、`合唱不错。` → `副歌不错。`）。用户当次作业 `job-1796278690402-1` 的事件里 PROPOSE 也提了 24 + 10 条改动且全部 commit。
- 观感来源：产物落在 `calib-jobs/<jobId>` 里，字幕页不会自动载入它，界面上看到的还是源字幕 —— 位置修好之后，「校准完就在源文件旁边」这件事才成立。
- 另需说明：源字幕本身的中文行是错位的（如 `Lotta。` 挂在下一 cue 行首），模型会跨 cue 挪词，`戏剧。` → `·普莱斯。` 这类句子级碎片属于 LLM 改写质量问题，不是链路没跑。

**11.3 设置页数字互相对不上**
- 现象：全局 AI「上下文窗口」框里是 `0`，注记却是 `自动识别 128K`；校准高级项「输入（上下文预算）」是 `1000000`，注记 `输出（单次上限）65536`。三处数字各说各话。
- 根因三条：
  1. 上下文窗口输入框显示的是「手动覆盖值」（0 = 自动），注记显示的是「生效值」，同屏两个数；
  2. 校准侧另有一套预算 `calibAdvanced.contextTokens`（默认 1000000），与模型窗口 128K 无关，且两处都能改；
  3. 输出上限 `calibAdvanced.maxTokens`（65536）只写进配置，桥接实际用的是 `VT_CALIB_LLM_MAX_TOKENS` 缺省值（8192/32768），界面数字根本没接线。
- 修复：
  - 模型服务卡「上下文窗口」框内直接显示**生效值**（自动时就是识别值 128K），手动覆盖时多一个「改回自动」按钮，注记继续说明来源。
  - 删除校准高级项的「输入（上下文预算）」字段（`calib-advanced.json`、`feature.json` 同步），输入预算统一取「全局 AI → 上下文窗口」；`subtitle-python` 里旧配置的超大值按窗口夹取（`min(旧值, 窗口)`，旧值为 0 时直接用窗口）。
  - 「输出（单次上限）」改成 512–32768（与桥接/Python 硬上限一致，默认 32768，chips 8K/16K/32K），并在 `calib-job-ipc` 把该值注入 `VT_CALIB_LLM_MAX_TOKENS`；`calib-ai-config` 的缺省也由 8192 提到 32768。这样界面、桥接、Host 三条路用的是同一个数。
- 验证：`tsc`（node/web）0 报错；settings 51 项 / schema 冒烟 / routing 冒烟全绿；真实作业跑完 `changedLines=6`、产物落源目录。

## 12. 「根本没有调 AI、连校准库都没用」——三处并列的半失效（2026-12-03）

实测复核：模型其实**每一块都在调**（chunk-001 28 s、chunk-002 35 s，正是桥接在跑），但结果看起来像没校准，原因三条并存：

**12.1 样式空字符串落到 `term`（最致命）**
- 设置的 `calib.style` 存的是空串（界面「自动」），`calib_session_open` 只认 `term|rewrite|smart`，空值一律按 `term` 处理 → 提议器拿到「只准动名词」的口径；再叠加术语库为空，等于「允许改的地方一处都没有」。
- 修复：空样式改判 `smart`（先按库内热规则定名词，双语行允许逐句改写）；提示词里补「输出前逐条自检，不允许整块返回 `[]` 了事」。

**12.2 校准库从来没接上（v2 完全没读）**
- `glossary` 只在 `engine=delegate`（v3）会话里生成，v2 legacy 恒为 `[]`；主进程也没把 `VT_CALIB_KB` / `VT_PYTHON_ROOT` 传给 MCP 子进程 —— 磁盘上的 1462 条 `calib_sync_kb_base.json` 与 1463 条 `subtitle_learned_kb.json` 一条都没被读过。
- 修复：
  - `python/calib_mcp_server.py` 新增 `_kb_files()` / `_kb_entries()`（带 mtime 缓存）/ `kb_glossary()`：legacy 块上下文也按块内正文匹配「错形 → 官方名」，只收 `status=confirmed` 且长度 ≥4 的片段（两字通用词如「主题→动机」跨片套用风险太大，只在 `count≥3` 且 `sync` 时收），单块上限 40 条。
  - `apps/desktop/src/main/services/calib-job.ts`：MCP 子进程注入 `VT_PYTHON_ROOT=<serverPath 所在目录>`、`VT_CALIB_DATA_DIR=<该目录>/data`，库文件自动被发现。
  - `packages/calib-workflow/src/llm-proposer.ts`：提示词新增【校准库热规则（命中即替换，不得跳过）】与【片名线索（源字幕文件名，专名拼写以此为准）】；`ProposeInput` 增加 `sourceName`。
- 实测效果（同一 66 cue 片源）：`Fungal Riley Everlasting` → `Fungal Rule Everlasting Reaction`、`《阿尔孔骑士》的恩菲尔德` → `《明日方舟：终末地》`、`戏剧。` → `播放。`，改动 38 行/329 行（此前 34 行且多为同义抖动）。

**12.3 日志看不出「调了谁、用了什么库」**
- 新增 `propose` 事件（`CalibAgentEventType` 加 `propose`）：PROPOSE 收尾时带 `model` / `termHits` / `kbSource` / `proposed`，字幕页日志打印 `[提议] chunk-001 · 模型 deepseek-v4.1-flash-1017 · 术语库命中 N 条 · 改动 M 条`；模型名由 `calib-job-ipc` 从 `ai.textModel` 注入 `VT_CALIB_MODEL_LABEL`。
- 库里没有本片术语时会显示「术语库 0 命中」而不是假装命中——本次这个 Endfield 片源确实 0 命中，名词靠提示词里的片名线索 + 官方名核查完成。

**12.4 回归**
- 新增 `tools/calib-mcp/kb-glossary.test.ts`：legacy 会话块上下文必须带回热规则、过滤 `candidate` 与两字通用词、`kb.hits` 与 glossary 条数一致（1/1 通过）。
- 顺手修掉一处评测污染：`<原名>.calib.srt` 落在源目录后，E2E 用 `tools/fixtures/mode_pgr.srt` 直跑把产物写回 fixtures，`goldenFiles()` 多认一片源 → `test:eval:v3` 从 20 变 21。现在 `goldenFiles()` 排除 `*.calib.srt`，E2E 两次 start 都显式传 `outPath` 到临时目录。
- `tools/runtime/runtime.test.ts` 5/5、`tools/calib-workflow/workflow.test.ts` 4/4（含硬杀恢复、串并行一致性）全绿；`npm run gate:w8` **8/8 PASS**（2026-12-03T07:05:18Z）。
- 真实作业复测：`state=done`、2 chunks / 2 commits、产物落源目录、时间轴与序号 0 改动。

**12.5 日志把模型名报错（截图 9e73e104：日志 `模型 glm-4.7-flash`，设置页却是 `deepseek-v4.1-flash-1017`）**
- 结论：**没有调错模型**，错的是日志标签。桥接真正读的是 `<pythonRoot>/data/ai_config.json`（`model=deepseek-v4.1-flash-1017`），而标签原先取 `getConfig().ai.textModel` —— 那是已经迁移掉的旧 `config.json`，只剩 `DEFAULT_CONFIG` 的 `glm-4.7-flash`，于是日志报出一个根本没被使用的模型。
- 修复（让标签只能来自真相源）：
  1. `python/calib_mcp_server.py` 的 `--llm-chat` 回包新增 `model` 与 `usage`；
  2. `calib-llm.ts` 收到回包就写 `VT_CALIB_MODEL_LABEL`，`runner` 打 PROPOSE 事件时读它 —— 日志里的模型名从此必然是这次请求实际用的模型；
  3. `calib-job-ipc.ts` 新增 `resolveCalibModelLabel()`：先读 `ai_config.json`，再退 `settings.json`，绝不回落到旧 `config.json`。
- 顺带修掉「术语库 0 命中」的真正原因：`CalibJobService` 原来把 `VT_PYTHON_ROOT` 指到仓库 `python/` 目录，KB 不在那儿。现在新增 `dataDir` 选项，`calib-job-ipc` 传 `pythonRoot/data`，并显式找 `calib_sync_kb_base.json` / `subtitle_learned_kb.json` 注入 `VT_CALIB_KB`。
- 实测（真实 Key、真实字幕）：`[提议] 模型 deepseek-v4.1-flash-1017 · 术语库命中 0 条 · 改动 21 条`，`kbSource=D:\视频工具箱\data\calib_sync_kb_base.json`（文件已找到，本片确实 0 条热规则）。
## 12.6 思考链（thinking / reasoning）接通并在日志显示

- 问题：字幕校准跑起来后日志只有「提议 / 校验 / 提交」，看不到模型想什么；设置页的「思考模式 / 思考强度」也没有真正影响请求。
- Python 侧（`python/calib_mcp_server.py` 的 `_llm_chat`）：思考开关与强度按 `VT_CALIB_LLM_THINKING` / `VT_CALIB_LLM_EFFORT` → 请求体 → `ai_config.json` 的顺序取值；开启时请求体带 `enable_thinking: true` + `reasoning_effort`（`xhigh`/`max` 归到 `high`，空值不传）。端点回 400/422 时自动去掉思考参数重试一次，并把 `thinking` 置 false；回包新增 `thinking` / `reasoning` / `usage`。
- 接线（`calib-job-ipc.ts`）：新增 `readCalibThinkingPrefs()`，读设置页 `settings.json` 的 `calib.thinking`、`calib.reasoningEffort`（读不到才回落 `ai_config.json`，仍不碰旧 `config.json`），再由 `calibLlmEnv()` 注入 `VT_CALIB_LLM_THINKING` / `VT_CALIB_LLM_EFFORT`。
- 链路（`calib-llm.ts` → `calib-job.ts` → 渲染层）：桥接回包带 reasoning 时，经 `setCalibReasoningSink()` 交给 `CalibJobService.noteReasoning()`，向运行中作业发 `reasoning` 事件；`useSubtitleWorkspace.ts` 打印 `[思考] …`（最多 6 行 / 600 字，超出截断）。端点不接受思考参数时打印「端点不接受思考参数（enable_thinking），本次已退回普通调用」。
- 实测（`mode_wwoc.srt`，真实 Key）：
  - 作业跑通：`[final] done 1 1`；
  - 思考链正常回传并显示：`[思考] thinking=true 我们需要回答用户。需要判断哪些 cue 需要修改……`；
  - 同一轮的提议事件：`{"proposed":3,"model":"deepseek-v4.1-flash-1017","termHits":0,"kbSource":"D:\视频工具箱\data\calib_sync_kb_base.json"}`，模型名与设置页一致。
- 回归：`npm run build` 通过；`tools/runtime/runtime.test.ts` 5/5、`tools/calib-workflow/workflow.test.ts` 4/4、`tools/calib-mcp/kb-glossary.test.ts` 1/1 全通过。
- 提示：思考链是运行期信息，只在本次运行日志里；改了设置页的思考开关/强度需要重新发起一次校准才生效。

## 13. 上下文窗口自动匹配模型最大上下文（2026-12-22）

- 问题：设置页「上下文窗口」自动识别对 `deepseek-v4.1-flash-1214` 只显示 128K（来源 启发兜底），而模型官方上下文长度是 1M。
- 修复：`apps/desktop/src/shared/ai-model-caps.ts` 的 `FALLBACK_RULES` 按阿里云百炼模型信息页补齐长上下文系列——`deepseek-v4` / `deepseek-v4.1` → 1,000,000，`glm-5` / `glm-5.4` → 1,048,576，`qwen3.6+` / `qwen4` → 1,000,000（旧存量前缀值不变）；`contextLabel` 把 1,000,000 / 1,048,576 显示为 `1M`。
- 自动解析只在 `source=endpoint` 时信任发现快照；`source=fallback` 的旧快照不再钉死旧数字，按当前兜底表实时取值（`ModelServiceCard` / `readCalibContextTokens` 同口径），改表后无需重新「获取模型」。
- 运行时同口径：`engine/src/features/pipeline/agent_host_client.py` 的 `load_proposer()` 新增 `resolve_context_tokens()`（`ai.contextTokens` > `calib_context_tokens` > 端点快照 > 模型兜底表，与 TS 表同步）；实测 `deepseek-v4.1-flash-1214` 实际生效窗口为 1,000,000。
- 回归：`tools/settings/model-discover.test.ts` 10/10（新增 2 条）、`engine/tests/test_agent_host_client.py` 8/8。
- 修复（同日）：「上下文窗口」手动填 512000 后点保存提示「没有可提交的改动」——`runtime/config.ts` 的 `buildSettingsPatch` 只放行 string/boolean，number 型 `ai.contextTokens` 被整条丢弃；`readSnapshotValue` 读快照同样丢 number（保存成功后生效值仍回默认 0，永远是「有未保存的改动」）。两处改为放行 number；`settings-contract.test.ts` 补「手动覆盖 number 不被补丁/快照读写丢弃」用例。

## 14. 输出（单次上限）也自动匹配模型最高输出（2026-12-22）

- 问题：设置页「输出（单次上限）：不能大于 32768，当前是 65536」把整个校准组的保存锁死；同时被 32768 硬上限钳制的自动匹配值根本不是模型最高输出（`deepseek-v4.1-flash-1214` 官方最大输出 393,216，`qwen3.8-flash` 131,072，`qwen4-max` 262,144，`glm-5.4` 131,072）。
- 语义（与「上下文窗口」同口径）：`calibAdvanced.maxTokens = 0` 表示**自动**——跟随当前文本模型最大输出（同模型 `source=endpoint` 的 `maxOutputTokens` 优先，其次兜底表）；`>0` 为手动覆盖，允许区间放宽到 **512–1048576**（与桥接 / Python / Host 侧 1048576 绝对上限一致）。旧版固定默认值 32768 / 65536 不是用户手选，`config.ts` 加载时一次性迁成 0 并立刻写回磁盘（旧值 65536 从此不会再触发「不能大于」校验）。
- 两端兜底表补齐 `maxOutputTokens`：`ai-model-caps.ts` 的 `recommendOutputTokens` 不再钳到 32768（只钳到 `[512, 1048576]`）；新增 `autoOutputCaps()` / `endpointOutputCapOf()` 统一由 `ModelServiceCard`、`OutputCapRow`、主进程 `resolveCalibMaxOutputTokens()`、Python `agent_host_client.resolve_max_output_tokens()` 共用同一解析顺序（env 门禁 > 手动覆盖 > 端点快照（同模型 source=endpoint）> 兜底表 > 16384）。
- 顺带修掉一个让「端点 metadata」永远生效不了的 bug：`settings-store.ts` 的 `sanitizeAiDiscovered()` 只保留 `contextWindow` / `efforts`，把 `models[].maxOutputTokens` 丢掉了（发现服务明明解析到了也存不进快照）；`ai-discover.ts` 的 `source=endpoint` 判定也把「只有 `maxOutputTokens`」算作端点 metadata。
- 接线与放开：`calib.json` 字段 `calibAdvanced.maxTokens` max 32768→1048576、default 32768→0、note/chips 更新；`settings-v2.ts` 的 `clampCalibTokens` 允许 0=自动（正数夹到 512–1048576）；`defaults.ts` 默认 0；`calib-ai-config.ts` / `calib-job-ipc.ts`（`VT_CALIB_LLM_MAX_TOKENS`）/ `calib-llm.ts` 上限统一 1048576；`python/calib_mcp_server.py` 上限 1048576，且在端点 400/413/422 报错点名 `max_tokens` 时逐次减半重试（下限 1024）；`packages/agent-core/src/llm.ts` 的 `OpenAiCompatibleProvider` 同样在 `max_tokens` 被拒时减半重试并把上限记在本实例后续请求上（不改设置）；`engine/.../agent_host_client.py` 的 `load_proposer()` 读 `userData/config.json` 的 `calibAdvanced.maxTokens` 并解析（原来硬编码 32768）。
- 前端：「AI 校准」卡片里「输出（单次上限）」原位替换为 `OutputCapRow`（`SchemaGroupCard` 新增 `customRows` 按 key 原位渲染）：框里显示实际生效值，注记写明 `自动匹配 393216 · 来源 启发兜底` / `手动覆盖 xxx`，手动时提供「改回自动」；切换模型 / 获取模型后上下文与输出上限都归 0（自动），不再写死推荐数字。
- 实测（真实 `userData` 拷贝到临时目录）：`config.json` 的 `maxTokens: 32768` 加载 → 内存与落盘均变 `0`，自动解析 `resolveCalibMaxOutputTokens({env:{}}) = 393216`；手动 512 / 393216 原样生效。
- 回归：`tools/settings/model-discover.test.ts` 11/11（新增输出上限自动匹配 1 条）、`settings-v2.test.ts` 7/7、`config-v2.test.ts` 6/6、`tools/agent-core/llm-gateway.test.ts` 新增用例通过（另一条 `cacheObservable` 断言失败为既有 WIP，与本次无关）、`engine/tests/test_agent_host_client.py` 14/14、`test:ipc` 59/59、`schema-smoke.mts` PASS、desktop web `tsc --noEmit` 0 错（`tsconfig.node.json` 仅剩既有 lineage WIP 的 1 条报错）；`test:settings` 仍是原有 11 条既有失败（`calib-advanced.json` 桩 + `ai_config.json` 单源扫描，与本次无关）。
