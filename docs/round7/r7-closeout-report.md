# Round7 收尾报告：I5 字幕编辑页完成

- 日期：2026-11-29
- 判定：**I5 完成**——编辑主体（P1-P3）+ live 播放器集成（P6 五包）+ mock 退役（P7-1）+ 测试挂载/拔插（P7-2/3/4）+ 全量终验（P7-5，主模型亲验）全部通过
- 收尾（P7-6）由主模型直接执行：本报告 + r7-report.md 头部标注 + 长期记忆

## P7-5 全量终验（主模型亲验，2026-11-29）

### 基线 16 项同口径回归：全绿

| 项 | 结果 | 项 | 结果 |
|---|---|---|---|
| typecheck | 0 错 | calib | **16/16**（108 byteEqual） |
| build | 152 modules | subtitle:python | **8/8** |
| blocks:self | PASSED | media:unit | **18/18** |
| blocks:scan | 14 规则 **0 违规** | media:python | **23/23**（取消时序修后） |
| ipc | **12/12**（30 通道） | smoke | **PASS** 108 byteEqual |
| subtitle:contract | **7/7**（30 通道） | ui | **PASS** |
| home | **4/4**（7 导航） | editor 四套件 | **84/84** |
| status-info | **10/10** | editor:electron | **13 项 PASS** 165fps |
| settings | **46/46** | 真实拔插复核 | **19/19 diff=0** |

### 合规审计

- 通道 30：contract 7/7 锁定；agent_cli.py editor 注册 additive（L139-144 带契约注释），不背外部改动
- features 无 fs/net/electron 直用：唯一命中 `subtitle/verify/*.mts` 为 I3 期 dev 验证脚本（门禁排除域），非生产
- 无 window.api/filePath 直用（page-bridge-bypass + grep 零命中）
- 外部漂移单列：calib_core `{_doc,cli,engine,mention,state}` + subtitle_learned_kb.json + 62 文件工作树未提交增量 = **Python 侧并行开发，迁移范围外，不判红**

### 基线口径（本轮裁决，长期有效）

「引擎绝对 sha == 历史基线」判据已被并行开发打破，**改为 run-delta=0**：每项验证紧包裹 A/B（跑前/跑后指纹一致即 PASS），开工快照参考基线，外部漂移单列。本轮 A/B：KB `a4323694…`/2224530/mtime_ns 前后逐位一致。

## 已知边界（不粉饰）

1. **U-07 残余**：透明窗口远程桌面/无 DWM/OBS 捕获/多屏混合 DPI/用户拖拽边缘 resize 未验（本环境 200% DPI setBounds/maximize/restore 零错位）；翻车走 S4 兜底（HEVC 直解/ffmpeg 代理）
2. 2000 cue 165fps 为单机实测；倍速阈值 ≥1.25（原始 1.43/1.40）
3. 旧 `electron-live-check.js` 保留 speed-ratio 已知测量缺陷（EOF 时序），新 `editor-check` 同项 pass；`P72_FORCE_RED` 负向缝默认关（tools 侧）
4. gb18030 round-trip 为内容级（引擎「写出统一 UTF-8」）；skippedLines 计序号行（引擎口径透传）
5. **环境踩坑（值得沉淀）**：Node v22.23.2 本机 `fs.cpSync` 递归确定性 AV（0xC0000005，同/跨卷均复现）→ 手工递归拷贝替代；「先备份校验后删除」顺序设计挡住了崩溃

## 退役清单（P7-1，主模型终审）

删除：`pages/EditPage.tsx`、`ui/ComposeModal.tsx`；legacy-pages 仅 pipeline；fmtTimecode 删不迁（新 edit 用 msToShortClock）；pages.css 逐类裁剪 19 legacy + 7 重复；mock.ts 不动；`#page-edit` 唯一来源 `features/edit/page.tsx:83`；build 152 modules（原 154）

## 挂载脚本

`test:editor:python`(31) / `test:editor:unit`(27=15+12) / `test:editor:electron`(13 项) / `test:editor:plug` / `test:transparent`

## 下一步（I6 流水线 / 视频库接真）

按依赖表：pipeline 编排器调 Python 服务（pipeline.start 内部调其他服务，不碰下游实现）；library 接 `library.scan`（当前 mock 预览）。沿例：先冻结契约（行为盘点→ADR→schema）再实现。

## 证据索引

- 阶段报告：p1/p2/p3/p4/p5/p6-{inventory,u07,2,3,4,live-preview}/p7-{1,2,3,4}-report + editor-e2e-report
- 判定：logs/p6-u07-verdict.json、p7-{2,3,4}-{sidecar,plug-real-evidence}.json、p7-fingerprint-before.json
- 本终验：主模型亲跑（见正文数字），日志 docs/round7/logs/