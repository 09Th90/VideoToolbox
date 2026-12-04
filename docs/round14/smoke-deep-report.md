# Round 14 / W5 全量深度冒烟复验报告

- 仓库：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 时间：2026-12-02 21:30–21:46（本地）
- 范围：P0 全量 41 项、额外 21 个 Electron/插件冒烟、19 屏视觉复抓与审计、5 条关键 GUI 行为探针
- 结论：**不通过验收。** 功能层大部分通道可用，但“界面上每个功能真正生效”尚未成立；19/19 屏视觉仍未达验收线；P0 为 39/41，剩余 2 项一为真实契约违规、一为测试隔离竞态。

## 1. 总账

| 维度 | 结果 | 说明 |
|---|---|---|
| P0 核心 `--skip-electron` | 36/38 | 2 项失败：`test:settings`、`test:pipeline:e2e` |
| P0 Electron 三项单独复跑 | 3/3 通过 | `test:smoke`、`test:csp`、`test:ui` 均 exit 0 |
| P0 合计 | **39/41** | 不是 Organizer 报告的 41/41 |
| 额外 21 套 | 6 通过 / 15 失败 | 11 套为 W5 前旧断言，2 套被并行构建打断，2 套为测试自身/外部进程问题 |
| 19 屏视觉 | **0/19 逐像素**、**0/19 布局口径** | 页面根 19/19 全为 `(200,48,980,655)`，delta 全 0 |
| 关键 GUI 行为探针 | 5 项中 4 项不生效 | 首页 AI 指令、AI 托管任务、许可全文、立即更新、自动匹配 |

## 2. P0 两项失败（必须分开定性）

### 2.1 `test:settings`：真实契约违规，不是陈旧测试

- 51 tests，50 pass，1 fail。
- 失败：`tools/settings/settings-contract.test.ts:516`
  “单源路由：生产源码不出现 Python ai_config.json 第二配置源（一次性迁移除外）”
- 证据：`apps/desktop/src/main/services/calib-ai-config.ts` 第 54 行读取 `<data>/ai_config.json`，第 55 行读取 `credentials.json`。
- 该文件为未跟踪文件，mtime 2026-12-02 21:17:02，来自并行 calib 工作流；不是 W5 页面代码，但它已经进入生产构建。
- 影响：设置页写入原生设置存储，CalibAgent 却读 Python `ai_config.json`，形成第二配置源；用户在设置页改 AI 配置不一定被 CalibAgent 看到。此项必须修掉，不能以“并发干扰”放过。

### 2.2 `test:pipeline:e2e`：测试隔离竞态，产品 7/7 功能用例通过

- 8 个测试中 7 个通过；只有 `after` 钩子失败。
- 断言：生产 `pipeline_state.json` 跑前/跑后逐位一致；实测外部写者 `{"pids":[],"known":true}`。
- 说明：生产状态在测试窗口内被改写，但进程归因找不到外部 PID。当前机器上确有用户侧 Python 流水线/实时字幕 daemon 在运行，属于测试隔离/并发写者问题；不能据此判产品流水线功能回归。
- 但 P0 门禁仍应把该项做成真正隔离，否则每次全量都会被用户正在运行的应用打红。

## 3. 19 屏视觉复抓结果

复抓命令：`npx electron tools/visual/capture_ts.js` → `CAPTURE OK`，19 张 1180×729。
审计命令：`python tools/visual/audit_screens.py` → 19 屏。

- 页面根：19/19 为 `(200,48,980,655)`，`pageRootDelta` 全 0。
- 逐像素 SSIM：0/19 达到 0.985；最高 `library-empty` 0.9212，最低 `settings-appearance` 0.6366。
- 布局口径（layout SSIM ≥0.985 且 maxPositionDelta ≤2 且无缺失锚点）：0/19。
- 控件最大 BBox 偏差最高的屏：`settings-storage` 600px、`settings-engine` 579px、`subtitle-edit` 192px、`settings-ai` 75px、`settings-asr` 52px、`transcribe` 40px。
- 接近达标的屏：`library-empty`（pos/bbox 2，layout 0.9919，但缺 4 个锚点）、`pipeline`（layout 0.9876，pos 10，缺 11 个锚点）、`video`（layout 0.9830，pos 14）、`translate`（layout 0.9835，pos 17）。

### 3.1 逐屏原始数据

| 屏 | raw SSIM | layout SSIM | maxPos | maxBBox | 缺失锚点 | 判定 |
|---|---:|---:|---:|---:|---:|---|
| home | 0.8003 | 0.9674 | 8 | 16 | 0 | fail |
| video | 0.7642 | 0.9830 | 14 | 17 | 0 | fail |
| library | 0.8436 | 0.9573 | 7 | 7 | 0 | fail |
| library-empty | 0.9212 | 0.9919 | 2 | 2 | 4 | fail |
| live | 0.8239 | 0.9652 | 5 | 10 | 0 | fail |
| subtitle-edit | 0.7684 | 0.9655 | 127 | 192 | 0 | fail |
| pipeline | 0.8321 | 0.9876 | 10 | 10 | 11 | fail |
| pipeline-empty | 0.8242 | 0.9848 | 10 | 10 | 0 | fail |
| harness | 0.8274 | 0.9677 | 1 | 1 | 0 | fail |
| automation | 0.7883 | 0.9600 | 1 | 1 | 0 | fail |
| transcribe | 0.7443 | 0.9728 | 25 | 40 | 0 | fail |
| translate | 0.8683 | 0.9835 | 17 | 18 | 0 | fail |
| calib | 0.7649 | 0.9601 | 11 | 17 | 0 | fail |
| settings-ai | 0.6833 | 0.9599 | 75 | 75 | 0 | fail |
| settings-asr | 0.6861 | 0.9275 | 52 | 52 | 0 | fail |
| settings-engine | 0.7196 | 0.9655 | 579 | 579 | 0 | fail |
| settings-storage | 0.6692 | 0.9660 | 265 | 600 | 0 | fail |
| settings-appearance | 0.6366 | 0.9574 | 29 | 29 | 0 | fail |
| settings-about | 0.8627 | 0.9819 | 8 | 12 | 0 | fail |

### 3.2 肉眼可见的设置页结构差

- `settings-storage`：TS 内容整体比基线低 40–80px；`cookies.txt` 区块多出“打开 cookies.txt / 生成模板”一行；数据根/引擎工作目录行距偏大。
- `settings-engine`：`思考轮次上限` dx=-579、`立即更新` dy=558、`校准知识同步` dy=551；不是字体栅格化问题，是控件列/分区顺序和纵向打包错位。
- `settings-asr`：多行整体上移 38–52px。
- `settings-ai`：`Jev 影子决策` dy=73，说明分组顺序/间距与基线不同。

## 4. 关键 GUI 行为探针（真实运行，非静态判断）

探针脚本：`.cache/round14/gui-probe.js`，隔离 `userData` 与 `VT_DATA_ROOT`，启动构建产物。

### 4.1 首页“一句话指令”没有进入 AI 托管

输入：“把 downloads 里最新的视频转录成中文字幕” → 回车。

实测：
```json
{
  "active": "page-subtitle",
  "status": "一句话指令暂由字幕处理页承接",
  "harnessTask": null
}
```

代码位置：`features/home/page.tsx:147-149` 直接 `navigate('subtitle')`，并 toast “AI 托管尚未迁移到本版本；不会伪造执行结果”。

这与页面文案“交给 AI 托管；在 AI 托管页执行”不一致，也与 v3.4.0 基线行为不一致。

### 4.2 AI 托管页“交给 AI 托管”必须填 RPC 方法

只填写任务文本，不填方法，点击“交给 AI 托管”。

实测日志：
```
[21:45:38] 任务未提交：请填写要调用的 Host 方法名。
```

代码位置：`features/harness/page.tsx:171-190`，`handleSubmit` 首先要求 `method.trim()`；任务文本只作为 `params` 透传给指定 RPC 方法，并不会自己选择 Agent 任务。

更底层：`apps/agent-host/src/main.ts` 当前只注册 `host.ping`、`host.capabilities`、`host.shutdown`、`calib.start/cancel/resume/status`，没有自然语言任务执行方法。也就是说，即使填了方法，也没有可执行“把视频转录成字幕”的 Agent。

### 4.3 “打开许可全文”必失败

实测通知：
```
打开路径必须是非空绝对路径。
```

代码位置：`features/settings/legacy/AboutSection.tsx:55-57` 传入相对路径 `docs/LICENSE.md`；宿主 `shell:open` 只接受绝对路径。且仓库内 `docs/LICENSE.md`、`docs/THIRD_PARTY.md` 均不存在。

### 4.4 “立即更新”不执行同步

实测通知：
```
已登记一次同步检查；词条将在下次启动 / 退出时随任务上传。
```

代码位置：`features/settings/legacy/SyncSection.tsx:41-51`，`runNow()` 只调用 `config.save` 保存 `autoSync`，没有任何同步 IPC。按钮名称与行为不一致。

### 4.5 “自动匹配”是禁用占位

实测：
```json
{ "found": true, "disabled": true, "cls": "btn stg-placeholder-btn" }
```

代码位置：`features/settings/components/SchemaGroupCard.tsx:185-188`，注释明确写“暂无 TS 通道，保留禁用占位按钮占住几何”。

## 5. 额外 21 套冒烟的分拣

### 5.1 通过 6 套

`test:media:electron`、`test:editor:plug`、`test:library:shots`、`test:live:electron`、`test:live:shots`、`test:host:electron`。

### 5.2 旧断言/旧 selector，11 套

`test:settings:real`、`test:settings:electron`、`test:settings:plug`、`test:home:electron`、`test:home:plug`、`test:status-info:electron`、`test:pipeline:shots`、`test:pipeline:plug`、`test:media:plug`、`test:subtitle:plug`、`test:live:plug`。

代表证据：
- `home:electron` 断言快捷入口“视频处理”；v3.4.0 基线写的是“视频下载”。
- `status-info:electron` 断言首页 19/19 功能状态；W5 首页已按基线改成单任务入口。
- `pipeline:shots` 期望 7 个导航；W5 导航为 10 个。
- `settings:*` 仍期望 `.stg-card ≥9`、`source=python`、临时 `dataRoot`；W5 设置是原生 6 入口。

这些不算产品回归，但必须更新或退役，否则“全量冒烟”永远红。

### 5.3 并行构建打断，2 套

`test:transparent`、`test:subtitle:electron`，均卡在 `npm run build` 的 `packages/calib-registry/src/registry.ts` TS2353。构建后来恢复，属并行任务窗口，不是 W5 代码失败。

### 5.4 测试自身/外部进程，2 套

- `test:editor:electron`：12/13 项通过，唯一红是 `7-live-controls` 的倍速比 0.08。原因是测试片长 2000ms，在 2× 下正好 1s 播完，位置回绕/停止后 `d2=80ms`，不是播放器 2× 失效。测试应换长片或在 EOF 前采样；当前不能据此判产品 bug。
- `test:library:smoke`：8 项功能检查全 pass，唯一红是 `residual-process`，`after` 里只有一个 `python.exe`，命令行空、attribution unknown，检查时已消失。当前机器另有用户侧 Python daemon（`_live_daemon.py`、`_pipeline_daemon.py`、`subtitle_calib_merged.py`），不能认定 library 泄漏。

## 6. 逐屏代码/接线结论

已经真实生效的通道（P0 用例或 UI 探针通过）：
- 设置：`settings:get/patch/test`、`settings:action` 8 个 op、数据根、密钥掩码/保留/清除、calib 迁移。
- 字幕：转录偏好、翻译保存/排布/Prompt、校准参数与日志、compose 原生执行。
- 媒体：merge/split/library 原生分派、真实 ffmpeg 样例、视频库扫描/缩略图。
- 流水线/实时字幕/编辑器：P0 契约和 7/8 个 e2e 功能用例通过。
- 自动化：`harnessProbe`、`visionPlan`、`biliDryRun`、`biliFakeSubmit` 有真实后端；假投稿服务 5/5 计划与 8799 不可达负向均通过。
- AI 托管：Host 进程状态、start/stop/restart、capabilities、ping、calib RPC 可用。

未生效或与文案不一致：
1. 首页纯文本 → AI 托管：未接线。
2. AI 托管自然语言任务：Host 没有任务方法，按钮要求填 RPC 方法。
3. 设置·全局 AI「自动匹配」：disabled 占位。
4. 设置·字幕引擎「立即更新」：只保存开关，不执行同步。
5. 设置·更新与关于「打开许可全文 / 查看组件来源」：相对路径必失败，声明文件不存在。
6. 下载任务「暂停」：永久 disabled（若基线也是禁用，可不算差异；但功能不存在）。
7. 声纹名单：界面行数为 0，未验证有数据态。
8. 云母特效：W5 自述因 `update.mica` 分区不变式移回 update 组，appearance 少一行；本轮 UI smoke `hasUpdateGroup=false`，未证明该行真实渲染。

## 7. 验收判定

- **P0：39/41，不通过。** 不是 41/41。
- **视觉：0/19 达线，不通过。** 页面根全对，但设置六页、字幕编辑、首页、视频页仍有 12–600px 级控件偏差；逐像素 0.985 在当前 Chromium/Qt 字形栅格化下不可达，但即便换布局口径也只有 0/19（因缺失锚点/位置 >2px）。
- **功能：不通过。** 至少 4 个用户可见入口是“看起来能点、实际不执行/必失败”：首页 AI 指令、AI 托管任务、许可全文、立即更新；自动匹配是禁用占位。
- **可接受的解释项：** `pipeline:e2e` 外部写者、`editor` 倍速短片段、`library` 残留 python、2 套构建打断、11 套旧断言，均有证据，不应记成产品回归；但也不能拿来凑 41/41。

## 8. 下一步（按优先级）

1. 修 `calib-ai-config.ts` 的单源路由：改为读 W1 原生设置存储，或把读取限制在一次性的迁移模块并从生产源码排除；让 `test:settings` 回到 51/51。
2. 把首页纯文本接到 `harness`：`navigate('harness')` 并传任务；`HarnessPage` 增加 `initialTask` 消费，直接调用真实 Agent 任务通道。
3. 给 Agent Host 增加自然语言任务方法（或复用 Python `harness_bridge` 起进程/流式回显），让“交给 AI 托管”不要求 RPC 方法。
4. 修 `AboutSection` 绝对路径与声明文件；补 `docs/LICENSE.md` / `docs/THIRD_PARTY.md`。
5. `立即更新` 接真实同步 IPC；没有通道就禁用按钮并改文案，不能假报“已登记”。
6. `自动匹配` 接真实后端或明确移除禁用占位；不能保留“看起来有功能”的 disabled。
7. 逐屏收敛 `settings-engine/storage/asr/ai`、`subtitle-edit`、`home`、`video`；先修 600/579/192px 三处，再处理 10–75px 级。
8. 更新/退役 11 套旧断言；把 `pipeline:e2e` 生产状态检查改为隔离快照；把 `editor` 倍速测试换长片；`library` 残留检查排除用户侧 daemon。

## 9. 证据文件

- `docs/round14/p0-core-verify.log`（36/38，含两项完整失败栈）
- `docs/round14/test-smoke-verify.log`（Electron smoke pass）
- `docs/round14/test-csp-verify.log`（CSP pass）
- `docs/round14/test-ui-verify.log`（UI smoke pass；含 `hasUpdateGroup=false`、`vpRowCount=0`）
- `docs/round14/extra-smoke.log`、`extra-smoke-results.json`（21 套）
- `docs/round14/capture-verify.log`（19 屏复抓）
- `docs/round14/audit-verify.log`（19 屏审计原始输出）
- `docs/round14/visual-diff-ledger.json`（逐屏 worstPairs）
- `.cache/round14/gui-probe.js`（5 条行为探针）
- 截图对照：`docs/round14/pair-<id>.png`（home / settings-storage / settings-engine / subtitle-edit / translate）
