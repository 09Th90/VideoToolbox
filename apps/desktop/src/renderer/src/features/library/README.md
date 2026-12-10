<!-- @version 4.22.5 -->

# 视频库积木（library）

`src/renderer/src/features/library/` 是按 **feature.json v1** 契约整目录拔插的功能页。
页面默认导出 `LibraryPage`，由 `app/feature-registry.ts` 自动发现并接管导航（id=`library`），**不需要修改 `App.tsx`**。

当前状态（Round8 A-2）：**已接真**。目录扫描与缩略图走无 Qt Python `library-service`（A-1 落地），
文件打开与目录定位走 `shell:open`；preview / mock / 能力占位标注已全部退役。

## 目录结构

```
features/library/
├── feature.json                  # 积木清单（v1，已通过 parseFeatureManifest 校验）
├── page.tsx                      # 页面入口，默认导出 LibraryPage
├── api.ts                        # 唯一 IPC / preload 边界（封装三通道 + pickDirectory）
├── config.ts                     # 由 FeatureConfigApi.values 派生页面配置
├── types.ts                      # 积木内部类型（状态机五态 + 条目形状）
├── format.ts                     # 大小 / 时长格式化（对齐 Qt format_size / fmt_hms）
├── index.ts                      # 公共出口（供测试复用）
├── components/
│   ├── ui.tsx                    # 私有 Card / Btn / Icon 原子
│   ├── LibraryToolbar.tsx        # 目录输入 + 浏览 / 同步下载目录 / 刷新 / 打开文件夹
│   ├── LibraryGrid.tsx           # 卡片网格
│   ├── LibraryCard.tsx           # 单张视频卡（缩略图 / 渐变占位 / 时长角标）
│   ├── LibraryEmpty.tsx          # 状态机空态 / 失败态（不造数据）
│   └── PageNotice.tsx            # 页内轻提示（壳层没有全局 toast 口子）
├── styles/
│   └── library.css               # 全部 lb- 前缀私有样式，随 page.tsx 导入
└── README.md
```

## feature.json

| 字段 | 值 | 说明 |
|---|---|---|
| `id` | `library` | 与目录名一致 |
| `title` | `视频库` | 页面标题 / 导航默认文字 |
| `nav` | `{ show: true, section: "top", label: "视频库" }` | 顶部主导航 |
| `order` | `20` | 位于“视频处理”(10) 与“字幕处理”(30) 之间 |
| `icon` | `media` | `ui/Icon.tsx` 已注册 |
| `services` | `library.scan` / `library.thumbs` / `shell.open` / `settings.pickDirectory` | 见下方 IPC 边界 |
| `settings` | `["dirs.download"]` | 只读全局下载目录作为初始目录，不写回 |
| `ui.entry` | `./page.tsx` | 默认导出，自动发现可加载 |
| `ui.minWidth` | `960` | 工具条按钮的舒适宽度 |

## 页面契约

页面签名就是 `app/feature-types.ts` 的 `FeaturePageProps`：

| 口子 | 类型 | 本页用法 |
|---|---|---|
| `active` | `boolean` | 仅控制 `.page.active`，非激活页保持挂载 |
| `api` | `SubtitleApi` | 原样交给 `createLibraryApi(api)`，页面不读 `window.api`、不出现通道名 |
| `config` | `FeatureConfigApi` | 只读 `values.dirs.download`（初始目录）；不调用 `save`，不改全局配置 |
| `events` | `FeatureEventsApi` | 每次提示 `emit('library:notice', notice)`；页内 `PageNotice` 负责可见反馈 |

页面自身只 import：`react`、`../../app/feature-types`（仅 type）、本目录 `./api` / `./config` / `./types` / `./format` / `./components/*` / `./styles/library.css`，以及共享 `lib/format`。
没有兄弟积木 import、没有 `pages/*` import、没有全局 store / `ui/primitives` / `ui/Icon` 依赖。

## IPC 边界（api.ts）

`api.ts` 是积木内唯一接触 preload 白名单的文件，页面内不出现任何通道名字符串。

| 页面动作 | 封装方法 | 真实通道 |
|---|---|---|
| 扫描目录 | `scan(folder)` | `library:scan` |
| 批量缩略图 | `thumbs(paths)` | `library:thumbs` |
| 单击卡片打开文件 | `openFile(path)` | `shell:open`（reveal=false） |
| 右键 / 打开文件夹 | `revealPath(path)` | `shell:open`（reveal=true） |
| 浏览…选择目录 | `browse(current)` | `settings:pickDirectory`（只回填输入框，不写配置） |

约束：

- 无 `electron` / `fs` / `child_process` import，无裸 `ipcRenderer`；
- 扫描 / 抽帧原语全部在 Python library-service，TS 不重实现；
- 错误码（`dir-not-found` / `tool-missing` / `scan-error` / `invalid-request` / `internal` 等）原样带到页面，不统一吞成“失败”。

## 交互对齐 Qt（`features/library/page.py`）

- **单击卡片**：系统默认播放器打开该文件（`shell:open`，reveal=false）；
- **右键卡片**：资源管理器打开所在目录并选中（`page.py:312-314`，`shell:open`，reveal=true）；
- **工具栏「打开文件夹」**：资源管理器定位当前目录（reveal=true）；
- **「浏览…」**：目录选择对话框，选中只回填输入框并触发刷新，不写回全局配置；
- **空目录**：文案「该文件夹下没有找到视频文件」；
- **大小 / 时长**：`formatSize` 对齐 Qt `format_size`（1024 进制、两位小数），`formatDuration` 对齐 `fmt_hms`（`m:ss` / `h:mm:ss`）。

## 状态机

| 状态 | 触发条件 |
|---|---|
| `idle` | 尚未触发扫描 |
| `scanning` | 扫描 / 缩略图请求进行中 |
| `invalid` | `dir-not-found`：目录不存在 |
| `empty` | 扫描成功但没有视频文件 |
| `failed` | `scan-error` / `tool-missing` / `invalid-request` / `internal` 等 |
| `success` | 扫描成功且有视频条目 |

缩略图分批懒加载（每批 10 条，进入视口附近再放开下一批）；失败项显示渐变占位，不整页白屏、不伪造条目。

## 拔插边界与删除影响

| 检查项 | 结果 |
|---|---|
| 目录外引用 | 0；`grep -r "features/library" src` 只命中文档与本目录 `index.ts` |
| 旧注册 | `app/legacy-pages.tsx` 已无 `library` 项 |
| 删除方式 | 直接删除 `features/library/` 即可，不需要改 `App.tsx` 或其他页面 |

## 已知遗留（本轮范围外）

- 细粒度学习库 A/B 对比留待 A-3；本包只记录学习库前后 sha。
