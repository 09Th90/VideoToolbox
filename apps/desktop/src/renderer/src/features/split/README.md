
# features/split — 视频切片（download 宿主页 panel 板块）

## 职责

- 按时间点（`HH:MM:SS` / `MM:SS`）或时长（`xHyMzS`，也接受 时/分/秒）把一条视频拆成多段；
- 输入方式三档：自动识别 / 时间点 / 时长；切分模式三档：无损快切 copy / 自动 auto（默认）/
  精确重编码 encode；可播校验两档：快速 quick（默认）/ 完整 full；
- 引擎 `split_video`（copy → MKV → H.264 三级回退，逐段校验可播）经 `split:run` 通道；
- 附带切分（默认开，可切「仅视频」）：同目录下与源视频同名的 `.srt` 字幕与弹幕 JSON（序号式
  `{序号: {start_time, end_time, …}}` 毫秒 / 标准化 JSONL）随每段视频一起切分——删去段外内容、
  时间轴整体前移到段首 00:00:00、序号从 1 重排，跨段条目贴边截断；编码 / 换行 / 缩进原样保留；
  产出与视频段同名（`<视频段名><原附带后缀>`）落在同一输出目录，结果卡列出每段附带数量与清单；
- 通过 `panel{host:"download",slot:"split",order:20}` 装配进视频处理页；`nav:{show:false}`。

## 依赖

| id | 通道 | 用途 |
|---|---|---|
| split.run | split:run | 切片（全失败 failed、部分成功 partial） |

源视频槽经共享组件 `ui/FileSlot`（dialog.pickMedia + 壳层拖放）、输出目录经
`ui/DirField`（settings.pickDirectory），均直接持有宿主 api，services 只声明 split.run
（ADR §8.3 冻结表口径）。

## 契约裁剪记录（与 Qt `features/split/page.py` 的差异）

| 裁剪 | 原因 |
|---|---|
| 无「解析预览」按钮 / 预览段表 | 冻结 op 集无解析预览 op；输入切点 / 时长 → 直接「开始切片」 |
| 解析错误由 split-run 信封原样回传 | 混用语法 / 越界等引擎中文文案原样展示；唯一例外：「自动识别」下混用两种语法时由前端按引擎 classify 规则给出同款文案（适配层 points/durations 恰好一个非空，混用文本无法下发） |
| 无中止 / 取消按钮 | R5 不支持外部取消 split（ADR §5.5 规则 7） |
| 无输出文件夹自动打开 | R5 裁剪 6：outDir 展示 + 复制路径按钮 |
| 输出留空默认目录 | 默认素材所在目录下自动创建的 `<stem>_split` 文件夹（`path.dirname(源视频)/<stem>_split`） |
| 输出文件夹固定（持久化） | 经 `lib/persisted-dir` 存 localStorage（键 `vt.dir.split.outDir`）；填写 / 选择即写入，清空即取消固定，重开应用或面板重新挂载后回填并沿用，不再回落默认目录 |
| verify 快速 / 完整两档显式暴露 | Qt 页面未暴露 verify（服务参数）；TS 按任务口径加 Combo（quick 默认） |

## 事件约定

- 日志 / 进度 scope 固定 `download`（D11）；进度 label 形如「切片 23%」。
- 面板运行期间收到的 scope=download 事件收进面板视图；空闲期同类事件只进宿主页日志桶。

## 文件

- `api.ts`：唯一 IPC 出口（splitRun 薄包装 + 输入语法归类 classifySpec）。
- `hooks/useSplitWorkspace.ts`：状态机 + 换源清空旧结果 + partial 语义。
- `components/SplitForm.tsx` / `components/SplitResultCard.tsx`。
- `styles/split.css`：`sp-` 前缀局部样式。
