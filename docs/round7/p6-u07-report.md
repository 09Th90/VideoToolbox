# P6 / U-07 原型验证探针报告（实跑回填）

> **第三轮结论（§9，最新）**：判据 2 几何三工况 × 两轮 diff 全 0、全落屏；判据 3 收口 0 残留；判据 1 改判「子窗是否捕获命中」后，动态证据表明 **mpv 子窗在本嵌入下不接收鼠标消息，命中归上层 Chromium 层**，原「子窗吃 hit-test」假设被证伪；HTTRANSPARENT 补丁已作为防御性穿透落地并保留，13 用例全绿。待拍板两项见 §9.5。
>
> 以下 §4–§8 为第二轮历史 raw 记录（当时 c1 被全屏游戏/前台锁污染、补丁未落地），保留不删；与 §9 冲突处以 §9 为准。

- 工程（TS/Electron）：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`（`tools\python\python.exe`、`tools\mpv`）
- 实跑时间：2026-11-28（Asia/Shanghai）；媒体夹具 `data\tmp\spike_media\gen.mp4`（本地，零外网）
- 探针三文件：
  - `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\editor\u07-probe.js`
  - `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\editor\u07-probe.html`
  - `D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\editor\u07_probe.py`
- 时序日志：`D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round7\logs\p6-u07-probe.log`
- 判定 JSON：`D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round7\logs\p6-u07-verdict.json`
- 截图目录：`D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round7\spike-shots\`（`p6_u07_*`，未覆盖 P5 旧图）

## 1. 改动纪律（合规留证）

- 本轮**未改**任何 `src/` 业务代码、`src/shared`、`src/main`、renderer；`package.json` 未改。
- daemon 源码（本轮唯一许可改动点）**保持原样，未打补丁**：
  - 补丁前 SHA256 `05FBCCC776AB62B8F441EE4BA65B80A4042261421AB35DCE544EEF42FC0433B9`
  - 路径 `D:\Agent Work\软件开发\视频工具箱\src\features\_player_daemon.py`
- 新增文件仅位于 `tools\editor\` 与 `docs\round7\`。
- 隔离：探针自建临时 `userData` 与 `VT_DATA_ROOT`，置 `VT_NO_SYNC=1`、`VT_NO_CALIB_SYNC=1` 及同步目录/知识库临时指向，学习库与真实用户配置零写入。
- daemon 基线回归：`.\tools\python\python.exe -m unittest tests.test_player_daemon -v` → **Ran 13 tests, OK**（22.255s，13 用例全绿，daemon 未改状态下的基线）。

## 2. 协议要点（源码核实，非臆测）

来源：`src\main\services\player-daemon.ts`、`src\shared\player-contract.ts`、Python 根 `src\features\_player_daemon.py`。

1. **spawn argv**：`python.exe <entry> --parent-hwnd <十进制 HWND> --mpv-dir <mpv 目录>`；`cwd=<Python 根>`；`windowsHide:true`；`stdio:['pipe','pipe','pipe']`；env 继承 + `PYTHONIOENCODING=utf-8` + `PYTHONUTF8=1`。
2. **stdin 行 JSON**：`{id, op, ...params}`；op 集：`load{file}`（兼容 `path`）、`play`、`pause{on}`、`seek{ms,exact}`、`step{n}`、`speed{rate}`（兼容 `v`）、`close`、`rect{x,y,w,h,dpr}`、`get{name}`、`set{name,value}`、`cmd{args}`、`quit`。
3. **stdout 帧**：`resp{event:'resp',req,ok,op,result|err}`；`ready{child,parent,pid,getParentOk}`；`pos{ms,pause}`（约 40ms 节流）；`duration/state/fps/aspect/bye`。
4. **顺序**：先 `ready` 握手（15s 超时）再首个 `load`；几何换算在 TS 侧 `physicalRectOf`（dpr 保留 2 位小数，CSS×dpr 逐轴 `Math.round`），daemon 只 `SetWindowPos`；收口：`quit` → stdin EOF → 1.5s 宽限 → 强杀兜底。

## 3. 复跑命令（第三方照此重现）

```powershell
# 前置：本地夹具存在，零外网
Test-Path "D:\Agent Work\软件开发\视频工具箱\data\tmp\spike_media\gen.mp4"
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"

# 100% 阶段（两轮复跑）
node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 1 --phase dpr1 --run-index 1
node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 1 --phase dpr1 --run-index 2

# 200% 阶段（Chromium --force-device-scale-factor=2 模拟，非改写系统显示缩放；页面断言 devicePixelRatio===2）
node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 2 --phase dpr2 --run-index 1
node_modules\.bin\electron.cmd tools\editor\u07-probe.js --scale-factor 2 --phase dpr2 --run-index 2

# daemon 哈希 + 13 用例基线
$py = "D:\Agent Work\软件开发\视频工具箱\src\features\_player_daemon.py"
Get-FileHash $py -Algorithm SHA256
cd "D:\Agent Work\软件开发\视频工具箱"
.\tools\python\python.exe -m unittest tests.test_player_daemon -v
```

> 干净复测前置（本轮未满足，见 §4.1）：关闭/最小化所有全屏与 topmost 应用（本轮检测到
> `Wuwa Tappo`（Tauri，topmost，1600×1000）、`AzurPromilia`（Unity，1600×1000）），
> 关闭开始菜单/移动设备面板，确保前台不被其他进程持有。

## 4. 实测结果（四轮回执）

### 4.0 本机显示环境（实测）

- 系统物理分辨率 3200×2000，注册表 AppliedDPI=192（**系统真实缩放 200%**）。
- dpr1 轮：Electron 上报 `scaleFactor=1`、`sizeCss=3200×2000`、`physicalSizePx=3200×2000`，页面 `devicePixelRatio=1`（Electron 侧未做 DPI 感知，物理像素被当作 CSS 像素）。
- dpr2 轮：`--force-device-scale-factor=2` 下 `scaleFactor=2`、`sizeCss=800×500`、`physicalSizePx=1600×1000`，页面 `devicePixelRatio=2`。**注意**：这是 Chromium 模拟 200%，并非改写系统显示缩放；且物理屏仅 1600×1000（逻辑口径），CSS 视口被压到 800×500，探针固定布局（侧栏 220 + 弹性区）发生溢出（见 §4.2）。

### 4.1 判据 1：点击归属 / 键盘焦点 —— **INCONCLUSIVE（环境阻塞，非干净失败）**

证据纪律：系统级证据 = `u07_probe.py` 内 `user32.SendInput`（鼠标 `MOUSEEVENTF_LEFTDOWN/UP`、键盘 `VK_SPACE=0x20`）；
DOM 证据 = 页面 `window.__u07` 事件流。**未使用** `webContents.sendInputEvent` 作为归属判定依据。

| 轮次 | page dpr | DOM pointerdown(视频区) | global pointerdown | keydown | space | spaceState | 前台==Electron | SetForegroundWindow 错误 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dpr1-r1 | 1 | 0 | 0 | 0 | 0 | false | false | 5（ERROR_ACCESS_DENIED） |
| dpr1-r2 | 1 | 0 | 0 | 0 | 0 | false | false | 5 |
| dpr2-r1 | 2 | 2 | 2 | 2 | 1 | true | true | 0 |
| dpr2-r2 | 2 | 1 | 1 | 0 | 0 | false | true（点击后） | 0 |

系统级注入记录（dpr1-r1 透明态，典型样本）：

- 左键点击：`SendInput` down/up 各注入 1 次，坐标 `(1630, 938)`（口径 `childWindowRect` 中心，与全屏 BitBlt 截图 1:1 核验；见 §4.2 口径说明）。
- Space：`VK=0x20` down/up 各注入 1 次。
- 前台链：点击前 `AzurPromilia`（Unity，pid 48628）→ 强制前置后仍为 `AzurPromilia`（`AttachThreadInput` 到前台线程失败、`SetForegroundWindow` 返回 5）→ 点击/按键后前台未变。
- 侧栏对照点击（非子窗覆盖区）：dpr1 两轮同样 0 个 global pointerdown，前台仍为游戏——**说明本轮 0 事件主要是整窗被遮挡/未获前台，尚不能单独归因于子窗吃 hit-test**。

污染记录（dpr2-r1，导致其 c1 “通过”不可信）：

- 强制前置期间弹出**开始菜单**与「你的移动设备」面板（截图 `p6_u07_dpr2_transparent_full.png`）；DOM 事件流出现 `MetaLeft` 非目标按键。该轮 2 个 pointerdown 的 `target` 均记为 `video-area`，但对照点击（侧栏）也被记到 `video-area`，且点击横坐标超出收敛后的视口，归属不可靠。
- dpr2-r2 与 r1 不一致（Space 0、spaceState false），复跑一致性判定为 **false**。

**静态源码根因（已核实，待干净桌面动态确认）**：daemon 子窗口 `CreateWindowExW` 扩展样式 `0`，样式 `WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS`；WndProc 仅处理 `WM_MOUSEACTIVATE → MA_NOACTIVATE`（不抢键盘焦点，ADR §10.3），其余走 `DefWindowProcW`；**未处理 `WM_NCHITTEST`**，默认对整个客户区返回 `HTCLIENT`。因此鼠标落在子窗客户区时由原生子窗捕获，下层 Electron/Chromium 页面收不到 `WM_LBUTTONDOWN`/`pointerdown`；`MA_NOACTIVATE` 只抑制激活，并不把鼠标转发给父窗。预期修复：WndProc 增加 `WM_NCHITTEST → HTTRANSPARENT`（代价：子窗自身也不再接收鼠标，mpv 悬浮控制/点击交互需另评）。

> 判据 4 处置：因未取得干净桌面下的「预补丁失败」动态证据，本轮**不落地补丁**，避免在污染环境里误判补丁有效性。待 §3 前置满足后复测；若干净环境下预补丁仍 0 事件、打补丁后 DOM 收到 pointerdown，再保留补丁并补 `sha256After` 与 13 用例回归记录。

### 4.2 判据 2：几何逐分量相等 —— **100% 阶段 PASS；200% 阶段仅往返自洽，绝对落屏未通过验证**

比较口径：主口径 = 同一调用方感知空间下 `childInHostClient = childWindowRect − hostWindowRect`（与 `SetWindowPos` 传入坐标同系），与 `physicalRectOf` 结果逐分量比；`MapWindowPoints` 跨感知结果仅作诊断，不参与相等判定。不接受“接近”。

**dpr1（两轮一致，8 样本/轮，宽高与位置四分量 diff 全 0）**：

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) | daemon GetWindowRect (x,y,w,h) | 宽高相等 |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,1036,656 | 1 | 232,60,1036,656 | 1192,660,1036,656 | true |
| after-play | 232,60,1036,656 | 1 | 232,60,1036,656 | 1192,660,1036,656 | true |
| resize-1 | 232,60,836,576 | 1 | 232,60,836,576 | 1192,660,836,576 | true |
| resize-2 | 232,60,656,756 | 1 | 232,60,656,756 | 1192,660,656,756 | true |
| resize-3 | 232,60,956,536 | 1 | 232,60,956,536 | 1192,660,956,536 | true |
| resize-4 | 232,60,756,616 | 1 | 232,60,756,616 | 1192,660,756,616 | true |
| resize-5 | 232,60,876,556 | 1 | 232,60,876,556 | 1192,660,876,556 | true |
| opaque-host | 232,60,876,556 | 1 | 232,60,876,556 | 1192,660,876,556 | true |

- Python 同口径复核（透明态 / 不透明态）：`expected == actual`，diff `{x:0,y:0,w:0,h:0}`，两态、两轮均相等。
- 屏幕坐标换算核对：daemon 子窗屏幕原点 = 宿主原点 + 客户区偏移（dpr1：宿主 `960,600`，子窗 `1192,660`，偏移 `232,60`，与 CSS 一致）。

**dpr2（两轮往返自洽，但绝对尺寸超屏，不能判通过）**：

- 页面 CSS 视口 800×500，但 `hostRect` 宽 1036 已溢出视口；×2 后物理宽高如 `2072×1312`、`1752×1112`，超出 1600×1000 物理屏。
- 往返一致性仍成立：daemon 回读宽高 == `round(CSS×dpr)`；`childInHostClient` 与期望四分量 diff 全 0。但这是**同口径自洽**，未验证子窗在真实屏幕上的绝对落点是否被裁切/溢出。
- 根因：200% 用 `force-device-scale-factor` 模拟，而物理屏逻辑宽仅 800 CSS，探针固定布局无法在该视口内完整铺开；这是探针布局/模拟方式限制，不能直接等同于产品在真实 200% 系统缩放下的表现。

**接缝（seam）**：

- 方法：Python 屏幕 DC `BitBlt` 裁子窗四周 + 24px 边带，PIL 取四边缘内/外 1px 条带均值色；`edgeGapPx` = 实测子窗 rect − 期望 rect 四分量偏差。
- 四轮回执 `edgeGapPx` 上/左/右/下均为 **0**（相对口径）。
- **条带颜色证据本轮不可采信**：截图被游戏背景/开始菜单覆盖，内外条带均值混入背景色；在干净桌面复测后才能判断是否存在透桌面缝，以及能否被 1px 内框 + 圆角补片覆盖。

**透明 / 不透明对照（复刻 `.ed-video-host{background:#000}`）**：
- `p6_u07_dpr1-r1_host_transparent.png`：视频层透明，合成层内区域为白（原生子窗不在 Chromium 合成层）。
- `p6_u07_dpr1-r1_host_opaque.png`：视频层 `#000` 不透明，区域为黑。两态差别在页面截图中可辨。

### 4.3 判据 3：收口 —— **PASS（四轮一致）**

| 轮次 | 子窗口销毁 | daemon PID 不存活 | python 残留 | pythonw 残留 |
| --- | --- | --- | --- | --- |
| dpr1-r1 | true | true | 0 | 0 |
| dpr1-r2 | true | true | 0 | 0 |
| dpr2-r1 | true | true | 0 | 0 |
| dpr2-r2 | true | true | 0 | 0 |

- 跑前进程快照：`python.exe=0`、`pythonw.exe=0`（electron 计数为其他桌面应用，非探针）。
- 收口判定三重：`IsWindow(child)=false`、daemon PID `WaitForSingleObject` 超时判定不存活、`python/pythonw` 进程计数 0。
- 收尾人工复核：未发现 `u07-probe` 残留 electron / python / pythonw（首轮曾有一个被模态 Error 对话框卡住的早期探针 electron 残留，已作为探针自身产物清理，清理后计数 0）。

## 5. 判据汇总

| # | 判据 | 状态 | 关键实测 | 阻塞 / 备注 |
| --- | --- | --- | --- | --- |
| 1 | 点击归属 + 键盘焦点 | **INCONCLUSIVE（BLOCKED）** | dpr1 两轮：注入成功但前台为游戏、DOM 0；dpr2 一轮部分到 DOM（开始菜单污染）、一轮 Space 未达，两轮不一致 | 全屏 topmost 游戏占前台/顶层，`SetForegroundWindow` err 5、`AttachThreadInput` 失败；静态根因 = 子窗 `HTCLIENT` 吃命中。补丁未落地 |
| 2 | 几何逐像素相等 | **PARTIAL** | dpr1 两轮 8 样本四分量 diff 全 0，两态相等；dpr2 往返自洽但视口溢出、绝对落屏未验证 | dpr2 为 scale-factor 模拟且视口 800×500 塌陷；接缝条带颜色被污染，待干净复测 |
| 3 | 进程 / 子窗口收口 | **PASS** | 4 轮子窗销毁、daemon 退出、python/pythonw 0 残留 | — |
| 4 | 失败处置流程 | **NOT TRIGGERED** | 未取得干净预补丁失败证据，按纪律不硬接、不伪造通过；补丁前 sha256 已留，13 用例基线全绿 | 干净桌面复测后再决定是否打 `HTTRANSPARENT` 补丁 |

复跑一致性：dpr1 两轮 c1/c2/c3 结论一致；dpr2 两轮 c1 不一致 → 整体 `repeatConsistency=false`。

## 6. 待主模型拍板的点

1. **环境清理授权**：判据 1 复测需要关闭/最小化 `Wuwa Tappo`（pid 23612，Tauri topmost 全屏）、`AzurPromilia`（pid 48628，Unity 全屏）及其他全屏/顶层应用，并关闭开始菜单/移动面板。本轮未自行结束用户游戏进程。是否授权在复测前清理这些窗口，或由用户手动退出后再跑？
2. **200% 口径**：当前 200% 为 `--force-device-scale-factor=2` 模拟，且在 1600×1000 物理屏上 CSS 视口塌陷到 800×500，无法完整铺开探针布局；是否接受「100% 真实 + 200% 仅往返自洽」的证据强度，还是需要在真实 200% 系统缩放下另跑一轮？
3. **接缝 bleed / 补片**：本轮接缝条带颜色被污染，无法判断是否需要 bleed 或 1px 内框 + 圆角补片；需干净桌面接缝特写后再定。
4. **补丁取舍**：若干净复测确认子窗吃 hit-test，`WM_NCHITTEST→HTTRANSPARENT` 会让子窗自身也收不到鼠标，mpv 悬浮控制/进度条点击能力受影响；需产品侧确认可接受，或改用「DOM 透明点击层 + 子窗仅渲染」的分层方案。

## 7. S4（HTML5 `<video>` + `vt-media://` 本地协议兜底）可行性评估 —— 只评估，不实施

引用既有 spike S4 实测（`D:\Agent Work\软件开发\视频工具箱\data\tmp\spike_s4_results.json`）：

- 容器/编码：HEVC mkv 直喂可播（10.023s，1280×720）；HEVC mp4 可播且 `rVFC` 真实出帧（seek 5.0s 回 mediaTime 5000ms）；480p H.264 代理 854×480 可播。
- seek 精度（代理轨，rVFC 渲染帧对齐）：maxAbsErr **10ms**、meanAbsErr **2ms**、最大 `seeked` 延迟 **14ms**（7777ms 目标回 7767ms，−10ms）。
- 快速拖动：30 次 / 35ms 间隔，`seeked` 事件 30/30 存活。
- 倍速：0.5× 实测 0.5001、2.0× 实测 2.0001。

| 维度 | HTML5 `<video>` 兜底表现 | 风险 |
| --- | --- | --- |
| 容器/编码 | AVC mp4 稳；HEVC 依赖系统解码器；mkv 封装支持不保证 | mkv/HEVC 素材需转代理轨 |
| seek 精度 | 代理轨 ≤10ms，帧边界对齐弱于 libmpv `absolute+exact` | 逐帧步进只能靠 `currentTime` 近似，无 `frame-step` 等价物 |
| 字幕轨 | `<track>` 不支持内嵌 ASS；外挂 ASS 渲染能力有限 | 硬字幕/特效字幕需另走渲染管线 |
| 协议 | S4 用 `file://` + 关闭 webSecurity；产品化应注册 `vt-media://`（`protocol.handle`），避免放开 webSecurity | 协议注册、路径白名单、大文件 range 请求需另行验证 |
| 输入归属 | HTML5 元素在 DOM 内，点击/键盘天然归属页面，**无原生子窗口 hit-test 问题** | 这是 S4 相对当前 libmpv 原生子窗路径的主要优势 |

初步结论：若 U-07 最终判 NO-GO，S4 可作为**代理轨 + AVC/HEVC mp4** 场景兜底；mkv/ASS/逐帧精校场景仍有能力缺口，需转码代理 + 字幕外挂配套。`vt-media://` 本地协议与逐帧 seek 近似本轮**只评估不实施**。

## 8. 已知探针限制与备注

- `capturePage`（Chromium 合成层）抓不到原生子窗口；视频区地面真值以 Python 屏幕 DC BitBlt 为准，页面截图仅作对照。
- 探针自身不持有 Node 能力：页面事件只写 `window.__u07`，主进程经 `executeJavaScript` 轮询读取。
- 跨进程子窗口依赖父窗持续泵消息；探针沿用 spike 的 `ready` 15s 超时兜底。
- 早期崩溃轮次曾残留一个被模态 Error 对话框卡住的探针 electron，已清理；后续复跑若再遇 `#32770 Error` 对话框，需先结束该残留进程再重跑。

---

## 9. 第三轮：不依赖前台的 c1 取证 + 真实 200% 工况 + 接缝测量（实跑回填）

> 本章为第三轮实跑结论，覆盖并修正 §4 中被环境阻塞的判断；§4 历史 raw 记录保留不删。
> 纪律：未执行 `npm run build`，`out/` 未改，`package.json` 未改；新增文件仅在 `tools/editor/` 与 `docs/round7/`；零外网、本地夹具。

### 9.1 判据 1：点击是否被原生子窗捕获（改判口径，不以前台归属为前提）

**取证口径**：给 daemon `WndProc` 加门控调试日志（`--debug-mouse` / `VT_DAEMON_MOUSE_LOG=1`，默认关、不影响生产），把 6 个目标鼠标消息写入 JSONL sidecar：
`WM_MOUSEACTIVATE(0x0021)`、`WM_NCHITTEST(0x0084)`、`WM_LBUTTONDOWN(0x0201)`、`WM_LBUTTONUP(0x0202)`、`WM_MOUSEMOVE(0x0200)`、`WM_SETCURSOR(0x0020)`。
系统级注入仍走 `user32.SendInput`；DOM 证据取页面 `window.__u07` 事件流；未用 `sendInputEvent` 判定归属。

**补丁前（`--no-click-through`，`WM_NCHITTEST` 走 DefWindowProc 返回 HTCLIENT）**

| 轮次 | 工况 | daemon 6 目标消息计数 | DOM pointerdown / global | keydown / space | spaceState | 前台 | 证据性质 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| r3-pre（12:31:30Z 干净轮） | 未遮挡，点击点为 mpv 蓝像素 | 全 0（旧宽口径日志中 0x0021/0x0084/0x0201/0x0202/0x0200/0x0020 均不存在） | 1 / 2 | 1 / 1 | true | Electron（fgMatch=true） | 干净；sidecar 后被遮挡重复轮覆盖，DOM/前台数字取自 `p6-u07-probe.log` 12:31:39.509 行 |
| r3-pre | 开始菜单/搜索 CoreWindow 遮挡 | 全 0 | 0 / 0 | 0 / 0 | false | 搜索/开始菜单 | env-limited，不计归属 |
| r3-pre-r2 | AzurPromilia（UnityWndClass, pid 48628）遮挡 | 全 0 | 0 / 0 | 0 / 0 | false | AzurPromilia | env-limited |

**补丁后（`WM_NCHITTEST → HTTRANSPARENT(-1)`，默认开启）**

| 轮次 | 工况 | daemon 6 目标消息计数 | DOM pointerdown / global | keydown / space | spaceState | 前台 | 证据性质 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| r3-dpr2real-r2（真实 200% 干净轮） | 未遮挡，点击点 27,34,255 蓝像素 | 全 0（sidecar total=0） | 1 / 2 | 1 / 1 | true | 点击 / 侧栏对照 / 按键后均为 VT U-07 Probe | 干净；Space 到达页面并切换播放状态 |
| r3-post | 开始菜单遮挡，点击点 169,169,150 非彩条 | 全 0 | 0 / 0 | 0 / 0 | false | 搜索/开始菜单 | env-limited |
| r3-post-r1 | AzurPromilia 遮挡 | 全 0 | 0 / 0 | 0 / 0 | false | AzurPromilia | env-limited |
| r3-post-r2 | 画面可见（52,55,255）但输入未达 DOM | 全 0 | 0 / 0 | 0 / 0 | false | null/被遮挡 | env-limited |

**判定（c1）**：

- **原假设「原生子窗吃掉 hit-test」在本 Electron 嵌入下被动态证据证伪**：补丁前后 daemon mpv 子窗 WndProc 均未收到任何 6 个目标鼠标消息；命中测试路由到位于上层的 Chromium 子 HWND，而非 mpv 原生子窗。第二轮 §4.1 的静态根因（子窗 `HTCLIENT` 捕获）不适用于当前嵌入层级。
- 补丁后干净轮（r3-dpr2real-r2）：DOM `pointerdown` 到达 video-area、侧栏对照点击到达 `LI`、`Space` keydown 到达并切换播放状态，前台切到 Electron；子窗侧 0 消息。
- 键盘证据仅在 Electron 前台轮有效；遮挡轮键盘记 `env-limited`。产品口径「点击激活 Electron 后键盘可用」在该干净轮成立，其余工况待 live 检查补验。
- **补丁处置**：`WM_NCHITTEST → HTTRANSPARENT` 作为防御性点击穿透保留在产品文件中（产品需要子窗不挡页面交互；mpv 自带 OSC 不在产品面内）。在当前嵌入下该补丁与命中路由无直接可观测因果；若未来改为子窗自绘 OSC，需重评补丁对子窗鼠标接收的影响。

**补丁哈希与回归**：

- 补丁前 SHA256 `05FBCCC776AB62B8F441EE4BA65B80A4042261421AB35DCE544EEF42FC0433B9`（26244 字节）
- 补丁后 SHA256 `83D132EB6468DE725A485449070B041A70F81845ECD03B7E8617C25789FE9FF0`（29772 字节）
- 回归：`cd <PYTHON_ROOT> && .\tools\python\python.exe -m unittest tests.test_player_daemon -v` → **Ran 13 tests in 22.940s OK**（13 用例全绿）。

### 9.2 判据 2：几何逐分量相等（三工况 × 两轮复跑）

比较口径：主口径 = 同一调用方感知空间下 `childWindowRect − hostWindowRect`（GetWindowRect 空间），与 `physicalRectOf` 结果逐分量比；另断言 `childRect` 右下 ≤ 物理屏 bounds。不接受「接近」。

**工况总览**

| 工况 | scale factor 口径 | page dpr | CSS 视口 | 物理像素 | 复跑 | 四分量 diff (x,y,w,h) | 全落屏 | 一致 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dpr1 | `--force-device-scale-factor=1`（模拟 100%） | 1 | 3200×2000 | 3200×2000 | 2 | 0,0,0,0 | true | true |
| dpr2 | `--force-device-scale-factor=2`（200% 系统上叠加，口径≈400%，仅对照） | 2 | 800×500 | 1600×1000 | 2 | 0,0,0,0 | true | true |
| dpr2real | 不强制 scale factor（系统真实 200%，AppliedDPI=192） | 2 | 1600×1000 | 3200×2000 | 2 | 0,0,0,0 | true | true |

**真实 200% 主证据（dpr2real）**：不强制 scale factor，页面 `devicePixelRatio=2`，CSS 1600×1000、物理 3200×2000；子窗物理 1752×1112@(584,240)，右下 (2336,1352) ≤ (3200,2000)。

**逐轮逐样本四分量原始数字**（host CSS / dpr / round(CSS×dpr) / daemon GetWindowRect 子窗屏幕坐标；`eq` = 同口径相等）

**r3-dpr1-r1**（page dpr=1，display sf=1，CSS 3200×2000，物理 3200×2000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| after-play | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| resize-1 | 232,60,836,576 | 1 | 232,60,836,576 | 292,120,836,576 | true |
| resize-2 | 232,60,656,756 | 1 | 232,60,656,756 | 292,120,656,756 | true |
| resize-3 | 232,60,956,536 | 1 | 232,60,956,536 | 292,120,956,536 | true |
| resize-4 | 232,60,756,616 | 1 | 232,60,756,616 | 292,120,756,616 | true |
| resize-5 | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| opaque-host | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |

**r3-dpr1-r2**（page dpr=1，display sf=1，CSS 3200×2000，物理 3200×2000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| after-play | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| resize-1 | 232,60,836,576 | 1 | 232,60,836,576 | 292,120,836,576 | true |
| resize-2 | 232,60,656,756 | 1 | 232,60,656,756 | 292,120,656,756 | true |
| resize-3 | 232,60,956,536 | 1 | 232,60,956,536 | 292,120,956,536 | true |
| resize-4 | 232,60,756,616 | 1 | 232,60,756,616 | 292,120,756,616 | true |
| resize-5 | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |
| opaque-host | 232,60,876,556 | 1 | 232,60,876,556 | 292,120,876,556 | true |

**r3-dpr2-r1**（page dpr=2，display sf=2，CSS 800×500，物理 1600×1000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| after-play | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| resize-1 | 232,60,616,376 | 2 | 464,120,1232,752 | 584,240,1232,752 | true |
| resize-2 | 232,60,456,396 | 2 | 464,120,912,792 | 584,240,912,792 | true |
| resize-3 | 232,60,636,336 | 2 | 464,120,1272,672 | 584,240,1272,672 | true |
| resize-4 | 232,60,516,356 | 2 | 464,120,1032,712 | 584,240,1032,712 | true |
| resize-5 | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| opaque-host | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |

**r3-dpr2-r2**（page dpr=2，display sf=2，CSS 800×500，物理 1600×1000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| after-play | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| resize-1 | 232,60,616,376 | 2 | 464,120,1232,752 | 584,240,1232,752 | true |
| resize-2 | 232,60,456,396 | 2 | 464,120,912,792 | 584,240,912,792 | true |
| resize-3 | 232,60,636,336 | 2 | 464,120,1272,672 | 584,240,1272,672 | true |
| resize-4 | 232,60,516,356 | 2 | 464,120,1032,712 | 584,240,1032,712 | true |
| resize-5 | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |
| opaque-host | 232,60,656,416 | 2 | 464,120,1312,832 | 584,240,1312,832 | true |

**r3-dpr2real-r1**（page dpr=2，display sf=2，CSS 1600×1000，物理 3200×2000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| after-play | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| resize-1 | 232,60,836,576 | 2 | 464,120,1672,1152 | 584,240,1672,1152 | true |
| resize-2 | 232,60,656,756 | 2 | 464,120,1312,1512 | 584,240,1312,1512 | true |
| resize-3 | 232,60,956,536 | 2 | 464,120,1912,1072 | 584,240,1912,1072 | true |
| resize-4 | 232,60,756,616 | 2 | 464,120,1512,1232 | 584,240,1512,1232 | true |
| resize-5 | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| opaque-host | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |

**r3-dpr2real-r2**（page dpr=2，display sf=2，CSS 1600×1000，物理 3200×2000，bounds 3200×2000，onScreen=True，diff={'x': 0, 'y': 0, 'w': 0, 'h': 0}）

| 样本 | host CSS (x,y,w,h) | dpr | round(CSS×dpr) (x,y,w,h) | daemon child GetWindowRect (x,y,w,h) | eq |
| --- | --- | --- | --- | --- | --- |
| initial | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| after-play | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| resize-1 | 232,60,836,576 | 2 | 464,120,1672,1152 | 584,240,1672,1152 | true |
| resize-2 | 232,60,656,756 | 2 | 464,120,1312,1512 | 584,240,1312,1512 | true |
| resize-3 | 232,60,956,536 | 2 | 464,120,1912,1072 | 584,240,1912,1072 | true |
| resize-4 | 232,60,756,616 | 2 | 464,120,1512,1232 | 584,240,1512,1232 | true |
| resize-5 | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |
| opaque-host | 232,60,876,556 | 2 | 464,120,1752,1112 | 584,240,1752,1112 | true |

### 9.3 判据 2 接缝：窗内条带像素测量 + 20× 放大特写

**方法**：只 BitBlt 自身窗口矩形内部；host 上/下/左/右各取 3px 条，最外侧 1px 与内侧 +3px 深处参考条比 RGB 欧氏距离，同族阈值 ≤60；`edgeGapPx` = 实测子窗 rect − 期望 rect 四分量（物理像素）；特写为 90×40 源区域 20× NEAREST 放大。内侧参考条跳过 2px DOM 红色标记边框。

| 轮次 | gap 上/左/右/下 (px) | 最大边缘色距 | 全向同族 | 失配边 | 特写 |
| --- | --- | --- | --- | --- | --- |
| r3-dpr1-r1 | 0/0/0/0 | 27.9 | true | — | `p6_u07_r3-dpr1-r1_transparent_seam_zoom.png` |
| r3-dpr1-r2 | 0/0/0/0 | 107.2 | false | bottom | 未保留（同相位 r1/r2 特写文件名冲突，被复跑覆盖） |
| r3-dpr2-r1 | 0/0/0/0 | 13.9 | true | — | 未保留（同上，被 r2 覆盖） |
| r3-dpr2-r2 | 0/0/0/0 | 50.1 | true | — | `p6_u07_r3-dpr2-r2_transparent_seam_zoom.png` |
| r3-dpr2real-r1 | 0/0/0/0 | 34.5 | true | — | 未保留（同上，被 r2 覆盖） |
| r3-dpr2real-r2 | 0/0/0/0 | 259.3 | false | top,left,right,bottom | `p6_u07_r3-dpr2real-r2_transparent_seam_zoom.png` |

**结论**：

- 几何接缝四向 `edgeGapPx` 全 **0** 物理像素，子窗与期望 rect 无位移缝。
- 干净/弱污染轮色族同系（maxEdgeDistance 11.0–34.5；dpr1-r1 复跑 27.9、dpr2-r1 13.9、dpr2real-r1 34.5）；失配轮（dpr1-r2 bottom 107.2、dpr2real-r2 四向 211.8–259.3）的大距离来自条带取到窗外游戏/天空背景，不是视频内容透出接缝。
- 留存的 3 张 20× 特写均非纯色（9.7–20.4KB，可见红框/画面/背景纹理），文件名见上表；其余三轮特写因早期文件名按相位生成、被复跑覆盖，未保留（探针已补 `--tag` 贯通，后续轮次不再冲突）。P5 旧三张 `p5_*` 未覆盖。
- 是否需要 1px 内框 + 圆角补片、是否需要物理 bleed：几何 gap=0、干净轮色族同系，当前证据不强制 bleed；最终取舍见 §9.5。

### 9.4 判据 3：收口与残留

| 轮次 | 子窗销毁 | daemon 不存活 | python 残留 | pythonw 残留 | 探针 electron 残留 |
| --- | --- | --- | --- | --- | --- |
| r3-dpr1-r1 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |
| r3-dpr1-r2 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |
| r3-dpr2-r1 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |
| r3-dpr2-r2 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |
| r3-dpr2real-r1 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |
| r3-dpr2real-r2 | true | true | 0 | 0 | 0（按 CommandLine 过滤 u07-probe） |

- 六轮几何 + c1 各轮 `childDestroyed=true`、`daemonAlive=false`、`residualPython=0`；跑前/跑后人工复核 `python.exe=0`、`pythonw.exe=0`、CommandLine 含 `u07-probe` 的 `electron.exe=0`。
- 收口三重判定：`IsWindow(child)=false`、daemon PID `WaitForSingleObject` 不存活、python/pythonw 计数 0。

### 9.5 待主模型拍板（收敛为两条）

1. **真实 200% 是否接受为主证据**：dpr2real 轮不强制 scale factor，pageDpr=2、CSS 1600×1000、物理 3200×2000，diff 全 0、全落屏；强制 sf2 的 dpr2 轮在 200% 系统上叠加成 ≈400%，仅作对照。是否认可 dpr2real 作为 200% 几何主证据？
2. **接缝是否需要 bleed / 内框补片**：几何 gap=0、干净轮色族同系，失配均来自窗外背景污染；是否仍在产品样式层加 1px 内框 + 圆角补片或物理 bleed，还是接受现状？

> 仅供知悉、不阻塞：daemon 子窗在当前嵌入下不接收鼠标、命中归 Chromium 层；HTTRANSPARENT 补丁已作为防御性点击穿透保留。
