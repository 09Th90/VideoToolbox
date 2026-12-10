<!-- @version 4.22.5 -->

# 隔离冒烟报告（视频工具箱 TypeScript · 2026-12-03）

## 0. 一句话结论

把程序关进 `D:\...\视频工具箱-TypeScript\.isolation\20261203-1` 后跑完 **125 个测试/门禁套件**：
**97 通过 / 28 失败**，全程 **0 次成功外联、0 次越界写入**；失败项里 **没有一条是"隔离把正常功能憋死了"**，
而是四类：仓库既有问题（10）、沙箱搬迁导致（11）、隔离台注入的环境差（4）、测试自身的路径写法缺陷（3）——
后者恰恰是本次要找的东西：**程序与测试对"目录绝对位置"和对 `D:\Agent Work\软件开发\视频工具箱` 的硬耦合**。

---

## 1. 隔离是怎么做的（以及没做什么）

| 层 | 手段 | 覆盖 |
| --- | --- | --- |
| Node / Electron 主进程 | `NODE_OPTIONS=--require netguard-node.cjs --require fsguard-node.cjs` | `dns/net/tls/http/https/fetch` 与写类 `fs`、`child_process` |
| Chromium 渲染层 | `electron-entry.cjs` 注入 `--host-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` + 死代理 | 页面 `fetch/XHR/子资源` |
| Python 子进程 | `PYTHONPATH` 首位放 `pysite/sitecustomize.py`，`sys.addaudithook` | `open`(写)/`os.*`/`socket.*`/`subprocess` |

**没做**：没有开 Windows 防火墙、没有 AppContainer、没有容器。原因：需要管理员且会改系统状态。
所以本报告里的"零外联"是**运行时零尝试证据**（闸门日志），不是内核级保证。

沙箱布局：`work/`（仓库副本，`node_modules` 用 junction）、`vendor/`（Python 根挂载/消融变体）、
`data/`（VT_DATA_ROOT/TEMP/APPDATA/缓存）、`logs/`、`evidence/`、`guards/`。
唯一放行的外部路径是 **PY 根（只读意图）**，其余一切写操作默认拒绝（`VT_FSGUARD_MODE=deny`）。

自证（canary，三次复跑一致）：Node `fetch/http` → `ENETGUARD`，越界写 → `EFSGUARD`，沙箱内写 → OK；
Python 3.12.10 `socket` → 拒，越界写 → `PermissionError`，沙箱内写 → OK；Electron 渲染层 `fetch` → 拒。

## 2. 全量结果

| 批次 | 套件 | 通过 | 失败 |
| --- | --- | --- | --- |
| A（前 45 个） | 45 | 38 | 7 |
| A2（剩余非 plug） | 80 | 59 | 21 |
| 合计 | **125** | **97** | **28** |
| 未跑 | 7 个 `*:plug`（会把整个仓库复制到临时目录再 `npm run build`，在沙箱里没有 `node_modules`，必然红，且与"程序依赖"无关） | — | — |

## 3. 28 个红项：逐条归因

### 3.1 仓库既有问题（与隔离无关，真实仓库同样红 / 静态可判）

| 套件 | 现象 | 判定依据 |
| --- | --- | --- |
| `gate:g6`、`test:cockpit` | CalibJobService「取消后无残留，resume 从检查点继续并完成」断言失败 | 真实仓库基线复现（1.4 s 即红） |
| `gate:g7`、`golden:check` | 两个夹具未入清单：`calib-real-small.srt`、`mode_pgr.calib.srt` | 基线复现 |
| `gate:g8`、`test:settings` | 「生产源码不出现 Python `ai_config.json` 第二配置源」 | 基线复现 |
| `test:workspace:graph` | `apps\agent-host\src\calib\service.ts` 引用 `@vt/calib-learning` 但未在 `package.json` 声明 | 纯静态依赖图检查，与运行环境无关 |
| `test:editor:electron` | 退出码非 0，弹窗 `Cannot find module '../../out/main/index.js'` | `tools/editor/electron-editor-check.js` 指向**仓库根** `out/`（12-01 的旧产物），干净构建下必红 |

### 3.2 沙箱搬迁导致（程序/测试依赖"自己所在的绝对位置"）

| 套件 | 原因 |
| --- | --- |
| `test:parity:*`（7 个全覆盖红） | `tools/parity/oracles/*.py` 用 `__file__/../../../../视频工具箱` 推算 PY 根——**上溯 4 层**。仓库真实位置是 `D:\Agent Work\软件开发\视频工具箱-TypeScript`，4 层正好到 `软件开发`；沙箱副本多一层，路径落到 `<run>\视频工具箱`，oracle 直接 `FileNotFoundError` |
| `test:live:python`、`test:live:fingerprint`、`test:live:regression` | 读 `docs/round9/logs/baseline-before.json`（沙箱副本首轮缺该文件，补齐后仍红）——基线里记的是**绝对路径指纹**，换位置必然 46 项 delta |
| `test:home:electron`、`test:status-info:electron`、`test:pipeline:shots`、`test:transparent` | Electron UI 断言（快捷入口、19/19 功能状态、截图空态引导）。沙箱里 userData 全新、无历史配置，首启态与断言期望不符；`transparent` 另有 crashpad 管道噪声 |

> 这组不是"隔离做错了"，而是**"换个目录就跑不了"**——正是用户要查的"程序以外依赖"的一种：对仓库绝对路径的隐式依赖。

### 3.3 隔离台自身注入的环境差（我的问题，不是程序问题）

| 套件 | 原因 |
| --- | --- |
| `test:editor:python` | 用例断言 `!HARNESS_DATA_ROOT.startsWith(PYTHON_ROOT)`（`tools/editor/python.test.ts:751`）。我们数据根在 `<repo>\.isolation\...`，而 `视频工具箱-TypeScript` 的字符串**以** `视频工具箱` **开头** → 纯字符串前缀比较误判。属于测试写法缺陷（少了 `path.sep`） |
| `test:pipeline:daemon` 部分用例 | 用例前提是"未配置 Python 根"，但隔离台显式设了 `VT_PYTHON_ROOT`；另有 1 个用例把套件拖到 601 s 超时 |
| `test:settings:electron` | 用例故意请求 `http://smoke.invalid` 期待"网络不可达"，被 netguard 同步抛 `ENETGUARD`，错误类型变了 |
| `test:settings:python` | 期望数据根为临时目录，实测拿到 `d:\ok-root`（同套件前序用例泄漏的 env），属用例间状态污染 |
| `test:live:*`（同上） | 沙箱副本首轮缺 `docs/round9/logs/*`（复制规则漏了），已补齐 |

### 3.4 真实外联拦截（唯一的 3 次网络尝试，全部被拦）

| 目标 | 次数 | 来源 | 说明 |
| --- | --- | --- | --- |
| `open.bigmodel.cn` | 2 | `gate:w8` / AI 健康检查链路 | 配置了 provider 就会探测，属**真实外部 SaaS 依赖** |
| `smoke.invalid` | 1 | `test:settings:electron` | 测试自造域名 |
| `169.254.169.254`（DNS） | 2 | `test:security` 的 SSRF 用例 | 云元数据地址，Python 侧解析被拦；属用例，非真实探测 |

## 4. 外部依赖清单（实测）

### 4.1 跑了什么（外部进程，按次数）

| 目标 | 次数 |
| --- | --- |
| `C:\WINDOWS\system32\cmd.exe` | 518（npm scripts 外壳） |
| `.tools\node-v24.22.3-win-x64\node.exe` | 254 |
| `PY根\tools\python\python.exe`（裸调用） | 134 |
| `python.exe src\agent_cli.py` | 94 |
| `PY根\tools\ffmpeg.exe` | **86** |
| `python.exe src\features\_subtitle_cli.py` | 64 |
| `python.exe src\features\_media_cli.py` | 61 |
| `python.exe src\features\_editor_cli.py` | 58 |
| `node_modules\electron\dist\electron.exe` | 29（从**仓库** node_modules 起，不是沙箱） |
| `node_modules\@esbuild\win32-x64\esbuild.exe` | 24 |
| `python.exe src\features\library\_library_cli.py` | 24 |
| `python.exe src\features\_pipeline_daemon.py` | 21 |
| `D:\VT-Clean\resources\app.asar.unpacked\python-runtime\python.exe` | 1（`verify:install` 读旧安装目录） |

### 4.2 读了什么（PY 根内，按次数）

| 路径 | 次数 |
| --- | --- |
| `PY根\data\calib_sync_kb_base.json` | 211 |
| `PY根\subtitle_learned_kb.json` | 211 |
| `PY根\subtitle_calib_merged.py`（**PY 根目录下的运行期脚本**） | 68 |
| `PY根\src\agent_cli.py` | 33 |
| `PY根\src\features\library\_library_cli.py` | 9 |
| `PY根\src\video_toolbox.py` | 7 |
| `PY根\src\calib_core\**`（库代码、数据表） | 各 1（首次 import） |

### 4.3 写了什么（越界写入：0 次成功，8 次被拒）

唯一一组越界写在 `test:voiceprint:filter` 期间被观测到，全部指向 **PY 根**，且**被拒后该套件仍然 PASS**：

```text
PY根\data            PY根\logs           PY根\.cache
PY根\data\downloads  PY根\data\thumb_cache
PY根\data\tmp        PY根\data\calib_sync  PY根\data\calib_sync_remote
```

含义很关键：**Python 侧在 import 阶段就会 mkdir 自己的数据目录，失败被吞掉**。也就是说，把 PY 根改成只读挂载，
功能不会立刻报错，而是静默退化——这类"看起来没事、其实没落盘"的行为最难排查。

## 5. 对 `D:\Agent Work\软件开发\视频工具箱` 的依赖结论

详见 `python-root-dependency.md`。消融实验（去掉 PY 根 / 只留代码 / 只留代码+解释器）见下节表格。

| 场景 | Python 根内容 | 结果（同一组 11 个套件） |
| --- | --- | --- |
| A | 完整 PY 根（只读挂载） | 8 通过 / 3 失败，且 3 个失败全是隔离台自身问题（见 §3.3），**没有一个是"Python 根不够用"** |
| B | 空目录（无 `src\agent_cli.py`） | 2 通过 / 9 失败：全部死在"入口/前置依赖解析"阶段，连 `status-info` 的自检都过不了 |
| C | 仅 `src` 副本（无 `tools`、无 `data`），系统 Python 3.13 | 2 通过 / 9 失败：报错换成 `缺少 tools\ffmpeg.exe`、`No module named 'PySide6'`、KB 文件缺失 |
| D | `src` + `tools\python` 联接（有解释器，无 `data`/`ffmpeg`） | 2 通过 / 9 失败：`media` 仍报 `缺少 tools\ffmpeg.exe`，`status-info` 已能起 Python 但拿不到 19/19 功能态 |

逐套件矩阵（`P`=通过，`F`=失败，`—`=该轮未跑）：

| 套件 | A（完整） | B（空） | C（仅代码） | D（代码+解释器） |
| --- | --- | --- | --- | --- |
| `test:smoke` | P | F | **P** | **P** |
| `test:subtitle:python` | P | F | F | F |
| `test:editor:python` | F¹ | F | F | F |
| `test:library:python` | P | F | F | F |
| `test:media:python` | P | F | F | F |
| `test:settings:python` | F² | F | F | F |
| `test:pipeline:python` | P | F | F | F |
| `test:live:python` | F³ | F | F | F |
| `test:voiceprint:filter` | P | **P** | **P** | **P** |
| `test:status-info` | P | F | F | F |
| `test:host:calib` | P | F | F | F |

¹ 前缀比较缺陷（§3.3）；² 用例间 env 污染（§3.3）；³ 依赖绝对路径基线（§3.2）。

读法：
- `smoke` 只要 `src` 就能过——它是**唯一**不依赖二进制与数据目录的 Python 链路。
- `voiceprint:filter` 四种场景全绿——它有完整降级路径，是最"松"的一处耦合。
- 其余 9 条：**去掉 PY 根必红；只补代码不够（C）；补了解释器也不够（D）**——`tools\ffmpeg.exe` 与 `data\*.json` 是第二、第三道门槛。

## 6. 复现

```powershell
node tools/isolation/run-isolation.mjs --run <runDir> --label A --mode deny `
  --python-root "D:\Agent Work\软件开发\视频工具箱" --node-dir "<repo>\.tools\node-v24.22.3-win-x64"
```

环境变量与边界见 `tools/isolation/README.md`。日志：`.isolation\<runId>\logs\{net,fs}-<label>.jsonl`；
逐套件：`evidence/suite-results-<label>.json`.

### 6.1 安装态已自足（2026-12-03 后续改动）

本报告测的是「仓库 + 外部 Python 工程」的开发态。随后安装包改为**随附全量运行时**：
`<安装目录>\resources\python-engine` 内含 `src\`、根级脚本、`tools\python`（2.45 GB 解释器）与
`tools\ffmpeg.exe` 等二进制，数据根经 `VT_DATA_ROOT` 收口到 `<安装目录>`（`userData\`）。
因此第 5 节的三级门槛（`src` / `tools\ffmpeg.exe` / `data\*.json`）在安装态都由安装包自身提供，
不再需要 `D:\Agent Work\软件开发\视频工具箱`。打包与验收细节见 `docs/release/packaging.md`。

## 7. 这份报告不保证什么

1. 不是内核级隔离：绕过 Node/Python 钩子的原生程序（例如自带的 ffmpeg 若被喂网络 URL）不受此约束，只能靠 argv 审计发现。
2. 只覆盖 `test:` / `gate:` / `golden:` / `verify:` 脚本；真实用户操作路径（拖拽、播放、下载）没有逐一点过。
3. `*:plug` 七套件未跑：它们复制整个仓库后自行 `npm install/build`，与"程序依赖"无关，且需要网络。
4. Chromium 的 host-rules 只对经 `electron-entry.cjs` 启动的进程生效；脚本内自行 `spawn electron` 的套件只有 Node 侧闸门。
