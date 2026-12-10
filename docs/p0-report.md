<!-- @version 4.22.5 -->

# P0 验收报告（G0 门禁）

- 版本：VT-CalibAgent v2 / 仓库 1.15.4
- 日期：2026-12-01
- 分支：`arch/v2`（基线 `main` @ `31d771a`，迁移提交为 `arch/v2` 上紧随其后的 `feat(v2)` 提交）
- 结论：**G0 通过（无遗留缺口）**。Electron 45.5 / Node 24.22.3 构建、类型检查、核心冒烟、全部单元与契约门禁、四项 Spike 均通过；黄金语料 manifest 覆盖 **12/12 模式**（含真实 PGR 样本），门禁 **22/22 PASS**。

## 1. 交付物

| 类别 | 位置 | 状态 |
| --- | --- | --- |
| 多包骨架 | `apps/desktop`、`apps/agent-host`、`packages/shared` | 已构建 |
| RPC 协议 | `packages/shared/src/rpc.ts` | v1 契约 |
| Agent Host | `apps/agent-host/src/**` → `dist/agent-host.cjs` | 16.3 kB，CJS |
| Python MCP 骨架 | `python/calib_mcp_server.py` | 零依赖，`calib_ping` |
| Spike | `tools/spike/p0/{stdio-probe.mjs,electron-host-spike.cjs}` | PASS |
| 黄金语料 | `docs/baseline/golden-manifest.json` + `tools/baseline/golden-manifest.mjs` | 15 样本哈希，12/12 模式 |
| 门禁总入口 | `npm run test:p0` → `docs/baseline/p0-gate-results.json` | 22/22 PASS |
| ADR | `docs/adr/ADR-101..109` | 9 篇 + 索引 |
| 环境清单 | `docs/p0-environment.md` | 实测版本矩阵 |
| 安全审计 | `docs/p0-security-audit.md` | 通过，1 项残留风险（preload 面宽） |
| 安装包 | `dist/installer/视频工具箱TS_Setup_v1.15.4.exe` | 140.6 MB，`verified=true` |

## 2. 门禁矩阵

执行：`npm run test:p0`（Node 24.22.3 + Electron 45.5.0）。

| 门禁 | 结果 | 关键数字 |
| --- | --- | --- |
| `build`（shared → host → desktop） | PASS | main 350.15 kB / preload 15.08 kB / renderer 169 modules |
| `typecheck`（node + web） | PASS | 0 error |
| `test:settings` | PASS | 47/47 |
| `test:ipc` | PASS | 12/12（37 个业务通道 + 窗口平面） |
| `test:calib` | PASS | 17/17（16 组 Python 等价 + 静态断言，含 pgr 真实译稿） |
| `test:subtitle:contract` | PASS | 7/7 |
| `test:subtitle:python` | PASS | 8/8（含真 ffmpeg compose） |
| `test:home` | PASS | 5/5 |
| `test:library:contract` | PASS | 9/9 |
| `test:live:contract` | PASS | 7/7 |
| `test:media:unit` | PASS | 18/18 |
| `test:editor:unit` | PASS | 53/53 |
| `test:pipeline:daemon` | PASS | 20/20 |
| `test:live:daemon` | PASS | 9/9 |
| `test:pipeline:e2e` | PASS | 7/7 |
| `test:status-info` | PASS | 10/10 |
| `test:blocks:self` | PASS | 17 个 fixture 全部符合预期 + 无效根守卫 |
| `test:blocks:scan` | PASS | 14 条规则，0 violation，扫描 189 个源文件 |
| `test:blocks:positive` | PASS | `apps/desktop` 布局违规样本 exit=1 / bare-ipc=1；无效根 exit=2 |
| `test:csp:self` | PASS | 4 个策略样本（好/内联脚本/localhost/缺 meta） |
| `test:syntax` | PASS | 59 个脚本 |
| `test:smoke` | PASS | `modeCount=12, ffmpegOk=true, calibOk=true, changes=108, byteEqual=true` |
| `test:csp` | PASS | 构建产物 `index.html` / `overlay.html` 均为严格 CSP |
| `test:ui` | PASS | `aiNoteShown=true, deeplShown=true, deeplHidden=true, theme=light` |

Electron 专项最小路径回归（`test:p0` 之外单独执行，8/8 PASS）：

| 套件 | 结果 | 关键证据 |
| --- | --- | --- |
| `test:settings:electron` | PASS | 10 卡 / 2 密码框，get/patch/test/config 全 ok，真实配置未被触碰 |
| `test:home:electron` | PASS | 8 导航 / 7 快捷入口 / 5 字幕分段 / 10 设置卡全访问 |
| `test:subtitle:electron` | PASS | 108 处改动，`byteEqual=true`，12786 bytes 两侧一致 |
| `test:media:electron` | PASS | 下载任务完成、取消态正确、`consoleErrors=0` |
| `test:editor:electron` | PASS | 496 帧 / 3.0 s / avg 165.1 fps / p95 6.2 ms |
| `test:live:electron` | PASS | 34/34 检查，无残留 Python/ffmpeg/mpv |
| `test:transparent` | PASS | 两张截图，`problems=[]`，`consoleErrors=0` |
| `test:library:smoke` | PASS | 2 张卡片、`consoleErrors=0`、无残留进程 |

以上专项未纳入 `npm run test:p0`（避免单次门禁过长），P1 应纳入 nightly 或独立 `test:electron` 聚合。

## 3. 四项 Spike（真实 Electron 45）

| Spike | headless（stdio） | Electron 45（MessageChannelMain） |
| --- | --- | --- |
| utilityProcess 启动 Host | PASS（`node 24.22.3`） | PASS（`electron 45.5.0`） |
| MessagePort / stdio 1 MB 往返 | PASS（1,398,104 bytes） | PASS（1,398,104 bytes） |
| `node:sqlite` WAL | PASS（`count=3, reopened=3, integrity=ok`） | PASS（同口径） |
| Python MCP ping | 144 ms，`calib_ping`，Python 3.12.10 | 139 ms，同左 |

Electron spike 末尾输出 `=== P0 ELECTRON SPIKE PASS ===`；stderr 中 `TransactNamedPipe: 有更多数据可用 (0xEA)` 为 crashpad 无害日志。

## 4. TypeScript 7.0.2 结论

- 在 `.tools/ts7` 独立安装 `typescript@7.0.2`（未污染仓库依赖）。
- 对 `apps/desktop/tsconfig.node.json`、`tsconfig.web.json`、`packages/shared`、`apps/agent-host` 执行 `tsc --noEmit`：**4/4 通过，0 error**。
- 固化命令：`npm run typecheck:ts7`（`tools/gates/typecheck-ts7.mjs`，四个工程逐个 `-p --noEmit`）。
- 决策记录：`docs/adr/ADR-109-typescript-7-preview.md`。
- 正向对照：故意写错类型的文件返回 `TS2322`，确认真在检查而非空跑。
- **结论：TS7 与本仓库 P0 代码兼容；P0 不切换默认工具链**，继续用 5.9.3 构建，P1 在补完 editor/plugin 全量用例后评估切换。原因是 TS7 为原生编译器，与 `electron-vite` / `vite` 的插件链尚未做过完整回归。

## 5. 黄金语料

- 样本：`tools/fixtures/*.srt` 共 15 个，逐文件记录 `sha256 / bytes / BOM / EOL / cueCount`。
- 覆盖：`bi, ja, jpe, ko, ak, akko, endo, zho, pgren, pgr, wwoc, react` = **12/12**。
- 变体：fix-en（`fixture_fixen`）、CRLF+BOM（`fixture_bi_crlf`）均覆盖。
- `pgr` 样本：`mode_pgr.srt`（26,730 bytes）取自真实 PGR 反应片译稿《Rating Every Punishing Gray Raven Ultimate PT 2》，保留英文原行 + 中文译行；pgr 为“空表 + 侧车覆盖”模式，该样本在侧车规则下产生 2 处改动，`test:calib` 按双路等价（服务产物 == 直接引擎产物）断言。
- 校验：`npm run golden:check` 逐文件比对哈希与缺失，当前 PASS，`missing=none`。

## 6. 安装器

- `installer/build.ps1 -SkipAppBuild` 执行通过：C# 工具链编译、Electron 45 运行时装组装、`resources/app/out` + `resources/app/agent-host` 复制、ZIP 载荷、EXE 封装、自校验全部成功。
- 产物：140.6 MB，`files=91`，`uncompressed=328,061,671`，`verified=true`，SHA256 `4da63dff86025721bd87a3f2a908347cd0b406c16a24f0b7820841fff6ea3429`（见 `dist/installer/SHA256SUMS.txt`；S0 收口后重打，替换 P0 初版 `d59eb475…`）。
- **已知限制**：安装器未打包 Python 领域引擎（当前仓库 `python/` 只有 MCP 骨架；真实引擎在独立工程）。安装版要跑校准仍需 `VT_PYTHON_ROOT` 指向引擎目录，P4 迁移引擎时补齐 `resources/python`。

## 7. 与计划的偏差

1. **构建机 Node**：系统 Node 为 22.23.2，未全局升级；改用仓库内 Node 24.22.3 便携版，所有命令前置 PATH。计划要求“Node 24 LTS”，满足但非系统级。
2. **plugin-react**：计划写“最新兼容版”，实际从 5.2 升到 6.3.0（peer 要求 Vite ^8），build / UI 冒烟通过。
3. **`main` 冻结**：已建 `arch/v2`，但未对 `main` 加保护规则（属仓库托管侧配置，P1 处理）。
4. **P0 包边界**：只落 `desktop / agent-host / shared` 三包；`agent-core`、`calib-*` 留到 P2/P4，符合渐进重写。
5. **Electron 专项回归**：未全部进 `test:p0`，见第 2 节。
6. **工具脚本产物路径**：S0 复核发现 20 个 `tools/**` Electron 脚本仍指向仓库根 `out/`（v1 残留），会加载旧产物造成假绿。已统一改为 `apps/desktop/out`，8 个专项在真实 v2 产物上复跑 **8/8 PASS**。

## 8. 风险与遗留

| 级别 | 项 | 处置 |
| --- | --- | --- |
| 中 | 安装包不含 Python 引擎 | P4 迁移时把引擎与依赖打进 `resources/python`，并加安装版冒烟 |
| 中 | preload 暴露面较宽（8 个全局对象、37 个 invoke） | P2 按页面拆分 capability-based preload |
| 低 | npm 11 不自动跑 electron/esbuild postinstall | 安装文档已写明；P1 加 `postinstall` 校验脚本 |
| 低 | Electron 专项测试未全量进 CI | P1 纳入 `test:p0` 或独立 nightly |

已关闭：`pgr` 语料缺失（已补真实样本，12/12）；生产 CSP 含 `unsafe-inline` / localhost（构建期严格化 + `test:csp`）；blocks 路径错静默 0 违规（扫描根与源文件数双守卫）。

## 9. 复现

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
node -v            # v24.22.3
npm run build
npm run test:p0
npm run golden:check
npm run typecheck:ts7

# Spike（二选一）
node tools/spike/p0/stdio-probe.mjs
.\node_modules\.bin\electron.cmd tools\spike\p0\electron-host-spike.cjs

# 安装包（需先生成 apps/desktop/out 与 apps/agent-host/dist）
pwsh -NoProfile -File installer\build.ps1 -SkipAppBuild
```

## 10. P1 入口

1. `AgentHostSupervisor`：Main 内 fork / health / crash restart / 退出清理，接 `host.ping`。
2. 把 Renderer 的 Agent 请求接到 Host RPC，保留现有 35 通道不变。
3. 安装器补 `resources/python` 与 Host 路径校验。
4. 生产 CSP 已收紧；P2 继续按页面拆分 preload 能力。
5. 将 Electron 专项测试纳入门禁；语料已补齐 12/12。
