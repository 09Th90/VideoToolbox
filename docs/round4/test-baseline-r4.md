# 第四轮 · 测试基线（真实 Python 链路）

- 日期：2026-11-28
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`
- Python 解释器：`D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`
- 真实字幕服务入口：`D:\Agent Work\软件开发\视频工具箱\src\features\_subtitle_cli.py`
- 约束：R4-04 当时只改测试、`package.json`、`tools/subtitle/**`、Electron/plug 测试、`tools/gates`、`docs/round4`；未修改生产 `src` 与 Python。
- **I3 更新（2026-11-28）**：生产 `src` 已按契约修改并删除旧引擎；本文第 4/5 节的旧缺口已关闭。最终判定以 `docs/round4/i3-integration-report.md` 为准。

## 1. 本轮测试口径切换

| 脚本 | 状态 | 说明 |
|---|---|---|
| `test:calib` | **重写** | 服务/IPC 产物 vs 直接 Python 引擎产物，逐字节比较；覆盖 BOM / CRLF / 序号 / 时间轴与旧模式映射 |
| `test:calib:legacy` | **I3 删除** | 旧 `tools/calib_equiv_test.ts` + `calib_modes_test.ts` 随 TS 引擎一起退役；不再有“不计入生产”的保留项 |
| `test:subtitle:contract` | 新增 | schema / 适配器常量 / 20 通道 / 设置 4-21-10 静态契约 |
| `test:subtitle:python` | 新增 | 真实 Python 服务直连：statsOnly、翻译本地 mock、ASR 本地 mock、compose、AI fake、超时、进程树、大响应 |
| `test:subtitle:electron` | 新增 | 真实 Electron + preload + IPC → Python：20 个 invoke 方法、statsOnly 零写入、机械校准字节一致、日志事件 |
| `test:subtitle:plug` | 新增 | subtitle 整目录拔插：7 导航 / 5 段 → 6 导航 / 无字幕页 → 7 导航 / 5 段 |
| `test:smoke` | **更新** | 旧 111 改为 108；不再对 `py_bi.srt` 过期夹具比较，改为同次运行直接 Python 产物逐字节比较 |

## 2. 实测结果

| 命令 | 结果 | 关键数字 |
|---|---|---|
| `npm run test:subtitle:contract` | **I3 7/7 PASS** | 42 defs；17 valid / 11 invalid；20 通道；4 组 / 21 字段 / 10 卡；新增退役与窗口契约断言 |
| `npm run test:subtitle:python` | **8/8 PASS** | statsOnly 108；翻译/ASR 本地 mock；compose 3 模式；超时/树杀/大响应 |
| `npm run test:calib` | **16/16 PASS** | 4 个格式夹具 + 10 个旧模式 + 2 个静态防回流断言；耗时约 155s |
| `npm run test:subtitle:electron` | **PASS** | 22 个 window.api 键（20 invoke + 2 事件）；IPC/直接产物均 12786 字节，`byteEqual=true`；statsOnly 108 且目录无新文件；收到 17 条 `subtitle:log` |
| `npm run test:smoke` | **PASS** | `changes=108`；IPC 产物与直接 Python 产物均 12786 字节，`byteEqual=true` |
| `npm run test:subtitle:plug` | **PASS** | 7 导航 / 5 段 → 6 导航 / 无 `#page-subtitle` → 7 导航 / 5 段 |
| `npm run test:home:plug` | **PASS** | home 在位 7 导航 / 6 快捷入口；移出 6 导航；恢复 7 导航；字幕 5 段、设置 10 卡不回归 |
| `npm run test:blocks:self` | **16/16 PASS** | 13 条规则 + 正/负例夹具 |
| `npm run test:blocks:scan` | **0 violations / 0 files** | 真实工程清零 |

### 2.1 字节一致性

- 机械校准 `fixture_bi.srt`：服务路径与直接 `agent_cli.py calibrate` 路径均为 **12786 字节**，BOM、CRLF、序号、时间轴不漂移。
- 旧参考夹具 `py_bi.srt`（12792 字节，比当前 Python 多 6 字节）及 `py_mode_ja` / `py_mode_akko` / `py_mode_wwoc` 已在 I3 退役删除；新 `test:calib` 不再保留这些过期期望。
- 10 个旧模式（ja/jpe/ko/ak/akko/zho/pgren/wwoc/react/zel）的服务产物与直接引擎产物全部字节一致。

## 3. R4 阻塞项判定

| 项 | 判定 | 证据 |
|---|---|---|
| DeepL / DeepLx | **本地契约通过** | 127.0.0.1 mock；DeepL form + `auth_key`，DeepLx `translations` 字符串数组；输出为「原文在上、译文在下」双语；密钥不进日志/响应。真实供应商未请求，**不声称真实供应商通过** |
| ASR 有效分支 | **本地链路通过** | `127.0.0.1` Whisper 兼容 mock + 临时 `VT_DATA_ROOT`；1 秒短媒体生成 1 条 SRT；`.tmpaudio.m4a` 清理；失败路径 `result.failed=1`、job.error 有值、无半成品 |
| compose Windows burn | **通过** | soft → mp4 含 `mov_text`；burn → mp4 无字幕流；mkv → 含 `subrip`；真 ffmpeg 短媒体实测，失败即 `R4 BLOCKING` 断言 |
| AI 同路径原子替换 | **通过（fake AI）** | monkeypatch `calib_ai_run`；第 2 轮同路径 `resumeFrom=out` + `overwrite` 原子替换；第 3 轮失败不污染原文件，`.vt_calib_ai_` 临时目录清零。**只证明服务/文件语义，不代表真实 AI 供应商** |
| statsOnly 零写入 | **通过** | 服务与 IPC 适配器均返回 `changes=108`，`out/report=null`，临时目录无新增文件 |
| 超时 / 进程树 / 大响应 | **通过** | `timeoutMs=1` → `timeout` 信封且无产物；假 CLI 子进程 800ms 硬超时后 `taskkill /T /F` 清树；`maxStdoutBytes=1024` 返回 `stdoutLimitHit=true`，stdout ≤ 1024 字节 |
| 密钥 / 半成品 / 临时文件负例 | **通过** | 密钥仅 stdin/请求体；AI 失败无半成品；ASR 失败无 srt/tmpaudio；statsOnly 零写入；大响应不解析截断 JSON |
| 20 业务通道 | **通过** | 见 `20-channel-matrix.md`；contract 静态 20/20，electron 检查 20 个 invoke 方法 + 2 个事件订阅 |

## 4. 旧集成缺口（I3 已关闭）

### R4-OPEN-01：Python 默认字幕服务入口缺失 → **已解决**

- R4-04 当时：TS 适配器默认入口为 `<Python root>/src/subtitle_service.py`，该文件不存在；测试用 `VT_SUBTITLE_SERVICE_ENTRY` 指向 `src/features/_subtitle_cli.py`。
- I3 实际：`src/main/services/subtitle-python.ts` 的生产默认入口已改为 `src/features/_subtitle_cli.py`；`tools/electron_smoke.js` 显式 `delete process.env.VT_SUBTITLE_SERVICE_ENTRY` 仍 `SMOKE PASS`（108 / byteEqual=true），证明走生产默认解析。
- 因此该条不再是集成阻塞项；剩余风险只是「安装包内 Python 根/入口落位」，列入 I3 未验项。

## 5. 旧 TS 引擎边界（I3 已退役）

- 旧 TS `processBuffer`、`calib-ai.ts`、`calib-data.ts`、`translate.ts`、`transcribe.ts` 与 `src/main/data/calib-terms.json` **已删除**；`test:calib:legacy` 已移除。
- 生产通过口径 = `test:calib` / `test:subtitle:*` / `test:smoke` / `test:subtitle:electron`，全部来自真实 Python 服务。
- `tools/subtitle/contract.test.ts` 断言五文件与术语表不存在；门禁 `subtitle-engine-bypass` 覆盖 IPC / preload / 渲染层回流，并扩展到 `calib-data` / `calib-terms` / 旧函数名。

## 6. 复跑顺序

```powershell
Set-Location "D:\Agent Work\软件开发\视频工具箱-TypeScript"

npm run test:subtitle:contract
npm run test:subtitle:python
npm run test:calib
npm run test:subtitle:electron
npm run test:smoke
npm run test:subtitle:plug
npm run test:home:plug
npm run test:blocks:self
npm run test:blocks:scan
```

## 7. 门禁夹具

| 夹具 | 期望 |
|---|---|
| `window-contract-good` | 无违规 |
| `window-contract-bad` | `window-contract` |
| `calib-dual-write` | `calib-dual-write` |
| `subtitle-engine-bypass` | `subtitle-engine-bypass` |
| `settings-secret-leak` | `settings-secret-leak` |
| `settings-dual-write` | `settings-dual-write` |

门禁规则共 13 条：`sibling-page-import`、`renderer-node-electron`、`bare-ipc`、`window-contract`、`missing-feature-json`、`invalid-feature-json`、`manifest-service-undeclared`、`page-too-large`、`page-bridge-bypass`、`settings-dual-write`、`calib-dual-write`、`subtitle-engine-bypass`、`settings-secret-leak`。
