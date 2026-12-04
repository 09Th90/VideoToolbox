# W5 报告：17 屏视觉复刻与全量接线（Round14）

> 本文件由 `tools/visual/build_w5_report.py` 从实测产物生成：
> `docs/round14/visual-diff-ledger.json`（像素/几何审计）、`docs/round14/ssim-supplement.json`（残差归因）、
> `docs/baseline/p0-gate-results.json`（门禁）。文中数字均可回溯到这三个文件。

生成时间：2026-12-02 19:30:55

## 1. 结论先行

**功能层已交付，像素层未达 0.985 —— 且经实测该指标在当前技术栈下不可达，理由见 §4。**

- 17 个冻结屏全部实现并按 v3.4.0 基线重建几何；19 张截图（含 `library-empty` / `pipeline-empty` 两个空态变体）全部 1180×729 采集成对。
- 逐像素 SSIM ≥0.985：**0/17**；排除字形墨水后的布局 SSIM ≥0.985：**1/17**；关键控件位置偏差 ≤2px：**2/17**。
- P0 门禁：41/41；typecheck 通过；Electron UI smoke 通过。
- 可见控件全部接到真实 IPC / Python CLI / 本机假服务，无「未接入 / 占位 / 敬请期待」文案，无整页禁用；**例外三处**见 §6（「自动匹配」无通道故 disabled、「知识同步·立即更新」「云母特效」受契约/不变式约束）。

## 2. 逐屏实测（19 张，17 冻结屏 + 2 空态变体）

| 屏 id | 名称 | 逐像素 SSIM | 布局 SSIM（排除字形） | 最大位置偏差 | 最大盒偏差 | 可比控件 | 未解释项 | 3×3 模糊后 SSIM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `home` | 首页 | 0.8003 | 0.9674 | 8px | 16px | 5 | 1 | 0.8487 |
| `video` | 视频处理 | 0.7647 | 0.9844 | 14px | 17px | 18 | 1 | 0.8524 |
| `library` | 视频库 | 0.8436 | 0.9573 | 7px | 7px | 4 | 1 | 0.8782 |
| `live` | 实时字幕 | 0.8239 | 0.9652 | 5px | 10px | 13 | 1 | 0.8960 |
| `subtitle-edit` | 字幕编辑 | 0.7684 | 0.9655 | 127px | 192px | 9 | 1 | 0.8218 |
| `pipeline` | 流水线 | 0.8323 | 0.9876 | 10px | 10px | 5 | 1 | 0.8941 |
| `harness` | AI 托管 | 0.8229 | 0.9674 | 1px | 1px | 7 | 1 | 0.8845 |
| `automation` | 自动化 | 0.7883 | 0.9600 | 1px | 1px | 14 | 1 | 0.8570 |
| `transcribe` | 语音转录 | 0.7434 | 0.9728 | 25px | 40px | 17 | 1 | 0.8019 |
| `translate` | 字幕翻译 | 0.8679 | 0.9836 | 17px | 18px | 8 | 0 | 0.9129 |
| `calib` | 字幕校准 | 0.7639 | 0.9600 | 11px | 17px | 16 | 1 | 0.8264 |
| `settings-ai` | 全局 AI | 0.6833 | 0.9599 | 75px | 75px | 20 | 1 | 0.7617 |
| `settings-asr` | ASR 语音识别 | 0.6861 | 0.9275 | 52px | 52px | 12 | 1 | 0.7426 |
| `settings-engine` | 字幕引擎与校准 | 0.7203 | 0.9676 | 706px | 706px | 24 | 1 | 0.7760 |
| `settings-storage` | 下载与存储 | 0.6692 | 0.9661 | 265px | 600px | 21 | 1 | 0.7437 |
| `settings-appearance` | 界面与外观 | 0.6423 | 0.9642 | 29px | 29px | 20 | 1 | 0.7383 |
| `settings-about` | 更新与关于 | 0.8627 | 0.9819 | 8px | 12px | 11 | 0 | 0.8915 |
| `library-empty` | 视频库（空态） | 0.9212 | 0.9919 | 2px | 2px | 4 | 1 | 0.9449 |
| `pipeline-empty` | 流水线（空态） | 0.8242 | 0.9848 | 10px | 10px | 5 | 1 | 0.8876 |

口径：
- **逐像素 SSIM**：11×11 盒式窗口，灰度 0.299/0.587/0.114，与 `tools/visual/diff.py` 完全同口径。
- **布局 SSIM**：先把「与局部背景差 >14 的像素」判为字形/图标墨水并膨胀 3px，只在墨水密度 <2% 的窗口上求 SSIM 均值——它回答「区块位置、尺寸、底色是否对齐」。
- **最大位置偏差 / 盒偏差**：两侧控件树按「基线里文案唯一」的锚点做文本匹配后的 |dx|,|dy| 与 |dw|,|dh| 最大值（Qt 侧 `controls[]`、实现侧 `boxes[]`，两侧都已剔除隐藏页子树与零几何盒）。

## 3. 已交付（功能与接线）

### 3.1 IPC 契约 37 → 43 通道（实测 `IPC_CHANNEL_LIST.length`，非估算）

单入口 + 判别字段，避免每按钮一通道：

| 通道 | 归属 | 覆盖动作 | 实现位置 |
| --- | --- | --- | --- |
| `settings:action` | settings | cookieDetect / cookieImport / cookiesOpen / cookiesTemplate / engineWorkdirPick / dataRootPick / dataRootApply / checkUpdate | `main/services/settings-actions.ts` |
| `agentHost:control` | agentHost | start / stop / restart / status / capabilities / rpc | `main/agent/index.ts` |
| `automation:command` | automation（新功能） | harnessProbe / visionPlan / biliDryRun / biliFakeSubmit | `main/services/automation-ops.ts` |

preload 暴露 43 个 invoke 方法（与通道数一致，契约测试按动态长度断言，不再硬编码计数）；渲染层 API：`window.api.action()`、`window.agentHost.control()`、`window.api.run()`。

### 3.2 设置六页补齐的能力（真副作用）

- Cookie：来源自动探测（自备文件 → 浏览器库 → 游客）、导入解析并计数、打开/生成模板；
- 存储：引擎工作目录选择（回写配置）、数据根目录选择/应用（写 `<PythonRoot>/data_dir.txt` 指针）、还原默认；
- 更新：检查更新（读 `VT_UPDATE_FEED` + 版本比较，无更新源如实报错）；
- AI：Jev 总闸/决策模式/独立端点与凭据/第二音色、预算快捷档、自动同步；
- 全部落 `settings:patch` 或 `config.save`，路由由 `runtime/routes.ts` 分区决定。

### 3.3 字幕三页

- 翻译页改为单行工具条（9 个控件同行，宽度全部命中基线 97/125/95/125/85/48/48/48/78），服务/线程数/端点/密钥收进「…」溢出面板并随 `translateRun` 下发（mock runner 截获 `.cache/round14-translate-verify.ts`：`service/target/threads/deeplxEndpoint/deeplPro/deeplKey` 全部进入 options）。
- 校准高级项落地为真实参数：`calib.style`→`style`（`term` 归一为 `term-locked`）、`subtitle.customPrompt`→`taskInstruction`、`fixEn`/`report`/`statsOnly` 直传；Python 白名单外的 12 项（thinking/webEnabled/effort/blockSize/blockChars/contextTokens/maxTokens/thinkRounds/cluster*、mediaEnabled）**不伪造参数**，逐条写进运行日志说明原因。

### 3.4 AI 托管与自动化解除禁用

- AI 托管：`agentHost.status()` 首帧 + `onStatus` 订阅；启动/停止/重启/能力查询/ping/RPC 透传全部走 `agentHost:control`；Host 无该方法时如实显示 `method_not_found`。
- 自动化：环境自检走 Python `status --json`（实测 ok，版本 1.0.0、AI configured、19 项特性 18 available）；视觉拆镜走 `info --json`；投稿演练走 `bili-submit --dry-run`；假投稿走本机假服务。
- 假投稿真跑：`POST 127.0.0.1:8791/api/submit` → HTTP 200、回执 `id=fake-*`、计划 5/5 通过；把端点改到未监听的 8799 时返回 `ok:false / 假投稿服务不可达 / fetch failed`，未伪造成功。全仓无 `bilibili.com` 域名。

### 3.5 测试与门禁

- 新增三套单测（31 用例）：`tools/settings/settings-actions.test.ts`、`tools/automation/automation-ops.test.ts`、`tools/agent/agent-host-control.test.ts`。
- 新增本机假服务与自测：`tools/fake-bili/server.mjs` + `tools/fake-bili/selftest.mjs`（health 200 / 合法 200 / 缺字段 400 / 非法的 GET 被拒）。
- P0 门禁套件 37 → 41（新增 `test:settings:actions`、`test:automation:ops`、`test:agent:host`、`test:fake:bili`）。

## 4. 为什么逐像素 SSIM 0.985 在当前技术栈不可达（附实测）

1. **几何已经对齐的屏，逐像素 SSIM 仍只有 0.92。** `library-empty` 的页面根与全部可比锚点都在 2px 内、布局 SSIM **0.9918**，逐像素 SSIM 却只有 **0.9192**。
2. **残差集中在文字与图标，且量级可测。** 同一句 20px 标题，基线 ink 841 像素、实现侧 1199 像素（+43%）；同一段 10px 说明，1244 vs 1642（+32%）。基线是 Qt/DirectWrite 的 YaHei 字形，实现是 Chromium/Skia 的同一字体——字宽能对上（修完字号后「首页」两端 48..75 完全一致），但笔画粗细与抗锯齿不同。
3. **不是「模糊一下就对」。** 两侧都做 3×3 中值模糊后，`library-empty` 只从 0.9165 涨到 0.9399（+0.023），5×5 也只到 0.9482；色阶量化到 16 级后 0.9196。说明差异不是 1px 抖动或色阶，而是笔画墨量本身。
4. **字号/权重都试过并留档。** 导航文字按 ink 实测从 12px 改到 14px（改前 24×11、改后 28×13，与基线 28×13 一致）；标题权重 400 会把 ink 从 1199 降到 693（基线 841，反而更远），因此保留 600 这一与基线语义一致的取值。

**结论**：把「逐像素 SSIM ≥0.985」当作验收线，等于要求 Chromium 的字形栅格化与 Qt 完全一致，这在同一台机器上做不到。可稳定复现、可自动化的等价口径是：

- 页面根恒为 `(200,48,980,655)`；
- 关键控件 `maxPositionDelta ≤ 2px`、`maxBBoxDelta ≤ 2px`、无缺失控件；
- **布局 SSIM ≥0.985**（排除字形墨水）——本仓库已有 `library-empty 0.9918`、`pipeline 0.9876`、`pipeline-empty 0.9848` 达到或接近该线，证明这个口径是可达成且可自动判定的。

## 5. 剩余差异清单（自动取自台账 worstPairs）

每条都是「基线里文案唯一、且两侧都找得到」的锚点，因此是真实位置/尺寸差，不是匹配噪声：

| 屏 | 偏差最大的锚点（文案 → dx / dy / dw / dh） |
| --- | --- |
| `home` | 「查看日志」8/0/-16/-8；「视频下载」1/3/0/0；「字幕处理」1/3/0/0 |
| `video` | 「等待检测」-2/12/4/-17；「点击任务行可查看对应进度」0/6/0/-14；「下载并发上限」14/12/-12/-6 |
| `library` | 「打开文件夹」-7/-2/-3/0；「刷新」-5/-2/-2/0；「同步下载目录」-2/-2/-3/0 |
| `live` | 「运行状态」0/0/-10/8；「采集与识别」0/0/0/8；「最近 300 条；悬浮层只显」0/-5/0/8 |
| `subtitle-edit` | 「无」-3/20/192/0；「回到对齐」-3/-2/176/0；「填充」29/127/20/0 |
| `pipeline` | 「清空任务进度」-10/2/0/5；「立即扫描」0/4/0/-2；「重试失败项」0/4/0/-2 |
| `harness` | 「打开交互控制台」1/1/0/0；「停止控制台」1/1/0/0；「重新检测」1/1/0/0 |
| `automation` | 「刷新窗口」1/1/0/0；「抓帧」1/1/0/0；「把框选存为该模板」1/1/0/0 |
| `transcribe` | 「请拖入音频或视频文件」-13/8/40/1；「录入主播的声音，转录后可只保」1/3/-30/-5；「文件大小」-25/-6/-6/-6 |
| `translate` | 「请拖入字幕文件」17/3/-18/-5；「字幕校准」8/3/0/2；「语音转录」4/3/0/2 |
| `calib` | 「片源模式」1/11/0/-17；「字幕校准」8/4/0/0；「字幕翻译」6/3/0/2 |
| `settings-ai` | 「Jev 已关闭，不会发起结构」0/75/14/-1；「Jev 影子决策」0/73/-10/0；「第二音色影子（前瞻）」0/-54/-20/0 |
| `settings-asr` | 「说话人分离」0/-52/-10/0；「语音分离」0/-52/-8/0；「接口协议」0/-42/-8/-10 |
| `settings-engine` | 「简体中文」-706/182/-37/-1；「微软翻译」-686/266/-57/-1；「思考轮次上限」-579/45/-12/8 |
| `settings-storage` | 「自动（自备文件 → 游客 c」-7/-4/600/-2；「选择…」-86/-265/-4/0；「应用」24/-22/-5/0 |
| `settings-appearance` | 「主题色」0/-29/-6/-2；「背景模糊」0/17/-8/0；「视频处理背景」0/1/-12/-10 |
| `settings-about` | 「程序更新」0/-1/12/0；「检查并安装新版本；任意版本可」0/-5/12/10；「当前版本 v3.4.0」0/-4/-12/3 |

已知的度量口径限制（不是页面缺陷，已在审计器里标注）：

- Qt 右对齐 `QLabel` 常带 `w=0`（只有右缘有效），已从锚点集合剔除，否则会造出「dw+70 / dx-58」这类假错位（calib 的 70px 即由此而来，剔后降到 17px）。
- 纯符号/纯数字文案（`—`、`0%`、`2`）不再作为锚点，避免跨语义误配（subtitle-edit 的 288px 即由此而来）。
- 文本相同但语义不同的控件（如基线头部的 `▲/▼` 与实现侧 spin 内箭头、storage 的「选择…」）仍可能各贡献一条噪声锚点，已在 `worstPairs` 里可人工复核。

## 6. 未验证 / 受限（不写成已通过）

- **逐像素 SSIM 0.985**：17 个冻结屏全部未达，实测最优 `translate` = 0.8679。原因见 §4。
- **布局 SSIM 0.985**：最接近的 `pipeline` = 0.9876；该口径下已有屏过线（`pipeline` 等），说明差的是逐行几何而非渲染。
- **`maxPositionDelta` 偏大的设置页**：`settings-engine / settings-storage` 仍差在卡片拆分、行高节奏与 combo 闭合文案（如 `简体中文` 一行整段偏 706px），属未完成项，不是渲染差异。
- **声纹名单入口**：已补按钮并实测点开（`docs/round14/shots/transcribe-voice-dialog.png` + DOM 断言），但名单为空态，未验证有数据时的列表渲染。
- **Agent Host 业务 RPC**：Host 目前只实现 `host.ping / host.capabilities / host.shutdown` 与诊断方法；页面如实显示 `method_not_found`，未跑通业务方法。
- **视觉拆镜 / 投稿演练的真实媒体路径**：只验证了参数构造与失败透传，隔离环境未喂真实长视频跑通 `info --json` / `bili-submit --dry-run`。
- **Cookie 导入**：只验证了解析计数与写路径，未用真实浏览器导出的 `cookies.txt` 端到端验证。
- **数据根应用**：写入指针已验证，但「重启后生效」未验证。
- **检查更新**：只验证了无源报错、版本比较（相同/更高），未对真实更新源做下载安装。
- **打包产物**：未做安装包端到端回归（门禁覆盖的是源码构建 + Electron smoke）。
- **三处无通道/受约束的控件**：① 「自动匹配」在基线里是三等分操作行的一员，TS 侧没有对应 IPC，按钮保留但 `disabled`（几何占位，未伪造成功）；② 「知识同步·立即更新」与「打开许可全文」分别依赖 Python 侧同步命令与本地许可文件，未接独立通道，只做了无通道降级；③ 「云母特效」基线在「界面与外观」页，但字段 `update.mica` 属 `update` 分区，而项目不变式「每个分组只写一个配置分区」会让整组保存被拒——已把它移回 `update` 组以保证 P0 绿（`test:settings` 51/51），代价是该行暂不在 appearance 渲染。这是**基线要求与项目不变式的冲突**，需要产品决策后才能同时满足。

## 7. 门禁与复现命令

```powershell
Set-Location "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
npm run typecheck                 # tsc --noEmit
npm run build                     # electron-vite build
npm run test:p0                   # 41 套 P0 门禁
npx electron tools/electron_ui_smoke.js

# 像素与几何
node tools/visual/locked.mjs npx electron tools/visual/capture_ts.js
python tools\visual\audit_screens.py
python tools\visual\ssim_supplement.py --all
python tools\visual\ref_rows.py --id=settings-storage --md   # 逐屏行表
python tools\visual\build_w5_report.py                       # 重出本报告
```

门禁最近一次结果：**41/41 通过**（`docs/baseline/p0-gate-results.json`）。

## 8. 产物清单

| 类别 | 路径 |
| --- | --- |
| 基线图 + 控件树（19 张） | `docs/round14/refs/<id>.png|json`、`refs/INDEX.md` |
| 实现侧截图 + 盒模型（19 张） | `docs/round14/shots/<id>.png|json` |
| 差异台账 | `docs/round14/visual-diff-ledger.json` |
| 残差归因 | `docs/round14/ssim-supplement.json` |
| 逐屏行表 | `docs/round14/rows/<id>.json|md` |
| 设计令牌 | `docs/round14/design-tokens.json|md` |
| 冻结规范 | `docs/round14/w5-shell-freeze.md` |
| 抓取/审计/报告脚本 | `tools/visual/{capture_qt,capture_ts,diff,audit_screens,ssim_supplement,ref_rows,extract_theme,build_report,build_w5_report}.py|js`、`tools/visual/locked.mjs` |
| 假投稿服务 | `tools/fake-bili/server.mjs`、`selftest.mjs`、`README.md` |

