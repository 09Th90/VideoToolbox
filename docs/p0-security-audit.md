# P0 安全审计（Electron 边界）

- 日期：2026-12-01
- 范围：`apps/desktop/src/{main,preload,renderer}`、两个 renderer 入口 HTML、窗口创建参数
- 结论：**未发现可直接提权的缺陷**；5 项通过，3 项残留风险已登记并给出 P1 处置。

## 1. 检查结果

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 主窗口 `nodeIntegration: false` | 通过 | `main/index.ts` 第 66–72 行 |
| 2 | 主窗口 `contextIsolation: true` | 通过 | 同上 |
| 3 | 主窗口显式 `sandbox: true` | 通过（P0 新增） | 同上；`test:smoke` / `test:ui` 在 sandbox 下重跑通过 |
| 4 | Live 悬浮窗同样隔离 + 沙箱 | 通过（P0 新增 sandbox） | `main/services/live-overlay.ts` 第 175–181 行 |
| 5 | Renderer 不直接依赖 Electron / Node | 通过 | 135 个 renderer 源文件中 `from 'electron'` / `require('electron')` / `require('fs')` 命中 0 |
| 6 | 不向页面暴露 `ipcRenderer` | 通过 | preload 仅 7 个 `exposeInMainWorld`：`winControls / playerControls / pipelineControls / liveControls / livePlane / api / filePath` |
| 7 | IPC 通道白名单 | 通过 | `test:ipc` 12/12：35 个 invoke 全部走契约常量，preload 不手写通道字符串 |
| 8 | 两个入口都有 CSP | 通过 | `renderer/index.html`、`renderer/overlay.html` |
| 9 | 新窗口 / 外部导航收敛 | 通过（P0 收紧） | `setWindowOpenHandler` 一律 `deny`，http(s) 交系统浏览器；新增 `will-navigate` 仅放行 dev server 与 `file://` |
| 10 | 无 `<webview>` / 未关闭 `webSecurity` | 通过 | 全仓 grep 命中 0 |
| 11 | Host 诊断能力默认关闭 | 通过 | `VT_HOST_DIAGNOSTICS=1` 才开放 `host.sqliteProbe` / `host.mcpProbe` |

## 2. 残留风险

1. **CSP 含 `script-src 'unsafe-inline'`**（两个入口）。
   - 影响：若页面出现 HTML 注入，内联脚本可执行。
   - 现状：当前无用户可控 HTML 注入点；Vite dev 与部分内联启动脚本依赖该指令。
   - 处置（P1）：构建期注入生产 CSP，去掉 `unsafe-inline`，dev 单独放行；加一条 CSP 快照测试。
2. **`connect-src` 放行 localhost http/ws**（两个入口）。
   - 影响：渲染层可访问本机任意 HTTP/WS 服务。
   - 现状：仅用于开发服务器 HMR；生产渲染层不直接发网络请求（媒体/字幕都走主进程）。
   - 处置（P1）：生产 CSP 收紧到 `'self'`，dev 用环境变量注入白名单。
3. **preload 暴露面较宽**（7 个全局对象、35 个 invoke）。
   - 影响：任一渲染层 XSS 可调用全部业务通道（仍受主进程参数校验约束）。
   - 现状：通道均有个体契约与参数校验；`api` 对象按功能分组。
   - 处置（P2）：按页面拆分 preload 能力（capability-based），非当前页面不注入对应 API。

## 3. 已确认的非问题

- `src/renderer/src/features/subtitle/verify/subtitle-contract-smoke.mts` 使用 `process.cwd()` / `process.exitCode`，但它是 Node 下运行的校验脚本，不被任何页面 import，也不进入 renderer bundle。
- 主窗口 `transparent: true` 与悬浮窗 `alwaysOnTop('screen-saver')` 是播放器子窗口方案的产品约束（ADR-0003），不属于安全缺陷；但悬浮窗会覆盖其他应用，需在隐私说明中告知。
- `filePath` 仅暴露 `webUtils.getPathForFile` 的封装，不暴露任意路径读取。

## 4. 复现命令

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
npm run test:ipc
npm run test:smoke
npm run test:ui
```

`sandbox: true` 的生效验证以 `test:smoke` / `test:ui` 通过为准（preload 在沙箱内仍能正常注入 7 个 API）。
