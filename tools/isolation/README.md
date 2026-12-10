<!-- @version 4.22.5 -->

# tools/isolation —— 临时隔离审计台

> 这不是产品代码，也不参与构建。用途：把程序关进「沙箱目录 + 显式声明的外部挂载」里跑一次全量冒烟，
> 清点它对工作区之外的依赖（重点：`D:\Agent Work\软件开发\视频工具箱`）。
> 结论见 `docs/isolation/`，本目录只放可复跑的工具。

## 隔离模型（运行时层，不是内核层）

| 层 | 手段 | 覆盖 | 边界 |
| --- | --- | --- | --- |
| Node / Electron 主进程 | `netguard-node.cjs` 包 `dns / net / tls / http / https / fetch` | 除回环外一律记日志并抛 `ENETGUARD` | 只覆盖加载了该模块的进程 |
| 渲染层 / Chromium 网络进程 | `electron-entry.cjs` 追加 `--host-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` 与死代理 | 页面级 `fetch` / `XHR` / 子资源 | 需要经该入口启动 Electron |
| Python 子进程 | `pysite/sitecustomize.py` 用 `sys.addaudithook` | `open` 写、`os.*`、`socket.*`、`subprocess` | 需把 `pysite` 放在 `PYTHONPATH` 首位 |
| 文件写 | `fsguard-node.cjs` + Python 审计钩子 | 白名单外写入 → 记录；`deny` 模式直接 `EACCES/PermissionError` | 只认进程内 API；原生程序（ffmpeg）靠 argv 审计 |

**不做**：不启用 Windows 防火墙 / AppContainer / 容器（需要管理员且会改系统状态）。因此「零外联」是运行时证据（零尝试日志），不是内核级保证。

## 关键环境变量

```text
VT_DATA_ROOT        <sandbox>\data\program     程序数据根
TEMP/TMP/TMPDIR     <sandbox>\data\tmp         ffmpeg/python/sqlite 中间文件
APPDATA/LOCALAPPDATA<sandbox>\data\{appdata,localappdata}
VT_NETGUARD_LOG     <sandbox>\logs\net-*.jsonl
VT_FSGUARD_LOG      <sandbox>\logs\fs-*.jsonl
VT_FSGUARD_MODE     audit | deny
VT_GUARD_ALLOW      允许写的根（分号分隔，通常就是沙箱根）
VT_GUARD_WATCH      读取留证的根（通常是 Python 工程根）
VT_GUARD_PYROOT     Python 工程根（用于读取归因）
NODE_OPTIONS        --require ...netguard --require ...fsguard（路径用正斜杠 + 双引号）
PYTHONPATH          <pysite>;<原有值>
PYTHONPYCACHEPREFIX <sandbox>\data\pycache   否则 Python 会写用户的 pyc 缓存
```

## 快速用法

```powershell
# 1) canary：三项必须全部 BLOCKED
$env:VT_FSGUARD_MODE='deny'; $env:VT_GUARD_ALLOW=$RUN
node --require "$RUN\guards\netguard-node.cjs" --require "$RUN\guards\fsguard-node.cjs" "$RUN\guards\canary-node.cjs"
$env:PYTHONPATH="$RUN\guards\pysite"; & "$PY\tools\python\python.exe" "$RUN\guards\canary-python.py"
& "$EXE\electron.exe" "$RUN\guards\electron-entry.cjs" "$RUN\guards\canary-electron.js"

# 2) 全量
node tools/isolation/run-isolation.mjs --run $RUN --label A --mode deny `
  --python-root "D:\Agent Work\软件开发\视频工具箱" --node-dir "$ROOT\.tools\node-v24.22.3-win-x64"
```

`run-isolation.mjs` 只改沙箱副本里的 `package.json`：把 `electron <script>` 换成
`electron <electron-entry.cjs> <script>`，真实仓库不动。

## 已知边界（读结论前必看）

1. **命名管道**：`\\.\pipe\...` / `\\?\pipe\...` 是本地 IPC，不算外联，已放行（否则 tsx 会挂）。
2. **Chromium**：`--host-rules` 生效时渲染层请求直接 `~NOTFOUND`，不写 netguard 日志，需要 `canary-electron.js` 反证。
3. **自建 Electron 启动的脚本**（mjs 里自己 spawn electron）拿不到 `electron-entry` 的 Chromium 开关，只有 Node 侧闸门。
4. **原生子进程**（ffmpeg / python.exe 本体）无法被 Node 钩子拦截网络；Python 侧由审计钩子覆盖，ffmpeg 靠 argv 审计。
5. **工具链自身**：npm 的缓存/日志、Python 的 pyc 缓存、Chromium 的 GPU 缓存都会尝试写用户目录；这些已重定向到沙箱，属于「工具链」而不是「程序依赖」。
6. 沙箱 `node_modules` 是 junction，`fsguard` 用 realpath 归因，所以在沙箱里写 `node_modules` 仍会被判为越界。
