
# features/merge — 音画合并（download 宿主页 panel 板块）

## 职责

- **自动配对**：输入目录 + ASS 处理 + 强制开关 + 输出目录 → 「开始合成」；
  服务内部 `scan_media` + `smart_pair` 扫描配对，结果 items 表展示每对产物。
- **手动合并**：视频 / 音频必填文件槽 + 字幕可选槽（`ui/FileSlot`，支持拖放） +
  ASS 处理 + 输出目录（留空=视频所在目录）→ 「开始合并」。
- 通过 `panel{host:"download",slot:"merge",order:10}` 装配进视频处理页；
  自身 `nav:{show:false}`，不渲染页面级标题 / 导航（宿主页渲染「音画合并」h2）。

## 依赖

| id | 通道 | 用途 |
|---|---|---|
| merge.run | merge:run | 合成（引擎 `merge_pair`；全失败 failed、部分成功 partial） |

目录 / 文件选择不经本积木 api.ts：共享组件 `ui/DirField`（settings.pickDirectory）
与 `ui/FileSlot`（dialog.pickMedia）直接持有宿主 api，故 services 只声明 merge.run
（ADR §8.3 冻结表口径）。选择 / 拖入的旁路提示写入面板日志（workspace.notify）。

## 契约裁剪记录（与 Qt `features/merge/page.py` 的差异）

| 裁剪 | 原因 |
|---|---|
| 无「扫描配对」预览表（配对结果 / 行选中 / 全选按钮） | 冻结 op 集无扫描预览 op；自动模式输入目录→开始合成，服务内部扫描配对 |
| selection 恒空 | 语义 = 只合成 perfect/duration，force=true 才含 name_only；卡片说明注明 |
| 手动模式无逐对重试按钮 | 服务侧已实现「首次 copy 失败 → H.264 重编码重试一次」（仅 manual），UI 不重复暴露 |
| 无输出文件夹自动打开 | R5 裁剪 6：结果 outDir 展示 + 复制路径按钮 |
| 拖放只在手动子页生效的页级分派 | TS 壳层拖放按 FileSlot 槽位接收；页面空白处拖放未实现（与 Qt 全页接收不同） |
| partial 显示「部分成功」横幅，不得显示为完成 | ADR D13 |
| 目录固定（持久化） | 输入文件夹 / 输出文件夹 / 手动输出文件夹经 `lib/persisted-dir` 存 localStorage（键 `vt.dir.merge.*`）：填写 / 选择即写入，清空即取消固定，重开应用或面板重新挂载后回填并沿用 |

## 事件约定

- 日志 / 进度 scope 固定 `download`（D11）。
- 面板运行期间收到的 scope=download 日志 / 进度收进面板视图；空闲期的同类事件
  只进宿主页（download）日志桶，避免全量日志维护两份。
- 合并进度无 jobId 前缀（主进程只给下载队列打包 jobId）。

## 文件

- `api.ts`：唯一 IPC 出口（mergeRun 薄包装 + 手动 pairs 装配 + 字幕类型归一）。
- `hooks/useMergeWorkspace.ts`：auto/manual 状态机 + partial 语义。
- `components/MergeForm.tsx` / `components/MergeResultCard.tsx`。
- `styles/merge.css`：`mg-` 前缀局部样式。
