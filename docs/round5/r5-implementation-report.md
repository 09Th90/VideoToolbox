# R5 实现报告：I4 下载/合并/切片接真（Python 单栈 + panel 积木）

- 日期：2026-11-28
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`
- 执行模式：T2 全量下沉（子模型起草/探测/测试，主模型计划/派发/审查集成/报告；并发 3 空槽补派）
- 输入：ADR-0002 冻结契约（media-adr.md + media-service.schema.json 26/26）、engine-inventory、六路探测报告
- 一句话结论：**25 业务通道接线完整，download/merge/split 生产只运行 Python 引擎；三块积木落地（merge/split 经 panel 挂进 download 页，导航仍 7）；DownloadPage mock 退役；门禁 14 规则 0 违规；真实工程三轮拔插通过；学习库含 mtime_ns 全程零写入。** 真实外网/供应商、安装包、原生 GUI 点击仍未验，**不宣布整个迁移项目完成**。

## 1. 交付判定

| 验收项 | 结果 | 证据 |
|---|---|---|
| typecheck / build | **PASS** | exit 0 / 0 错（node+web） |
| Python 媒体服务 | **PASS** | tests.test_media_service **49/49**；schema 26/26 examples + 服务输出双口径校验；引擎零改动（审计 §1 mtime 核实） |
| Python 字幕回归 | **PASS** | tests.test_subtitle_service **32/32**（agent_cli 注册后复跑） |
| TS 契约/IPC | **PASS** | subtitle:contract 7/7（25 通道）、ipc 12/12、ipc-registry 58/58 |
| 媒体适配层单测 | **PASS** | test:media:unit **18/18**（fake runner，含 F1 负例 + height:null 锁定 + [jobId] 前缀断言） |
| 媒体 Python 端到端 | **PASS** | test:media:python **50/50**（真 Python，封网 env，隔离负例） |
| 媒体 Electron 实机 | **PASS** | test:media:electron：27 键、probe 1 档、merge ok、split 2 段、download nFiles=2、**4 条 [jobId] progress 到渲染层**、cancel 幂等、partial 不当成功、consoleErrors=0、**不注入 VT_MEDIA_SERVICE_ENTRY**（生产默认入口） |
| 媒体拔插（副本） | **PASS** | test:media:plug 7 轮 build+check |
| **真实工程拔插** | **PASS** | download 7→6→7（双板块缺席/恢复、默认页回退 home）；merge/split 移出 nav 仍 7、各自板块缺席→恢复；三次 RESTORED_VERIFIED；settings 10 卡/字幕 5 段不回归 |
| panel 壳层 + 门禁 | **PASS** | blocks:self **17/17**、blocks:scan **14 规则 0 violations**；host/slot 唯一、panel 不进导航、mountPanel 惰性+同实例 |
| 设置/校准/状态/首页 | **PASS** | settings 46/46、calib 16/16、status-info 10/10、home 4/4；settings:python 1/1、real PASS、electron 10 卡 2 密码框；status-info:electron **19/19**（未新增 FeatureSpec） |
| 字幕全链回归 | **PASS** | subtitle:python 8/8、subtitle:electron 27 键 108 byteEqual、subtitle:plug PASS、smoke 108 byteEqual、ui PASS |
| 生命周期挂接 | **PASS** | index.ts 启动 cleanupMediaJobDirs（异步不阻塞）、退出 cancelAllDownloads（5s race）→quit |
| 学习库零写入 | **PASS** | SHA256=3B405C4E…F4680C、2224530 字节、**mtime_ns=1795839878258491000** 全程逐位一致（7 轮 build+7 轮 Electron+8 项回归） |

## 2. 交付清单

**Python（新增，引擎零改动）**
- `src/features/_media_cli.py`（40 行薄壳）+ `src/features/_media_service.py`（1453 行，5 op runner）
- `tests/test_media_service.py`（49 用例）；`agent_cli.py` +4 行注册（无 FeatureSpec，status 保持 19/19）
- 取消机制：`<数据根>/data/media_jobs/<sha256(jobId)[:24]>/` job.json 5s 心跳 + cancel.request 500ms 轮询→Event；清理走引擎 `_cleanup_cancelled`

**TS 主进程**
- `src/main/services/media-python.ts`（1294 行，照 subtitle-python 结构；wire→DTO 失败 jobId/error 提升、partial 不当成功、split segments 校验 ok+partial 双路径）
- `src/main/services/download-queue.ts`（444 行，并发 2/1–6/FIFO/重复键/排队取消不 spawn/cancelAll≤5s/24h 清理）
- `src/main/ipc/features/{download,merge,split}.ts` + `ipc.ts` mounts 11→14 + `preload` +5 方法（SubtitleApi & MediaApi）
- `src/shared/ipc-contract.ts` 25 通道四表 + `types.ts` 18 DTO + MediaApi + LogScope 'download'
- `src/main/index.ts` 生命周期挂接

**渲染壳 + 积木**
- panel 机制：feature-types/manifest/registry + App.tsx（listPanels/mountPanel，惰性+同 slot 缓存+api/config/events 同实例）
- `features/download`（page 61 行，宿主页纵向装配 panel）/ `features/merge`（45 行，panel slot merge order 10）/ `features/split`（45 行，panel slot split order 20）
- 共享上移 `ui/FileSlot.tsx`、`ui/DirField.tsx`、`lib/clipboard.ts`
- 门禁第 14 条 `cross-feature-import`（积木内所有源文件，静态+动态 import）+ validateManifest panel 子校验

**退役**
- 删 `pages/DownloadPage.tsx`（295 行 mock）；legacy-pages 3→2（edit/pipeline）；mock.ts 删 DL_LOGS/MG_LOGS；全仓零残留

**测试基建**
- `tools/media/`：media-service.test.ts / python.test.ts / electron-ipc-check.js / media-plug-test.mjs / lib/harness.mjs（import subtitle harness 复用隔离 + 封网正向代理 mock）
- package.json +test:media:unit/python/electron/plug
- home-electron-check.js +HOME_PANEL_HOST/PRESENT/ABSENT 开关（未设置行为不变）

## 3. 基线变化（对照 baseline-r5.md）

| 项 | 改前 | 改后 |
|---|---|---|
| 业务通道 | 20 | **25**（+download 3/merge 1/split 1） |
| window.api 键 | 22 | **27**（25 invoke+2 事件） |
| 门禁规则/夹具 | 13/16 | **14/17** |
| legacy 页 | 3 | **2** |
| features 目录 | 5 | **8**（导航仍 7，merge/split 隐藏） |
| Python status | 19/19 | **19/19 不变** |
| 事件通道 | 2 | **2 不变**（scope +download） |

## 4. 审计与修复（audit-r5.md）

**无 P0 契约违反。** 四份实现报告自述偏差逐条核实属实。

| 项 | 处置 | 状态 |
|---|---|---|
| F1 split partial 缺 segments 校验（报告与代码不符） | partial 分支补校验 + 负例测试 | ✅ 修复+抽查签核 |
| F2 生命周期未挂接 | index.ts 启动/退出挂接 | ✅ |
| F3 Python detail 未过滤 URL 查询串 | `_sanitize_urls` 接入 log/detail/brief/信封 + 负例 | ✅ 修复+抽查签核 |
| F4 env 入口无文件名白名单 | 与 subtitle 同口径，记录不改 | 记录 |
| F5 ark.py 12:24 改写 + KB 备份 12:21–12:24 | **并行校准活动**（非 R5；90 秒 4 次爆发夹带源码编辑、库内容往返），归档澄清 | 记录 |
| F6 nFiles max(1,…) / F7 cancel deadline 边界 | 契约未明确边界，记录不改 | 记录 |
| F8 smoke/subtitle:electron 直接校准 spawn 缺隔离 | env 补齐 + --kb 防御；mtime_ns 零变化实证 | ✅ 修复+终验 |
| 集成 bug：height:null→Number(null)=0→invalid-request | nullableNumber null 保持 null + 单测锁定 | ✅ 实测发现修复 |

## 5. 契约强制的 UI 裁剪（与 Qt 版差异，已写入各 README）

1. 无暂停/继续（冻结 op 集没有）；任务六态：排队中/下载中/取消中/已取消/完成/失败
2. 合并无扫描预览 op → 结果 items 表展示；selection 恒空（perfect/duration，force 含 name_only）
3. 切片无解析预览 op → 结果段表；解析错误由 split-run 信封回传引擎原文
4. 并发只读展示「并行上限 2」（25 通道无队列配置 op）
5. 无 split 中止按钮（R5 不支持外部取消 split）
6. 完成不自动打开文件夹 → 路径展示+复制
7. 任务表速度/剩余恒「—」（ProgressPayload 无速度/ETA 字段）
8. download feature.json 声明 6 services（3 媒体+3 设置，门禁第 7 条强制）

> 恢复预览/暂停/并发配置需新增 op，走下一轮契约修订。

## 6. 诚实边界（未验项，照实列）

1. **真实外网下载/真实供应商**：全部 127.0.0.1 本地 mock + 仅转发本机的正向代理 + VT_PROXY_LOCK=0 封网；封网以绑定地址与代理白名单为依据，**未抓包验证**。P5a 封网前开发期运行触发过引擎出网探测（gstatic/youtube cookie，仅探测无下载），最终证据运行零外部流量。
2. **安装包/打包落位**：Python 根、_media_cli.py 在安装包中的落位与默认入口解析未验。
3. **原生 GUI 点击**：文件对话框/窗口按钮鼠标点击未自动验（ui 冒烟为脚本点击）。
4. **跨平台**：仅 Windows 11；macOS/Linux 未验。
5. **Windows 取消清理竞态**：引擎一次性 _cleanup_cancelled 可能落后 TerminateProcess 句柄释放，残留 .part + partialOutput=true 是 ADR §5.3 契约合法形态（引擎不改）；不变量「partialOutput⟺目录残留、绝不残留成品」已断言。
6. **并行校准活动**（F5）：12:21–12:24 ark.py 改写与 KB 备份非本轮所为；若用户未开并行校准会话，来源需另查。

## 7. I3 口径修正

I3「全部测试零写入、mtime 前后一致」**限定为 harness 链**（test:calib / test:subtitle:python）。test:smoke / test:subtitle:electron 的直接 Python 校准 spawn 原缺隔离 env（cwd 相对 LEARNED_KB_DEFAULT → 真实库同字节双写），本轮 F8 补齐后 mtime_ns 零变化实证。根修（sync 值相同不置 changed / KB 解析尊重 VT_DATA_ROOT）属引擎改动，超出本轮授权。详见 kb-write-trace.md。

## 8. 复跑命令

```powershell
cd 'D:\Agent Work\软件开发\视频工具箱-TypeScript'
npm run typecheck; npm run build
npm run test:media:unit; npm run test:media:python; npm run test:media:electron; npm run test:media:plug
npm run test:settings; npm run test:ipc; npm run test:status-info; npm run test:home
npm run test:subtitle:contract; npm run test:calib; npm run test:subtitle:python; npm run test:smoke; npm run test:ui
npm run test:subtitle:electron; npm run test:subtitle:plug; npm run test:home:plug; npm run test:settings:plug
npm run test:blocks:self; npm run test:blocks:scan
# Python（源工程根）
tools\python\python.exe -m unittest tests.test_media_service -v
tools\python\python.exe -m unittest tests.test_subtitle_service -v
```

## 9. 下一轮建议

1. I5 字幕编辑页（最大风险，先 mpv --wid spike）；I6 流水线编排调 Python 服务
2. 真实供应商隔离验收（一次性凭据+独立数据根）；打包落位 + 安装后默认入口 smoke
3. 契约修订候选：合并扫描预览 op / 切片解析预览 op / 暂停 op / 队列并发配置 op / ProgressPayload 速度+ETA 字段
4. sync 引擎根修（消除同字节重写）；原生 GUI 自动化点击
5. 并行校准活动来源确认（F5）

## 10. 证据索引

- 包报告：p1-service-report.md / p2-main-report.md / p3-shell-report.md / p4-features-report.md / p5a-media-python-report.md / p5b-integration-report.md
- 审计与诊断：audit-r5.md（含主模型裁决）/ kb-write-trace.md
- 基线与终验：baseline-r5.md / r5-final-verification.md
- 日志：docs/round5/logs/（baseline/p1-p5b/audit 相关/r5-real-plug-*/r5-regression-* 共 40+ 份）