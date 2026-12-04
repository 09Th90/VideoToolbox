# Round10 界面基线清单（P0）

- 日期：2026-12-01
- 参考图：`docs/round10/refs/`（18 张，保留原始尺寸）
- 现状截图：`docs/round10/shots/`（1360×900、DPR=1，`tools/round10/audit.js` 生成）
- 几何基线：`docs/round10/geometry.json`
- 桩基线：`docs/round10/stubs-baseline.json`（8 处，收口时必须为 0）

## 1. 缩放归一假设

| 来源 | 原图 | 假设 |
| --- | --- | --- |
| v1.15.6 全窗图 | 1710×1078 | 1368×862 CSS @125%，即 1080p/125% 屏幕上的最大化窗口 |
| v3.4.0 全窗图 | 1590×1072 | 1272×858 CSS @125% |
| v3.4.0 设置内容区 | 1360×1024 | 1088×819 CSS @125%（内容区裁切） |

按此归一，参考图的壳层约为：导航 **216px**、标题栏 **50px**、状态栏 **22–24px**、正文 **14px**、控件高 **32–34px**、卡片圆角 **12px**、主色 **#00A0AA**。

现状（`geometry.json` 实测）：导航 200px、标题栏 48px、状态栏 26px、控件 30px、根字号 12px、主色 #009FAA、卡片圆角 10px。
→ P2 逐项改到上表目标值，并以 1360×900 截图与参考图（缩放到 1360 宽）目检对齐。

## 2. 18 图映射

| # | 文件 | 页面 | 版本 | 现状 | 本轮动作 |
| --- | --- | --- | --- | --- | --- |
| 01 | 01-transcribe-v340 | 字幕处理 / 语音转录 | 3.4.0 | 布局接近，命令栏缺「⋯」、无缩略图、声纹录入未接 | 按图重排 + 声纹实装 |
| 02 | 02-transcribe-v1156 | 同上 | 1.15.6 | 已对齐 | 保留，声纹筛选移位 |
| 03 | 03-translate-v340 | 字幕翻译 | 3.4.0 | 缺 保存▾ / 译文在上▾ / Prompt / ⋯ | 补齐并接线 |
| 04 | 04-translate-v1156 | 同上 | 1.15.6 | 已有 | 补 3.4.0 控件 |
| 05 | 05-calib-form-v1156 | 字幕校准（表单） | 1.15.6 | 选项散落 | 收进高级选项区 |
| 06 | 06-calib-job-v1156 | 字幕校准（作业） | 1.15.6 | 已有骨架 | 整合选项 + 续跑 |
| 07 | 07-settings-ai-v340 | 设置 / 全局 AI | 3.4.0 | 缺 Jev / 决策模型 / 自动匹配 | 全量补 |
| 08 | 08-settings-ai-v1156 | 同上 | 1.15.6 | 已有 | 保留 |
| 09 | 09-settings-asr-v340 | 设置 / ASR | 3.4.0 | 缺订阅端点提示 / 语言说明 | 补 |
| 10 | 10-settings-asr-v1156 | 同上 | 1.15.6 | 已有 | 保留 |
| 11 | 11-settings-engine-v340 | 设置 / 字幕引擎与校准 | 3.4.0 | 缺 token 预算 / 集群 / 轮次 / 音画证据 | 补 |
| 12 | 12-settings-engine-v1156 | 同上 | 1.15.6 | 已有 6 字段 | 保留 + 扩展 |
| 13 | 13-settings-storage-v340 | 设置 / 下载与存储 | 3.4.0 | 缺并发 / 工作目录 / Cookie 段 | 补 |
| 14 | 14-settings-storage-v1156 | 同上 | 1.15.6 | 目录两项 | 保留 |
| 15 | 15-settings-appearance-v340 | 设置 / 界面与外观 | 3.4.0 | 只有主题三件套 | 7 背景槽 + 遮罩 + 不透明度 + 模糊 |
| 16 | 16-settings-appearance-v1156 | 同上 | 1.15.6 | 已有 | 保留 |
| 17 | 17-settings-about-v340 | 设置 / 更新与关于 | 3.4.0 | 两个按钮 disabled，无检查更新 | 实装 |
| 18 | 18-settings-about-v1156 | 同上 | 1.15.6 | 静态 | 保留 |

## 3. 桩基线（8 处）

| 文件:行 | 标记 | 说明 |
| --- | --- | --- |
| features/harness/page.tsx:19 | 未接入 | 页面副标题 |
| features/harness/page.tsx:54 | 未接入 | 日志占位 |
| settings/legacy/AboutSection.tsx:14 | 尚未随包 | 许可全文按钮 |
| settings/legacy/AboutSection.tsx:17 | 尚未随包 | 组件来源按钮 |
| settings/legacy/LegacySections.tsx:16 | 未接入 | 只读快照标题 |
| settings/legacy/SyncSection.tsx:14 | 未接入 | 同步说明 |
| settings/legacy/SyncSection.tsx:18 | 未接入 | 同步 chip |
| subtitle/components/TranscribePane.tsx:191 | 未接入 | 声纹录入按钮 |

## 4. 交互缺口（除桩文案外）

- 语音转录：引擎下拉 `onChange` 空实现；格式写死 SRT；声纹筛选仅本地 state；「⋯」不存在。
- 字幕翻译：无 保存 / 译文在上 / Prompt 入口；表格只读。
- 字幕校准：片源模式外的 5 个开关不在当前页（历史 `CalibSection` 里）。
- 设置：`ui` 组只有主题/主题色/缩放；`dirs` 无并发/Cookie；`ai` 无 Jev；`calib` 无预算/集群/轮次/音画证据；关于页无检查更新。
- 自动化：整页 `disabled`，无窗口枚举/抓帧/模板/投稿。
- AI 托管：页面无任务运行。
