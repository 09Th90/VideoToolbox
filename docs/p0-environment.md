<!-- @version 4.22.5 -->

# P0 环境检查清单与版本矩阵

- 采集时间：2026-12-01
- 采集机器：LAPTOP-ML2HKJQR（Windows 11 家庭版 中文版 10.0.26300，32 逻辑核 / 31.7 GB RAM / D 盘可用 266.2 GB）
- 采集方式：仓库根目录执行，`PATH` 前置 `.tools/node-v24.22.3-win-x64`

## 1. 运行时

| 项 | 要求（计划） | 实测 | 结论 |
| --- | --- | --- | --- |
| 构建机 Node | Node 24 LTS | v24.22.3（便携版，仓库内） | 通过 |
| 构建机 npm | 随 Node 24 | 11.19.1 | 通过 |
| 系统 Node | 不依赖 | v22.23.2（仅系统默认，未参与构建） | 已隔离 |
| Electron | 45.5.x | 45.5.0（`electron --version` → `v45.5.0`） | 通过 |
| Electron 内置 Node | 24.22.3 | 24.22.3（Host 进程 `process.versions.node`） | 通过 |
| Python | 3.12.x | 3.12.10（`py -3.12`） | 通过 |
| Python 依赖 | 零额外依赖 | 无 `mcp` 包，MCP 服务器用纯标准库实现 | 已规避 |

系统默认 `python` 为 3.13.18，且没有 `mcp` 包；本项目统一通过 `py -3.12` 调用领域引擎，避免 3.13 兼容性变量。

## 2. 构建与框架

| 包 | 计划目标 | 实测版本 | 说明 |
| --- | --- | --- | --- |
| electron | ^45.5.0 | 45.5.0 | 主运行时 |
| electron-vite | ^6.0.0 | 6.0.0 | 构建通过，未改配置语义 |
| vite | ^8.4.0 | 8.4.0 | renderer 169 modules |
| @vitejs/plugin-react | 最新兼容版 | 6.3.0 | peer 要求 Vite ^8；升级后 build / UI 冒烟通过 |
| react / react-dom | 19.x | 19.3.1 | 由 `^19.2.0` 解析 |
| typescript | 5.9.3（基线） | 5.9.3 | 日常构建与 typecheck |
| typescript（探针） | 7.0.2 评估 | 7.0.2（`.tools/ts7`） | 四个工程 `--noEmit` 全通过 |
| @types/node | ^24.x | 24.19.4 | 与 Node 24 API 对齐 |
| esbuild | ^0.28.x | 0.28.2 | agent-host 打包（嵌套在 `apps/agent-host/node_modules`） |
| tsx | 4.x | 4.23.15 | 测试运行器 |

## 3. 环境变量与镜像

| 项 | 值 | 用途 |
| --- | --- | --- |
| `PATH` 前缀 | `<repo>\.tools\node-v24.22.3-win-x64` | 所有构建/测试命令 |
| npm registry | `https://registry.npmmirror.com/` | 依赖下载 |
| `ELECTRON_MIRROR` | `https://npmmirror.com/mirrors/electron/` | Electron 二进制下载（约 17 s） |
| `VT_HOST_DIAGNOSTICS` | `1` 时开放 sqlite/mcp 探针 | 默认关闭，生产不暴露 |

## 4. 已踩到的环境坑

1. **npm 11 的 install-scripts 策略**：`npm install` 不会自动执行 `electron` 与 `esbuild` 的 postinstall，只给 `allowScripts` 警告，导致 `node_modules/electron/dist/electron.exe` 缺失。处理方式是显式执行：
   ```powershell
   $env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
   node node_modules/electron/install.js
   ```
   P1 应把这一步写进 `postinstall` 或安装文档，避免新机器“装完却跑不起来”。
2. **`npx -y -p typescript@7.0.2` 长时间无输出**：改为独立目录 `npm install typescript@7.0.2`（5 s 完成），再用 `node .tools/ts7/node_modules/typescript/bin/tsc` 调用，避免 npx 解析卡住。
3. **系统 Node 22**：任何直接 `npm run build` 而不前置 PATH 的命令都会用错 Node；所有门禁脚本都应在文档中显式写出 PATH 前置。
4. **Python 3.13 默认**：领域引擎按 3.12 验证，必须显式 `py -3.12`。

## 5. 复现检查命令

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
node -v                                  # v24.22.3
npm -v                                   # 11.19.1
.\node_modules\.bin\electron.cmd --version   # v45.5.0
py -3.12 --version                       # Python 3.12.10
npm run build
npm run test:p0
npm run golden:check
```
