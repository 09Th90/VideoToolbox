<!-- @version 4.22.5 -->

# features/download — 视频处理（宿主页）

## 职责

视频处理宿主页（R5 接管 legacy `download`）：

1. **视频下载本体**：链接粘贴 / 画质探测（`download:probe`，只列 ≥720p，首档推荐）
   → 加入并行下载（`download:start`，Promise 只在终态 resolve）→ 任务表 + 取消选中
   （`download:cancel`，排队与运行中统一经此通道，主进程队列分流）。
2. **宿主装配**：按 `shell.listPanels('download')` 的 order 纵向装配 `merge`（音画合并）
   与 `split`（视频切片）两个 panel 板块；本页不 import 兄弟积木（门禁第 14 条）。
3. **保存位置**：唯一真源是 Python 设置 `dirs.download`——挂载时 `settings:get` 读快照，
   浏览 / 回车改值后 `settings:patch` 写回；`download:start` 恒传 `dir:null`
   （ADR §7.2：TS 不传默认值、不猜目录）。

## 依赖（feature.json services）

| id | 通道 | 用途 |
|---|---|---|
| download.probe | download:probe | 画质探测 |
| download.start | download:start | 入队；终态收口 |
| download.cancel | download:cancel | 取消（幂等） |
| settings.get | settings:get | 读 dirs.download 快照 |
| settings.patch | settings:patch | 写回 dirs.download |
| settings.pickDirectory | settings:pickDirectory | 浏览保存位置 |

> 前 3 项按 ADR §8.3 冻结表声明；后 3 项是本页真实使用的宿主服务，按门禁第 7 条
> （manifest-service-undeclared）必须显式声明，故一并列入。settings 键：`dirs.download`；
> 并发上限走 config 键 `downloads.maxConcurrent`（`config:set` 同源热更新队列）。

## 事件约定

- 日志 / 进度一律 `scope:"download"`（D11，不新增 merge/split scope）。
- 主进程队列给每个任务的日志与进度打 `[<jobId>] ` 前缀；本页按前缀归属任务行。
- merge / split 面板的日志也会进入本页日志桶（同一 scope）；面板另有各自视图。
- 日志单桶上限 1500 行。

## 契约裁剪记录（与 Qt `features/download/page.py` 的差异）

| 裁剪 | 原因 |
|---|---|
| 无「暂停 / 继续」按钮与「暂停中/已暂停」状态 | 冻结 op 集没有暂停 op；状态只有 排队中/下载中/取消中/已取消/完成/失败 |
| 「下载并发上限」可调（1–6），config 的 `downloads.maxConcurrent` 为真源 | 旧 D5 的「只读 2」实测无效：界面数字改了、队列仍按 2 跑；现由 `config:set` 热更新队列，下载页与设置页共用同一值 |
| 任务表「速度 / 剩余」两列恒显示「—」 | `ProgressPayload`（scope/label/pct）没有速度 / ETA 字段，DTO 冻结后无法还原 |
| 完成不自动打开文件夹；保存位置列提供「复制路径」 | R5 裁剪 6：navigator.clipboard.writeText，失败降级 toast |
| 无 NPE 第二引擎相关 UI | TS 只走冻结的 download 三通道 |
| 队列内查重提示沿用 Qt 文案「这个视频已在队列中，无需重复添加」，本地查重键 = url+formatId | 与服务侧 duplicate-queue 键一致（ADR §7.1） |

## 文件

- `api.ts`：唯一 IPC 出口（probe/start/cancel/settings/clipboard）。
- `hooks/useDownloadWorkspace.ts`：任务状态机 + 事件归属 + 校验链（照 Qt：http →
  已检测且 URL 一致 → 已选档 → 本地查重并自动选中已有行；服务侧 duplicate-queue 兜底移除新行）。
- `components/DownloadForm.tsx` / `components/QualityList.tsx` / `components/TaskTableCard.tsx`。
- `styles/download.css`：`dl-` 前缀局部样式。
