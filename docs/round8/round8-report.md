# Round8 报告：视频库接真（A）+ 流水线接真（B）—— 7 页全接真达成

- 日期：2026-11-30
- 判定：**I0 视频库 + I6 流水线完成，7 个导航页全部接入真实后端**（主模型亲验）
- 通道：30 → 33（A：library:scan/thumbs/shell:open）→ **34**（B：pipeline:command；pipeline:state/log 独立事件平面不计）
- 里程碑：mock 导航页清零（PipelinePage/legacy-pages 整文件删除）

## A 视频库接真（A-0/1/2，详见 a-*-report.md + library-adr.md）

- Python `src/features/library/_library_service.py`(307)/`_library_cli.py`：library.scan/thumbs，无 Qt，_service_kit 骨架
- TS library-python.ts(718) + library/shell handler；library 页重写六态机 265 行；退役 preview.ts/LIB_ITEMS/THUMB_GRADIENTS/占位通道
- **shell:open** 新增系统壳层打开（showItemInFolder/openPath），补 I5 「完成不自动开文件夹」缺口
- 新增 **test:syntax 门禁**（check-syntax.mjs，固化一次冒烟脚本 const 重复声明 SyntaxError 事故）
- 亲验：python.test 10/10 + parity 9 组、门禁全绿、KB run-delta=0
- 发现并修复：library 冒烟首跑冷启动 flaky → B 轮改快照前 quit+轮询退出（断言未放宽），复跑绿

## B 流水线接真（B-1/2/3，详见 b-*-report.md + b-2-interface-freeze.md）

- Python `_pipeline_daemon.py`：常驻 daemon，编排器调下游 Python 服务（不碰下游实现、不写第二套引擎）
- TS `pipeline-daemon.ts`(1169)：参照 player-daemon，requestId 关联/seq 丢过期帧/崩溃重启≤3 归本层（0 干净退出不重启、2/3 配置性失败不重启、1 计次）/quit→1500ms→killProcessTree/**spawn 前产品参数白名单**（argv 永不含 --fake-stages/--allow-prod-state）/首屏后懒启动/失败如实降级
- features/pipeline 16 文件，page 139 行/hook 334 行；链接入队/自动开关/并发槽 1–8/阶段轨道/重试/清空二次确认/日志面板/ai_calib 只读；加载·空·失败三态
- 退役 PipelinePage.tsx + legacy-pages.tsx（整文件）+ PIPE_LOGS/PIPELINE_JOBS + pipeline CSS，grep 0 命中

## 主模型亲验（2026-11-30）

| 项 | 结果 |
|---|---|
| **27 项全量回归** | **27/27 pass，红 0 待补 0**（亲跑 run-b3-regression.mjs） |
| 流水线三套件 | daemon **20/20** · python **6/6** · e2e **7/7** |
| typecheck / build | 0 错 / **164 modules** |
| blocks / syntax | 14 规则 **0** / 45 脚本 0 失败 |
| ipc / contract / home | 12/12 / 7/7（**34 通道**）/ **5/5**（导航 7，legacy **0**） |
| 退役核实 | PipelinePage/legacy-pages 删、PIPE mock 零残留、features/pipeline 16 文件/page 139 |
| **拔插** | **7→6→7**（216→201→216 modules），三相位 consoleErrors=[]，16 文件 mismatch 0 |
| **KB run-delta** | `a4323694…`/2224530/mtime 前后逐位一致 |
| **pipeline_state run-delta** | `cfa941a7…`/**930606 B**/mtime 2026-11-27 21:54 前后逐位一致（生产状态零写入，无 lock/crash） |
| netguard | sitecustomize 注入，0 socket 尝试，11 条 daemon argv 数据根全在 %TEMP% |
| 进程残留 | electron/python/pythonw/ffmpeg/mpv **0** |

## 偏差与裁决（照实，均不阻塞）

1. `--fake-stages` 只替换 run 未替换 ready：裸 addLink 无本地媒体时 calib1 停 waiting；e2e 用本地 mp4+srt 夹具满足真实谓词驱动全链。建议补丁（同置 sd.ready）留下轮，本轮未改 daemon。
2. ADR D8：实际只 `--fake-stages` CLI，无 `VT_PIPELINE_FAKE_STAGES` env；测试走 supervisor testIsolation 显式带参。
3. 链接链 7 阶段（merge 只属目录链），「8 阶段」为全量口径。
4. library 冒烟首跑红已修（quit+轮询后快照，断言未放宽）；未归属 pid 枚举器改按命令行归属，再出现判红不掩盖。
5. subtitle:writeSrt 契约在但渲染层 0 调用（保存走 saveSrt）；settings legacy ACCENTS/BG_PAGES + 4 死导出未擅动。
6. 后端 progress 只追踪下载阶段；终态「8/8」由 stages 计数派生，未伪造后端值。

## 下一步（I7 实时字幕悬浮窗）

7 页全真后进入新增迭代：I7 实时字幕 + 悬浮窗（overlay BrowserWindow 透明/置顶/穿透/滚轮字号，Python live.service）→ I8 自动化投稿/AI 托管 → I9 打包双轨。沿例先冻结后实现。

## 证据索引

- A：a-0/1/2-report.md、library-adr.md、library-inventory.md、logs/a-*
- B：b-2/3-report.md、b-2-interface-freeze.md、round8-status.md、logs/b-3-{e2e-summary,netguard-argv,prodstate-{A,B,compare},regression-summary,pipeline-plug-evidence}.json
- 截图：spike-shots/b-3-pipeline-{success,empty,failed,nav}.png（2720×1800）
- 本终验：主模型亲跑（27/27 + 三套件 + 门禁 + 双指纹 A/B + 拔插证据）