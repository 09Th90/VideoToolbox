# Round9 环境与门禁能力探针手册（env-harness-probe）

> 只读探针：本包不实现任何产品功能。除 `docs/round9/` 两份产物与 `%TEMP%` 内合成夹具/脚本外，未修改任何工程文件；未改 `package.json`、未装依赖、未联网；生产数据目录 `D:\Agent Work\软件开发\视频工具箱\data` 未写入。
>
> - TS 工程根（`TS_ROOT`）：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
> - Python 根（`PYTHON_ROOT`）：`D:\Agent Work\软件开发\视频工具箱`
> - 机器：Windows（win32 x64），PowerShell 7.6.4（pwsh），Bash 不可用
> - 探针时间：2026-11-30 10:50–10:54（UTC+8）；机器可读结果：`docs/round9/logs/env-probe.json`
> - 基线原始日志：`docs/round9/logs/base-typecheck.log`、`base-build.log`、`base-ipc.log`、`base-syntax.log`、`base-blocks.json`

## 基线速查（本机真跑，数字精确）

| 命令 | 退出码 | 关键数字 | 耗时 | 时间戳 |
| --- | --- | --- | --- | --- |
| `npm run typecheck` | 0 | TS 错误 **0**（`error TS` 计数 0） | 14660 ms | 2026-11-30T10:50:34+08:00 |
| `npm run build` | 0 | main **47** / preload **5** / renderer **164** modules；renderer 产物 24 个（14 js + 10 css） | 22664 ms | 2026-11-30T10:51:41+08:00 |
| `npm run test:ipc` | 0 | node:test **12 pass / 0 fail**；契约 **34 invoke** + 2 event + 4 窗口平面 | 2946 ms | 2026-11-30T10:51:08+08:00 |
| `npm run test:syntax` | 0 | 扫描 **45** 个脚本，失败 **0** | 12950 ms | 2026-11-30T10:50:56+08:00 |
| `node tools/gates/check-blocks.mjs --root . --json` | 0 | **0 violations / 0 files**（14 规则全 0） | 2235 ms | 2026-11-30T10:54:08+08:00 |
| Round8 全量回归（留存） | 0 | **27/27 pass，0 red，0 pending**；墙钟 **787.5 s**（≈13m08s） | 787466 ms 合计 | 2026-11-30 02:02:55Z → 02:16:03Z |

---

## 1. 工具链：node / npm / electron / python / ffmpeg / mpv

### 目的
确认各可执行文件绝对路径、版本，以及 Electron 能否在不建窗、带 `--no-sandbox` 的情况下跑脚本退出。

### 绝对路径

| 工具 | 路径 / 版本 |
| --- | --- |
| node | `C:\Users\LENOVO\AppData\Local\Doubao\User Data\sandbox_runtime\bases\fa694f517e5995233c80a9a8db5212c2\node\node.exe`，**v22.23.2** |
| npm | 同目录 `npm.ps1`，**10.9.8** |
| electron | `D:\Agent Work\软件开发\视频工具箱-TypeScript\node_modules\electron\dist\electron.exe`（188,784,128 B），**33.4.11**；内嵌 Chrome 130.0.6723.191 / Node 20.18.3 |
| 系统 python（PATH） | `...\sandbox_runtime\...\python\python.exe`，**3.13.18**；同目录有 `pythonw.exe`；numpy 2.5.5；**soundcard 不可导入** |
| 捆绑 python（harness 默认） | `D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`，**3.12.10**；`pythonw.exe` 同在（104,304 B）；numpy 2.5.2；**soundcard 可导入** |
| ffmpeg（PATH） | `D:\ffmpeg\bin\ffmpeg.exe`，2026-08-06-git-95c43d7df7-full_build |
| ffmpeg/ffprobe（harness 捆绑） | `D:\Agent Work\软件开发\视频工具箱\tools\ffmpeg.exe`（145,852,928 B）、`tools\ffprobe.exe`（145,640,448 B，N-126342-gf88b741dbf-20260831） |
| mpv | **PATH 上不存在**（`Get-Command mpv` 为空，无 `mpv.exe`）；仅嵌入件 `D:\Agent Work\软件开发\视频工具箱\tools\mpv\libmpv-2.dll`（101,188,608 B）+ `mpv.py` ctypes 绑定 |

### 可直接复制的 PowerShell 命令

```powershell
# 版本与路径
(Get-Command node).Source; node --version
(Get-Command npm).Source;  npm --version
(Get-Command python).Source; python --version
(Get-Command pythonw -ErrorAction SilentlyContinue).Source
(Get-Command ffmpeg).Source; ffmpeg -version | Select-Object -First 1
(Get-Command mpv -ErrorAction SilentlyContinue)   # 空 = 不在 PATH

# electron 可执行文件
$exe = "D:\Agent Work\软件开发\视频工具箱-TypeScript\node_modules\electron\dist\electron.exe"
Test-Path $exe
(Get-Content "D:\Agent Work\软件开发\视频工具箱-TypeScript\node_modules\electron\package.json" -Raw | ConvertFrom-Json).version

# 捆绑 python / soundcard
$py = "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe"
& $py --version
& $py -c "import importlib.util as u, numpy; print('soundcard:', bool(u.find_spec('soundcard'))); print('numpy:', numpy.__version__)"
```

Electron 无头探针（脚本落在 `%TEMP%`，不进工程）：

```powershell
$probe = Join-Path $env:TEMP "vt-electron-probe.js"
@'
const { app, screen } = require("electron");
const out = { electron: process.versions.electron, chrome: process.versions.chrome,
  node: process.versions.node, platform: process.platform, arch: process.arch };
app.whenReady().then(() => {
  const d = screen.getPrimaryDisplay();
  out.scaleFactor = d.scaleFactor; out.workArea = d.workAreaSize;
  console.log("VT_ELECTRON_PROBE " + JSON.stringify(out));
  app.exit(0);
});
setTimeout(() => app.exit(3), 15000);
'@ | Set-Content -Path $probe -Encoding utf8
& "D:\Agent Work\软件开发\视频工具箱-TypeScript\node_modules\electron\dist\electron.exe" --no-sandbox $probe
```

### 真实输出片段

```text
VT_ELECTRON_PROBE {"electron":"33.4.11","chrome":"130.0.6723.191","node":"20.18.3",
  "platform":"win32","arch":"x64","scaleFactor":2,"workArea":{"width":1600,"height":1000}}
# 退出码 0，耗时 944 ms；未创建 BrowserWindow 即 app.exit(0)；--no-sandbox 经 argv 透传
```

### 坑

- **两套 Python，别假设 `python` 是捆绑版**：harness `PYTHON_EXE` 默认指向 `PYTHON_ROOT\tools\python\python.exe`（3.12.10，见 `tools/subtitle/lib/harness.mjs:17`）；PATH 上的 3.13.18 是沙箱解释器，无 soundcard。live daemon 子进程必须走捆绑解释器。
- **mpv 没有 CLI**：任何 `mpv --version` / `Get-Command mpv` 都会落空；播放器链路走 `libmpv-2.dll` + `mpv.py`。
- 显示缩放 `scaleFactor=2`（见 §6 截图尺寸坑）。

---

## 2. 基线：typecheck / build / test:ipc / test:syntax

### 目的
为本轮 I7 提供对照基线；以下数字均为本机真跑，原始日志落在 `docs/round9/logs/`。

### 可直接复制的命令（在 `TS_ROOT` 下执行）

```powershell
Set-Location "D:\Agent Work\软件开发\视频工具箱-TypeScript"
npm run typecheck          # 日志 base-typecheck.log
npm run build              # 日志 base-build.log（只产出 out/，既有行为）
npm run test:ipc           # 日志 base-ipc.log
npm run test:syntax        # 日志 base-syntax.log
node tools/gates/check-blocks.mjs --root . --json   # 日志 base-blocks.json
```

### 真实输出片段

**typecheck**（退出码 0，14660 ms，0 个 `error TS`）：

```text
> video-toolbox@1.15.4 typecheck:node
> tsc --noEmit -p tsconfig.node.json
> video-toolbox@1.15.4 typecheck:web
> tsc --noEmit -p tsconfig.web.json
```

**build**（退出码 0，22664 ms）：

```text
✓ 47 modules transformed.            out/main/index.js   271.48 kB   ✓ built in 1.07s
✓ 5 modules transformed.             out/preload/index.js  8.10 kB   ✓ built in 85ms
✓ 164 modules transformed.           ../../out/renderer/index.html  0.60 kB
✓ built in 3.22s
```

renderer `out/renderer/assets/` 共 24 个文件：14 个 `.js` + 10 个 `.css`（`index-D8sVqmt1.js` 709.50 kB 为入口）。

**test:ipc**（退出码 0，2946 ms；node:test 汇总）：

```text
# tests 12
# pass 12
# fail 0
# duration_ms 581.4671
```

断言覆盖：旧 12、settings 4、status/info/dialog 3、compose 1、媒体 5（download 3 / merge 1 / split 1）、edit 4、player 1、library 2、shell 1、pipeline 1 = **34 个 invoke 通道**；另有 2 个 event 通道（`subtitle:log`、`subtitle:progress`）；窗口控制 4 通道（`win:*`）是契约之外的独立平面。通道唯一事实来源：`src/shared/ipc-contract.ts`（`src/main` 下**不存在** `ipc-registry.ts`）。

**test:syntax**（退出码 0，12950 ms）：

```text
[check-syntax] 检查 45 个脚本（.js / .mjs），失败 0 个
[check-syntax] 全部脚本语法解析通过
```

**blocks 扫描**（退出码 0，2235 ms）：`totals.violations = 0`，`totals.files = 0`；14 条规则计数全 0。

### 坑

- `npm run build` 内部先跑 `typecheck`；typecheck 红时 build 会在 typecheck 阶段退出，拿不到模块数。
- 通道数不要数 `IPC_CHANNELS` 一处：live 新通道必须同时改 `IpcContract`、`IPC_CHANNELS`、`FEATURE_IPC_CHANNELS`、`PRELOAD_INVOKE_CHANNELS` 四处，否则 bare-ipc 与 preload 白名单测试同时红。
- `test:ipc` 用 `node --import tsx --test` 直跑 TS，不经过 build；不要拿 `out/` 产物当契约依据。

---

## 3. 全量回归器：`run-b3-regression.mjs`（Round8 的 27/27）

### 目的
找到产出「27/27」的顺序回归执行器，写清项声明方式、新增第 28 项的步骤、产物 JSON 位置、red/pending 区分与单次全跑耗时。

### 绝对路径

- 脚本：`D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\pipeline\run-b3-regression.mjs`（156 行）
- 汇总 JSON：`docs\round8\logs\b-3-regression-summary.json`
- 单项日志：`docs\round8\logs\b-3-regression-<suffix>.log`（27 份）
- 报告：`docs\round8\b-3-report.md` §7

### 项是怎么声明的

脚本顶部局部常量 **`SCRIPTS` 数组**（不是 package.json script），每项形如：

```js
const SCRIPTS = [
  { script: "typecheck",                         suffix: "typecheck" },
  { script: "test:blocks:scan",                  suffix: "blocks-scan" },
  { script: "test:pipeline:plug",                suffix: "pipeline-plug", optional: true },
  // ... 共 27 项
]
```

### 怎么新增第 28 项

1. 在 `SCRIPTS` 数组追加 `{ script: "test:live:xxx", suffix: "live-xxx" }`（可选脚本加 `optional: true`）。
2. 在 `package.json` 的 `scripts` 注册**同名** npm 脚本；未注册时该项记 `MISSING`（`note: "package.json 未注册该脚本"`）。
3. 复跑前把脚本内 `LOG_DIR`（当前硬编码 `docs/round8/logs`）改到目标轮次目录——否则证据写回 round8。
4. 命令：`node tools/pipeline/run-b3-regression.mjs`；子进程 `spawnSync("npm", ["run", script], { cwd: ROOT, shell: true, env: { ...process.env, CI: "1" }, maxBuffer: 256MB })`。

### red / pending 如何区分

- `record.pass = (exitCode === 0)`；
- **red** = `!pass && !pending`；**pending** = `optional: true` 且 package.json 缺该脚本；
- 单项失败不中断后续项；收尾 `red > 0` 时进程退出码 1；汇总字段 `total / pass / red / pending`。

### 输出 JSON 结构（`b-3-regression-summary.json`）

```text
startedAt, finishedAt, total, pass, red, pending, durationMs,
residualProcessesAfter { electron, python, pythonw, ffmpeg, mpv },
items[] { script, suffix, optional, pass, pending, exitCode, durationMs, log, note }
```

### 真实输出片段（Round8 留存基线）

```text
total=27 pass=27 red=0 pending=0
startedAt 2026-11-30T02:02:55.640Z  finishedAt 2026-11-30T02:16:03.164Z
wall = 787.5 s（≈13m08s）；sum durationMs = 787466
residualProcessesAfter: electron 0 / python 0 / pythonw 0 / ffmpeg 0 / mpv 0
```

### 坑

- **`LOG_DIR` 硬编码 round8**：Round9 复用必须复制脚本并改常量；不能直接原地改 round8 脚本（只读产品代码约束下，应在 round9 落一份新执行器）。
- 全跑 13 分钟量级，含拔插、Electron 巡检、Python 端到端；门禁快速自检不要调全量回归。
- `optional` 只影响「缺脚本」的归类（pending 不算 red），脚本存在但退出码非 0 仍是 red。

---

## 4. 门禁脚本：`check-syntax.mjs` / `check-blocks.mjs`

### 4.1 `tools\gates\check-syntax.mjs`

**目的**：对 `tools/` 下 JS 脚本做静态语法解析（`node --check`）。

- **扫描面**：递归 walk `tools/`，跳过 `node_modules`，扩展名 `.js` / `.mjs`；当前 **45** 个脚本。
- **排除规则**：仅 `node_modules`；无其他忽略清单。
- **只跑子集**：脚本没有 `--file` / `--rule` 参数；单文件手动跑：

  ```powershell
  node --check "D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\gates\check-blocks.mjs"
  ```

- **失败输出格式**：每个失败文件一行 `FAIL <相对 tools/ 的路径>`，后跟 `node --check` 的 stderr；收尾 `[check-syntax] 语法门禁未通过：N 个文件存在 SyntaxError`，退出码 1；全过退出码 0。**不支持 `--json`**。

### 4.2 `tools\gates\check-blocks.mjs`

**目的**：14 条结构/契约门禁，扫 `src/main`、`src/preload`、`src/renderer`。

**规则清单**（`RULES` 常量，14 条）：

| id | 约束 |
| --- | --- |
| `sibling-page-import` | page 之间禁止相对 import |
| `renderer-node-electron` | renderer 禁止 `node:` / `electron` 直连 |
| `bare-ipc` | 新 IPC 必须在 `src/shared/ipc-contract.ts` 声明 |
| `window-contract` | 窗口控制通道必须经 `win:minimize / toggleMaximize / close / onMaximizedChange` |
| `missing-feature-json` | features 目录必须有 `feature.json` |
| `invalid-feature-json` | `feature.json` 字段合法（id/title/nav/route/icon/brief/services） |
| `manifest-service-undeclared` | 页面引用的宿主服务必须在 `services` 声明 |
| `page-too-large` | 单 page 行数超阈值 |
| `page-bridge-bypass` | 页面层不得直连 `window.api` / `window.filePath` |
| `settings-dual-write` / `calib-dual-write` / `subtitle-engine-bypass` / `settings-secret-leak` | 各功能双写/引擎绕过/密钥泄漏专项 |
| `cross-feature-import` | 禁止相对 import 其他 `features/*` |

**可配置性**：`MAX_PAGE_LINES = 600` 是**源码常量**（第 34 行），CLI 与环境变量都不能改；要提阈值必须改源码常量。

**CLI**：

```powershell
# 全量扫描（默认人类可读）
node tools/gates/check-blocks.mjs --root "D:\Agent Work\软件开发\视频工具箱-TypeScript"
# JSON 输出
node tools/gates/check-blocks.mjs --root . --json
# 内置夹具自检
node tools/gates/check-blocks.mjs --self-test
# 未知参数 → 退出码 2；违规 >0 → 退出码 1；全过 → 0
```

**`--json` 字段**：

```text
{
  "root": "<工程根>",
  "rules": [ { "id", "title", "hint", "count",
               "violations": [ { "file", "line", "message" } ] } ],
  "totals": { "violations": number, "files": number }
}
```

扫描扩展名 `.ts/.tsx/.js/.jsx/.mjs/.cjs`；忽略目录 `node_modules / out / build / dist / harness / .git / .idea / .vscode`。

### 新增 `features/live` 后需要改这两个脚本吗？

**结论：两个脚本都不需要改（无功能白名单要加），但 live 页面必须自行满足门禁规则。**

- `check-syntax.mjs`：只扫 `tools/` 下 `.js/.mjs`，无白名单；将来新增 `tools/live/*.mjs` 自动纳入。渲染层 `page.tsx` 不在其扫描面内。
- `check-blocks.mjs`：`listFeatureDirs` 自动发现 `src/renderer/src/features/<id>`。live 落地时必须做到：① `feature.json` 通过 `invalid-feature-json` 校验；② 新 IPC 通道先进 `ipc-contract.ts` 四处清单（否则 `bare-ipc` 红灯）；③ 用到的宿主服务在 `services` 声明；④ `page.tsx` ≤ 600 行；⑤ 不得相对 import 其他 `features/*`；⑥ 页面层不得直连 `window.api` / `window.filePath`。

### 坑

- `page-too-large` 阈值 600 写死在源码里，环境变量 `MAX_PAGE_LINES` 无效。
- `check-syntax` 不扫 TS/TSX：TS 类型问题靠 `typecheck` 兜底，别把两者当一回事。
- 子集执行只能手动 `node --check <file>` 或写临时 node 调用 `runGate`，CLI 不提供按规则过滤。

---

## 5. netguard：socket 拦截证据链（live daemon 必须复用）

### 目的
对一个新的 Python 子进程证明「0 次 socket 尝试」；写清注入件、环境变量、日志格式与产物 JSON 字段。

### 绝对路径 / 留存证据

- 注入件生成与接线：`tools\pipeline\e2e.test.ts`
  - `NETGUARD_SOURCE` 第 96–163 行（sitecustomize 源码字符串）
  - `ensureNetguard` 第 165–170 行；`isolatedEnv` 第 172–188 行；证据落盘第 844–926 行
- Round8 留存：
  - `docs\round8\logs\b-3-netguard-sitecustomize.py`
  - `docs\round8\logs\b-3-netguard-attempts.log`（空，不存在 = 0 尝试）
  - `docs\round8\logs\b-3-netguard-argv.json`

### 机制

1. 注入目录：`%TEMP%\vt-pipe-netguard\`，放 `sitecustomize.py`；Python 启动时自动 import `PYTHONPATH` 上的 `sitecustomize.py`。
2. 包装 4 个 socket 出口：`socket.socket.connect`、`socket.create_connection`、`socket.getaddrinfo`、`socket.gethostbyname`。
3. 每次尝试先向日志追加一行 `YYYY-MM-DD HH:MM:SS\t<kind>\t<repr(target)>`，再抛 `OSError`；子进程无法真正外联。

### 环境变量（启动子进程前注入）

```text
PYTHONPATH            = [NG_DIR, HARNESS_PYTHONPATH]   # NG_DIR 必须在最前
VT_NETGUARD_LOG       = <attempts.log 绝对路径>        # 跑前删除旧日志
VT_NETGUARD_CHAIN_SHIM= <可选既有测试 shim 路径>        # sitecustomize 末尾 exec 链加载
```

### 如何证明 0 socket 尝试

```powershell
# 跑前确保旧日志不存在；子进程 env 带上面三个变量；跑完读取
$log = Join-Path $env:TEMP "vt-pipe-netguard\attempts.log"
$exists = Test-Path $log
$lines  = if ($exists) { (Get-Content $log).Count } else { 0 }
# 硬断言：$lines -eq 0；且所有 argv 的 --data-root 均在 os.tmpdir() 下
```

### 产物 JSON 字段（`b-3-netguard-argv.json` / e2e summary `netguard`）

```text
injectedAt                                  ISO 时间串
sitecustomize.path / sha256 / size / lines  注入件路径、大写 sha256、字节数、行数
sitecustomize.chainShim / chainShimExists   链式 shim 路径与存在性
attemptsLog.path / exists / lines           日志路径、是否存在、行数
argv[]                                      { label, executable, argv[], dataRoot, recordedAt }
allDataRootsUnderTemp                       布尔：所有 data-root 都在临时目录
blockedSockets[]                            被包装的 4 个出口名
```

### 真实输出片段（Round8）

```text
argvCount = 11；cases = 7
netguard.attemptsLines = 0；netguard.attemptsExists = false
allDataRootsUnderTemp = true
```

### 坑

- `PYTHONPATH` 必须把 `NG_DIR` 放最前；否则既有 `sitecustomize` 会先被加载，拦截失效。
- 跑前必须删旧 `attempts.log`，否则证据混入历史运行。
- `getaddrinfo` / `gethostbyname` 也被拦：DNS 类外联同样会留痕，不能只盯 `connect`。
- 捆绑 python 3.12.10 才有 soundcard；netguard 子进程若要离线跑 wav 回归，用捆绑解释器。

---

## 6. 截图 harness：2720×1800 是怎么来的

### 目的
写清窗口尺寸 / zoom / deviceScaleFactor 的实际取值，给出可直接抄的调用方式与输出目录约定。

### 脚本位置

| 脚本 | 输出 |
| --- | --- |
| `tools\electron_shot.js`（通用 13 张） | `tools\shots\*.png` |
| `tools\library\electron-library-shots.js` | `docs\round8\spike-shots\a-3-library-*.png` |
| `tools\pipeline\electron-pipeline-shots.js` | `docs\round8\spike-shots\b-3-pipeline-*.png`（父/子双角色，`PIPELINE_SHOT_MODE` 区分） |
| `tools\editor\lib\electron-harness.js` `shoot()` 第 352–361 行 | editor 巡检截图（editor 目录无独立 `*-shots.js`） |

### 尺寸链路（实测）

- 主窗口创建于 `src/main/index.ts:36-54`：`frame:false, transparent:true, show:false`，初始 1180×729。
- harness 里 `win.setSize(1360, 900)`（library 第 149 行 / pipeline 第 266 行）。
- **没有**调用 `setZoomFactor`；**没有**显式传 `deviceScaleFactor`。
- 本机 `screen.getPrimaryDisplay().scaleFactor = 2` → 物理像素 = 1360×900 × 2 = **2720×1800**。既有 13 张 `tools/shots` 与 round8 `spike-shots` 全部 2720×1800（`pane-*` 为 2694×1678 裁切图）。

### 可直接抄的调用方式

```js
await sleep(500)                                   // 等页面/字体/布局稳定
const image = await win.webContents.capturePage()  // 物理像素
const png   = image.toPNG()
const size  = image.getSize()                       // { width, height }
fs.writeFileSync(file, png)
```

### 输出目录与 sidecar 约定

- 通用截图：`tools/shots/`；轮次证据：`docs/round8/spike-shots/`；sidecar：`docs/round8/logs/*-sidecar.json`。
- library sidecar：`shots: [{ state, file, width, height, bytes }]` + `fixtures / consoleErrors / problems`。
- pipeline sidecar：`shots: [{ mode, fixture:{tempRoot,dataRoot,pythonRoot}, file, width, height, bytes, consoleErrors, observed, problems, startedAt, finishedAt }]`。
- consoleErrors 采集：`webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(message) })`，另挂 `preload-error`、`render-process-gone`。

### 坑

- **DPR 跟随系统缩放**：100% 缩放上同一脚本会出 1360×900；跨机器/截图尺寸不可复现。要钉死 2x，需在 `BrowserWindow` options 显式 `deviceScaleFactor: 2`（现有 harness 都没传，live/overlay 截图建议补上）。
- `capturePage()` 返回物理像素，`setSize` 给的是 CSS 像素，两者别混。
- 透明窗口截图前必须等首帧合成完成；透明区域采样规则见 §8。

---

## 7. 拔插测试范式：`*-plug-test.mjs`

### 目的
写清「把 features 目录移出/移回」的实现方式、临时目录位置、导航数与 build sha 统计、三相位 consoleErrors 采集，以及为 `features/live` 复制的最小改法。

### 既有脚本

`tools\library\library-plug-test.mjs`、`tools\pipeline\pipeline-plug-test.mjs`、`tools\home\home-plug-test.mjs`，以及 `editor / settings / media / subtitle` 同名变体。

### 拷贝与拔插机制

1. **临时目录**：`fs.mkdtempSync("%TEMP%/vt-<feat>-plug-")`，副本 `COPY=<WORK>/app`。
2. **手工递归拷贝**（绕开 Node v22.23.2 上 `fs.cpSync` 递归的 0xC0000005 问题）：排除 `node_modules / out / dist / .git / docs / data / logs` 与 `config.local.json`。
3. **node_modules junction**：`fs.symlinkSync(真实 ROOT\node_modules, COPY\node_modules, 'junction')`，副本本身不含依赖。
4. **拔插 = 改名移动，不是删除**：
   - 移出：`fs.renameSync(FEATURE_DIR, HOLD_DIR)`（`HOLD_DIR=<WORK>/<feature>-hold`，临时目录内）
   - 移回：`fs.renameSync(HOLD_DIR, FEATURE_DIR)`
   - `finally` 兜底恢复目录并重建正常版本。

### 三相位

| 相位 | 动作 | 巡检 |
| --- | --- | --- |
| `baseline` | 功能在位 | 副本内 `npm run build` + Electron 巡检脚本 |
| `without-<feat>` | 移出 | build + 巡检（导航 −1、页面节点消失） |
| `restored` | 移回 | build + 巡检（导航复原） |

巡检脚本经环境变量传入期望：`<FEATURE>_ROOT`、`<FEATURE>_EXPECT=1|0`、`<FEATURE>_EXPECT_NAV`。

### 指标怎么统计

- **导航数**：巡检脚本 stdout 打一行 `SUMMARY_JSON <json>`，拔插脚本解析 `summary.navCount`。
- **build 模块数**：正则 `/(\d+)\s+modules?\s+transformed/gi` 汇总各段。
- **build sha / 清单**：`hashDir` 逐文件 `{ rel, size, sha256(大写) }`；前后清单 diff 出 `missing-after-restore / size 变化 / sha256 changed / added-after-restore`，`mismatch` 必须 0。
- **consoleErrors**：每相位巡检返回 `summary.consoleErrors` 数组，非空即红。
- **证据**：`docs/round8/logs/<...>-plug-evidence.json` + 时间戳 `.log`（home 旧版落 `docs/round3/logs/`）。

### 为 `features/live` 复制的最小改法

1. 复制 `tools/pipeline/pipeline-plug-test.mjs` → `tools/live/live-plug-test.mjs`。
2. 改 `WORK` 前缀 `vt-live-plug-`、`CHECK=tools/live/electron-live-pages.js`、`LOG_DIR / LOG_FILE / EVIDENCE_FILE` 命名。
3. 改 `LIVE_REL=src/renderer/src/features/live`、`LIVE_DIR`、`HOLD_DIR`。
4. 巡检脚本仿 `electron-library-pages.js`：env `LIVE_ROOT / LIVE_EXPECT / LIVE_EXPECT_NAV`，输出 `SUMMARY_JSON`（`navCount / livePresent / pages / consoleErrors`）。
5. `package.json` 注册 `test:live:plug`；回归器 `SCRIPTS` 追加一项（见 §3）。

### 坑

- 必须手工拷贝，**不能**用 `fs.cpSync` 递归（本机 0xC0000005）。
- 副本 `node_modules` 是 junction；临时目录清理前先确认 junction 已删，避免误删真实依赖。
- `finally` 里的恢复 + 重建是兜底；巡检中途崩溃也要保证功能目录回到原位。

---

## 8. 窗口行为检查范式：`electron_transparent_check.js`（I5 透明窗口参照）

### 目的
overlay 验收的直接参照：列清 transparent / alwaysOnTop / isFocused / ignoreMouseEvents 在 Electron 33 下可直接断言的点。

- 脚本：`D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\electron_transparent_check.js`
- npm：`test:transparent`（`npm run build && electron tools/electron_transparent_check.js`）
- Electron：**33.4.11**（`node_modules\electron\electron.d.ts` 已核对）

### API 断言矩阵

| API | 类型 | Electron 33 可断言 | 说明 |
| --- | --- | --- | --- |
| `transparent` | BrowserWindow 选项 | 选项级可断言（`index.ts:45` `transparent:true`） | **没有** `win.isTransparent()` 取值器；透明性由渲染层九点背景 alpha 采样 + 双位置 BitBlt 差分（`editor/transparent_diff.py`）间接证明 |
| `setAlwaysOnTop(flag, level?)` | 方法 | ✅ | 取值器 `isAlwaysOnTop(): boolean`；事件 `always-on-top-changed(isAlwaysOnTop)`；既有 `raiseWindow()`：`setAlwaysOnTop(true, 'screen-saver') → moveTop() → show() → focus()` |
| `focus()` / `isFocused()` | 方法 | ✅ | `isFocused(): boolean`（标注 `@platform darwin,win32`）；另有 `isFocusable()`。本检查调了 `focus()` 但未硬断言 `isFocused()`，overlay 验收可直接补 `win.isFocused()` |
| `setIgnoreMouseEvents(ignore, options?)` | 方法 | ✅ | 选项 `{ forward?: boolean }`；**33 没有 `isIgnoreMouseEvents()` 取值器**（d.ts 0 命中），穿透状态必须调用方自行记录 |
| 几何 / 句柄 | 方法 | ✅ | `setBounds / getBounds / maximize / restore / unmaximize / isMaximized / moveTop / show / getNativeWindowHandle / webContents.capturePage / screen.getPrimaryDisplay().scaleFactor` |

### 既有断言（可直接抄的验收点）

- `winControls` 四方法存在（minimize / toggleMaximize / close / onMaximizedChange）；`playerControls.playerRect / onPlayerState` 存在；`api.playerCommand` 存在且非法 action 本地拒绝 `invalid-request`。
- `audit.pageCount >= 7`；非 edit 页 body/host alpha=0，活动页 alpha=1，九点采样全覆盖。
- `setBounds` 1080×720 后尺寸一致；`maximize()` 后 `isMaximized()=true`；`restore()` 后 `isMaximized()=false`。
- `onMaximizedChange` 先后收到 `true / false`；`consoleErrors=0`；watchdog 120s 超时退出码 5。

### 坑

- 透明不能靠「读窗口属性」证明，必须做像素级 alpha 采样；Windows 上透明窗 + 失焦可能出现合成层差异，双位置 BitBlt 差分是既有做法。
- 鼠标穿透无 getter：overlay 若在「穿透/跟随」间切换，自己维护状态变量，别指望 `win.isIgnoreMouseEvents()`。
- `isFocused()` 在部分平台语义有限；断言焦点时配合 `focus()` 调用与事件顺序。

---

## 9. 音频夹具：现有 WAV 排查 + 合成 + `wav.py` 兼容性

### 9.1 现有夹具排查（结论：不存在）

```powershell
# TS 工程
Get-ChildItem "D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\fixtures" -Filter *.wav
# Python 根递归
Get-ChildItem "D:\Agent Work\软件开发\视频工具箱" -Recurse -Filter *.wav |
  Where-Object { $_.FullName -notmatch '\\.git\\' }
```

真实结果：`tools/fixtures` 下仅 **14 个 `.srt`**，**无 `.wav`**；Python 根递归 `*.wav` 为空。

### 9.2 合成夹具（标准库 wave，落 `%TEMP%`）

- 生成脚本：`C:\Users\LENOVO\AppData\Local\Temp\vt-live-fixture\make_wav_fixture.py`
- 夹具：`C:\Users\LENOVO\AppData\Local\Temp\vt-live-fixture\live-fixture-16k-mono-s16le.wav`
- 负例：`C:\Users\LENOVO\AppData\Local\Temp\vt-live-fixture\bad-44k-stereo.wav`（44.1kHz/立体声，验证拒绝路径）

可复现命令：

```powershell
$py = "D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe"
& $py "C:\Users\LENOVO\AppData\Local\Temp\vt-live-fixture\make_wav_fixture.py"
```

真实 header 输出：

```text
WAV_HEADER {'path': '...\\live-fixture-16k-mono-s16le.wav',
  'framerate': 16000, 'nchannels': 1, 'sampwidth': 2,
  'nframes': 160000, 'duration_s': 10.0, 'comptype': 'NONE', 'size_bytes': 320044}
```

内容：440Hz 低幅正弦主体 + 1.0s / 5.5s 两处 0.2s 880Hz 脉冲；仅用标准库 `wave / math / struct / os`，无 numpy。

### 9.3 `wav.py` 契约（读源码确认）

- 源码：`D:\Agent Work\软件开发\视频工具箱\src\features\live\sources\wav.py`
- 工厂：`D:\Agent Work\软件开发\视频工具箱\src\features\live\sources\__init__.py`（`build_source`）
- **格式硬约束**：16000 Hz / 1 声道 / `sampwidth=2`（s16le）；不符直接 `ValueError`，**不静默重采样**。
- 构造：`WavSource(path, realtime: bool = True, loop: bool = False, frame_size: int = 3200)`。
  - `realtime=True`：每帧 `sleep(frame_size/32000.0)` 模拟采集速度；`False` 全速吐帧。
  - `loop=False`：播完补 7 帧静音闭合 VAD 静音收尾再退出；`True`：重新打开文件循环。
- 帧大小由工厂推导：`frame_size = int(sample_rate * frame_ms / 1000) * 2`；默认 `sample_rate=16000, frame_ms=100` → **3200 字节/帧**（1600 样本）。
- 配置键：`[source]` 段 `type(loopback|mic|wav) / wav / realtime(默认 True) / loop(默认 False) / device`。

### 9.4 兼容性实跑（捆绑 python 3.12.10，`realtime=False, loop=False`）

```text
WAVSOURCE_OK {"frame_bytes": 3200, "chunks": 107, "bytes_emitted": 342400,
  "stats": {"name": "wav", "frames_emitted": 107, "realtime": false, "loop": false, "error": ""}}
WAVSOURCE_NEG_REJECT WAV must be 16kHz/mono/s16le, got 44100Hz/2ch/16bit: ...bad-44k-stereo.wav
```

夹具被 `WavSource` 正常接受；错误格式按契约抛 `ValueError`。

### 坑

- `wav.py` 不做重采样：48kHz / 立体声 / 16-bit 以外的文件直接红，live 回归夹具必须按 16k/mono/s16le 出。
- 夹具在 `%TEMP%`，重启后可能被清；回归包若要长期复用，应复制进 `tools/fixtures/`（本轮只读，未放入工程）。
- Python 根 `src/features/live/` 已存在（`audio/bus/config/crispasr/cue/edge/feature/overlay/page/router/service` + `backends/sinks/sources`）；TS 渲染层 `src/renderer/src/features/live/` 尚不存在；`tools/live_engine` 不存在。

---

## 附：本轮实现 / 验收最容易踩的 3 个最大坑

1. **双 Python 与 soundcard**：harness 默认捆绑 `tools\python\python.exe`（3.12.10，有 soundcard），PATH 的 3.13.18 无 soundcard。live daemon 子进程、netguard 注入、wav 回归都必须显式用捆绑解释器；写成 `python` 会跑到沙箱解释器上，采集/导入直接失败。
2. **截图尺寸与 DPR 未钉死**：2720×1800 是 1360×900 × 系统 scaleFactor 2 的结果，harness 没传 `deviceScaleFactor`；换机器/缩放级别截图尺寸会变。overlay/live 验收截图要在 `BrowserWindow` options 显式 `deviceScaleFactor: 2`，否则尺寸断言不可复现。
3. **通道与门禁的四处清单 + 回归器硬编码目录**：新增 live IPC 必须同时改 `ipc-contract.ts` 的 `IpcContract / IPC_CHANNELS / FEATURE_IPC_CHANNELS / PRELOAD_INVOKE_CHANNELS`，漏一处 bare-ipc 与 preload 白名单同时红；回归器 `LOG_DIR` 硬编码 `docs/round8/logs`，Round9 复用要先复制脚本改目录常量，证据才不会写回 round8。
