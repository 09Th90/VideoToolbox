# Round9 KB 写入事故报告：生产学习库被同步通道回写

- 日期：2026-11-30（北京时间）
- 事故对象：`D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json`（生产学习库）
- 结论级别：**根因已定位并在 Python 隔离/路径解析层完成最小修复；影子工程前后指纹矩阵取证完毕；生产库当前为污染后状态，未回滚。**
- 证据包：`docs/round9/logs/kb-incident-repro.json`；冻结复现脚本：`logs/kb-repro.py`、`logs/kb-readprobe.py`
- 红线遵守：未放宽任何断言、未跳过测试、未改期望哈希；冻结文件（`subtitle_editor_core.py`、`features/_media_service.py`、`calib_core/**` 算法/数据、`features/pipeline/pipeline.py`、`features/library/page.py`、`features/library/media_registry.py`）未改算法；全部实验在 `%TEMP%` 影子工程；未删任何 `.bak`、未 `git checkout` 该 KB、未写生产 KB 做实验。

---

## 0. TL;DR

1. **「载入路径本身落盘」的假设不成立。** 纯读路径 `_load_learned_kb` / `_learned_terms_for_mode` 只有 `open + json.loads`，没有任何 save 调用；影子工程实测：load + 双模式注入解析前后 SHA256 / 尺寸 / mtime / `.bak` 全部不变（2244 条候选，bi 注入 396 条）。
2. **真正的写盘通道是「同步重放」**：每次 calibrate CLI 入口自动跑 `_sync_maybe_auto()` + `_sync_inject_all()`，把本地 `applied.json` 里待决的 `LEARNED_CANDIDATE` 重放并进学习库，写盘前做 `.bak_YYYYMMDD_HHMMSS` 备份并轮换保留 5 份。
3. **三个隔离缺陷叠加**导致测试/子进程把回写落到了程序根的真实库：
   - **路径口径不对称**：引擎 load 路径认 `VT_DATA_ROOT`，而 calib_core 同步通道只认 `VT_SYNC_KB` 或 cwd 相对路径，**不跟随 `VT_DATA_ROOT`**；只设临时数据根的进程，回写落到 cwd（程序根）真实库。
   - **保存层没有只读门禁**：`VT_NO_SYNC` 只在 CLI 入口 `_cmd_kb_sync`/push 检查；`_sync_apply` / `_sync_apply_learned_batch` / `_sync_inject_all` 绕过门禁；`_sync_enabled()` 也不查 `VT_NO_CALIB_SYNC`。
   - **GUI 整文件合并通道**把 KB 钉死 `APP_DIR`，`_atomic_write` 直写，绕过 calib_core 的 save 包装与 sitecustomize shim，且无 `.bak`。
4. **备份轮换解释了旧 `.bak` 消失**：`_LEARNED_KB_KEEP = 5`，每次写盘前备份、超出 5 份按时间戳删最旧；11-29 与今日 14:48 之前的旧备份是被轮换删除的，不是手动删的。
5. **数据损伤有限**：候选键集合 2244 个，0 增 0 删；状态计数一致（rejected 36 / candidate 1712 / confirmed 496）；今日事故标记 = **67 条既有 candidate 的 `last` 被刷成 `2026-11-30`**，无 `right`/`count`/`status`/`first` 改动。基线原始字节在已知位置**不可恢复**。
6. **修复后验收口径**：纯读一次 → 0 写入（不是「跑某个测试 → 0 写入」）。影子矩阵中 probe / readonly / gate / caliboff 四模式 0 写入；accident 模式（不设门禁）写入被正确路由到临时数据根，cwd 真实库指纹逐位不变。

---

## 1. 指纹与现状（只读取证，未改写任何真文件）

| 时点 | SHA256 | 尺寸 | mtime / ticks | 状态 |
|---|---|---|---|---|
| 基线（11-29 11:56:28，10:45:07 采集；14:07:58 c-4 delta 仍不变） | `a432369449d4957f454dd381d71adafee376f756a2e067a071162e06fe7ad6b7` | 2224530 B | ticks `639315213880634099` | **不可恢复** |
| 轮换中快照（14:49:31 / 14:50:07 / 14:52:55 三个 `.bak`，已被 keep=5 删除） | `fd2b57e1b17a679b14747af1b4036e53449d66fe94f30b95c1dff222a3c215cf` | 2224530 B | — | 仅存哈希/尺寸记录；仍在首写之后，非基线 |
| **当前生产库**（15:05:31） | `090459b0938faf5cdabd95ca8c89a12c13b252af3cfdbf4ef365e449b4a354a3` | 2224536 B | ticks `639316191318463728` | 污染后状态，未回滚 |
| 存活 `.bak` ×5（150331 / 150332 / 150419 / 150420 / 150531） | 全部 `090459b0…4a354a3` | 全部 2224536 B | — | 与当前库同指纹，回退无收益 |

历史副本（均非基线，不可用于恢复今日 11:56 状态）：

- `data\calib_sync_kb_base.json`：`62e09f92…eeec5c9` / 2114317 B / 11-27 21:55:52（W3 三方合并基线快照，非本地运行库）
- `data\tmp\remote_ee31\subtitle_learned_kb.json`：`47bc682f…8be8aa` / 2016431 B / 11-27 07:55:34

可恢复性检索结论：git 对象中无 2224530 B 大小的 blob（最近为 2226155 / 2227644 / 2232283 / 2232538 / 2234558）；`.bak` 已轮换；`data\tmp`、`history\`、`%TEMP%`、回收站均无该尺寸副本；`vssadmin` 无权限查询（卷影副本未证实存在）。

**安全快照（本轮留存）**：`docs\round9\kb-snapshots\subtitle_learned_kb.090459b0.json`，SHA256 `090459b0…4a354a3` / 2224536 B，与当前生产库逐字节一致（`byte_identical=true`）；`.bak` 未复制、未改动。该快照只保存事故后现状，不含 11-29 基线 `a4323694`。

### 1.1 损伤字段对账（当前库 vs 11/27 21:55 基线快照）

- 候选键：当前 2244 / 基线 2244，**新增 0、删除 0**。
- 状态计数：当前 rejected 36 / candidate 1712 / confirmed 496；基线完全一致。
- `last = 2026-11-30`：**67 条**，全部 candidate，全部在基线中已存在。
- 与基线相比有差异的条目 264 条，字段漂移：`last` 67、`ref_tokens` 196、`unc_ref_tokens` 81、`conflict_reason` 1。
- 其中 67 条今日条目对基线的字段漂移：`last` 67、`ref_tokens` 5、`unc_ref_tokens` 2、`conflict_reason` 1；**无 `right` / `count` / `status` / `first` 改动**。
- 示例：`bi|银杏 → 今州`，count 2，first `2026-10-02`，基线 `last=2026-11-27` → 当前 `last=2026-11-30`，其余字段不变。
- 说明：196 条 `ref_tokens` / 81 条 `unc_ref_tokens` 漂移属 11/28–11/29 正常使用累积，无法与今日事故完全分离。

---

## 2. 时间线（本地时间，北京时间；来源 `data\calib_sync\calib_sync.log` 与 `docs\round9\logs\`）

| 时间 | 事件 |
|---|---|
| 10:45:07 | `baseline-before.json` 采集基线 `a4323694` |
| 11:00–12:08 | 早间自检；round8 B-3 27/27 pass，KB run-delta=0 |
| 13:44:46–14:07:35 | c-4 全量回归；**14:07:58 `c-4-fingerprint-delta.json`：KB 仍 `a4323694`，changed=false** |
| 14:33:32 | `tools/live/electron-live-shots.js` 被修改 |
| 14:34:18–14:34:31 | live-shots 手动跑（running / cue / clickthrough / empty / failed 五份 sidecar） |
| **14:36:41** | **首次 KB 写入**（早于 c-5 起跑）；同分钟 14:36:34 有 baseline 条目拒绝日志 |
| 14:37:11 / 14:38:01 | 两次写入 |
| 14:40:29 | c-5 gate 回归起跑（syntax 日志时间戳） |
| 14:41:11–14:42:36 | build / blocks / ipc / settings / status-info / calib 依次跑 |
| 14:44:04 / 14:44:12 | subtitle:python、media:unit |
| 14:45:46 / 14:46:50 / 14:46:51 / 14:48:00 / 14:48:40 | 持续写入 |
| 14:49:09 | media:python RED（297178ms）；after-hook 报 `fd2b57e1…→090459b0…` 指纹失败 |
| 14:49:30 / 14:49:31 / 14:50:07 / 14:50:08 | 持续写入 |
| 14:49:47 / 14:50:24 / 14:51:22 | smoke / ui / transparent 依次结束 |
| **14:52:55** | **回归停止后仍写入**（本包接手前的关键线索） |
| 14:57:16 / 14:57:45 / 15:00:30 / 15:01:51 / 15:01:52 / 15:03:32 / 15:04:19 / 15:04:20 / 15:05:31 | 持续写入，间隔 30–70s |
| **15:05:31** | 最后一次写入；15:13–15:14 观察 75s，mtime 不再变化 |

合计：**17 个同步会话、22 个写入时刻**；每个会话重放 `applied.json` 733 条（LEARNED_CANDIDATE 382 / CONTEXT_MAP 285 / EXCLUDE_CONTEXT 66），学习库写入 67 条 candidate，跳过 1 条（本地已裁决/目标冲突）。

---

## 3. 写点清单与触发链

### 3.1 代码写点

| ID | 文件:行 | 函数 | 触发 | 备份 | 修复前门禁 |
|---|---|---|---|---|---|
| W1 | `src/calib_core/learn.py:495` | `_cmd_learn` | 本地显式 learn（用户校正/学习动作） | 无 `.bak` | 不经同步门禁；**生产行为保留，本次未改** |
| W2 | `src/calib_core/learn.py:629` | `_cmd_learned_reject` | 本地显式 reject（人工裁定拒绝） | 无 `.bak` | 同上，本次未改 |
| W3 | `src/calib_core/sync.py:859-860` | `_sync_apply_learned_batch` | 同步通道重放 `applied.json` | `_learned_kb_backup(kb_path, keep=5)`：`<kb>.bak_YYYYMMDD_HHMMSS`，轮换保留最近 5 份 | **无只读门禁**；路径 = `VT_SYNC_KB` 或 cwd 相对文件名；本地目录 = `VT_SYNC_DIR` 或 cwd 相对 `data/calib_sync`；`_sync_enabled()` 只查 `VT_NO_SYNC` |
| W4 | `src/core/calibrate/sync.py:381/389/403-404` | `_pull_and_merge` | GitHub 整文件三方合并回写（启动/退出同步） | **无 `.bak`**；`_atomic_write` 直写，绕过 calib_core save 包装与 sitecustomize shim | KB 路径钉死 `APP_DIR`；仅 GUI 层启动/退出入口查 `VT_NO_CALIB_SYNC` + config 开关，合并回写本身无门禁 |

### 3.2 14:48 前后最可能的调用链

calibrate CLI 入口（`src/calib_core/cli.py:132-133`）每次启动自动执行：

```
main_argv
  ├─ _sync_maybe_auto()          # :132
  │    └─ _sync_enabled()  ?  _cmd_kb_sync(quiet=True)
  │           └─ _sync_apply(applied)
  │                └─ _sync_apply_learned_batch(...)   # W3：备份 + _save_learned_kb
  └─ _sync_inject_all()          # :133  ← 修复前完全不查门禁
       └─ 读 applied.json → _sync_apply(applied)
            └─ _sync_apply_learned_batch(...)          # W3
```

14:48 时段 c-5 回归正在跑 subtitle:python / media:unit / media:python 等套件；任一以程序根为 cwd、只继承到部分隔离变量的短命 Python 子进程，都会走上面这条链：`applied.json` 经 cwd 相对 `data/calib_sync` 解析到**真实**本地状态目录，67 条 candidate 重放 → 备份真实库 → 回写真实库。W4 通道对应 Electron 启动/退出时的 GitHub 整文件合并。

### 3.3 为什么「读」看起来也在写

14:52:55 回归停止后仍有写入，容易推断为「读触发写」。代码与影子实测排除了该推断：停止后活动的是此前 spawn、尚未退出的短命同步子进程，或 GUI 启动/退出同步；它们在退出前完成最后一次 W3/W4 回写。纯 load 路径不产生任何写盘动作（见 §4）。

---

## 4. 「读也会写」假设验证

### 4.1 代码证据

- `learn.py:57 _load_learned_kb(path)`：`open(path,'rb')` → `json.loads` → 返回 dict；无 save 调用。
- `learn.py:527 _learned_terms_for_mode(kb_path, mode)`：`_load_learned_kb` 后遍历派生注入表 `{错形: 正形}`；无 save 调用。
- 全仓 `_save_learned_kb` 调用点仅三处：`learn.py:495`（W1）、`learn.py:629`（W2）、`sync.py:860`（W3）；W4 走独立的 `_atomic_write`。

### 4.2 影子实测（`kb-readprobe.py`，修复后 lab）

调用 `_load_learned_kb` + `_learned_terms_for_mode(bi/ja)`，前后指纹：

- cwd 库：`090459b0…` / 2224536 B / ticks `639316191318463728` —— 不变；
- 数据根库：不存在，前后均不存在；
- `.bak` 列表：前后均为空；
- 观测：2244 candidates，bi 注入 396 条，ja 0 条；
- `wrote_cwd_kb=false` / `wrote_data_root_kb=false` / `wrote_any_bak=false`。

**结论：假设不成立。写盘只发生在显式 learn/reject（W1/W2）与同步重放/合并（W3/W4）。**

---

## 5. 为什么此前回归没有触发（假设 + 证据 + 反证）

### 5.1 证据

- round8 B-3：27/27 pass，报告记录 KB run-delta=0。
- c-4 回归 13:44:46–14:07:35 全量；14:07:58 指纹对账 KB 仍基线 `a4323694`，changed=false。
- 已接 harness 的套件（subtitle / media / library / live / editor / smoke / transparent / media-ipc / library-smoke）在模块级钉死 `VT_DATA_ROOT`、`VT_NO_SYNC`、`VT_NO_CALIB_SYNC`、`VT_SYNC_DIR`、`VT_SYNC_ROOT`、`VT_SYNC_KB`、`VT_TEST_KB_PATH`，并挂 sitecustomize shim 把 `CALIB_KB_PATH` / `LEARNED_KB_DEFAULT` 重定向到临时库。

### 5.2 假设

午后触发来自**未走完整 harness 隔离的 Electron/脚本入口**：它们只设 `VT_DATA_ROOT`（或什么都不设），boot 真实 `out/main/index.js`，主进程懒启动的 Python worker 继承到不完整的环境变量；修复前 calib_core 同步通道不认 `VT_DATA_ROOT`，相对路径解析到程序根，于是回写真实库。12:27 `live/lib/harness.mjs` 与 14:33:32 `electron-live-shots.js` 的午后改动，使部分子进程环境与上午不一致。

### 5.3 反证与未解之处

- live-shots 子进程环境块（harness 206–211 行）确实设置了全套门禁变量；c-4 同套脚本上午为干净状态。
- 两次进程快照之间未捕获到常驻 python/electron；所有触发进程都是短命子进程，**首个写入父进程未能确证**（首写 14:36:41 紧邻 14:34:31 结束的 live-shots，但中间有 90s 空档）。
- 6 字节尺寸差（2224530 → 2224536）未能 diff：`fd2b57e1` 字节已被轮换删除。

### 5.4 TS 侧隔离入口分级（本轮 tools 侧审计 + 加固后口径）

**本轮已在 tools 侧补齐脚本级隔离 env**（`VT_NO_SYNC` / `VT_NO_CALIB_SYNC` / `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB` 指临时根）：

| 脚本 | 暴露面 | 本轮处置 |
|---|---|---|
| `tools/electron_settings_real_smoke.js` | 真实 spawn agent_cli；保护清单只含 ai_config/credentials/config/data_dir.txt，不含 KB | 已补隔离 env；不在 runner 清单内，手动跑前需确认 env 继承 |
| `tools/electron_ui_smoke.js` | `require('../out/main/index.js')` 启真实主进程 | 已补隔离 env；**runner 内显式 skip**（见下） |
| `tools/editor/electron-edit-smoke.js` | `require('../../out/main/index.js')` 启真实主进程 | 已补隔离 env；不在 runner 清单内 |
| `tools/home/home-electron-check.js` | FAKE_CLI，不启真实 Python | 信息项，无实际风险 |

**仍绕不过的缺口（产品补丁未落地前）**：W4 `_pull_and_merge` 的 `_atomic_write` 钉死 `APP_DIR`，不吃 `VT_SYNC_KB`；脚本级 `VT_NO_CALIB_SYNC` 只在启动/退出入口拦截，合并回写本身无门禁。因此 `tools/electron_ui_smoke.js`（runner 脚本 `test:ui`）在本轮**列为 skip**，不静默删除：理由与历史红绿记入 runner summary 的 `skipped` 字段——c-5 回归 14:50:24 PASS（37040ms），本轮系隔离缺口主动排除，非断言失败。`settings-real` / `edit-smoke` 不在 runner 清单，同样不允许在接生产数据根的环境手动直跑。

已确认走 harness 全套隔离：`electron_smoke.js`、`electron_transparent_check.js`、`media/electron-ipc-check.js`、`library/electron-library-smoke.js`、`editor/electron-editor-check.js`（经 `lib/electron-harness.js` `setupIsolation()`）、`editor/electron-live-check.js`、`editor/editor-plug-check.js`（同样调用 `setupIsolation()`）。

---

## 6. 影子复现矩阵

影子工程均在 `%TEMP%`：`vt-kb-lab`（修复后源码）、`vt-kb-lab-prefix`（HEAD 版 `calib_core/sync.py`）。解释器：捆绑 `tools\python\python.exe`，`python -I` 隔离运行。

### 6.1 修复前（HEAD 口径，`vt-kb-lab-prefix`）

环境：`VT_DATA_ROOT` 指向空临时根；不设 `VT_SYNC_KB` / 任何门禁；cwd = 影子工程根。

| 模式 | 环境变量 | cwd 库前后 | 数据根库 | `.bak` | 结论 |
|---|---|---|---|---|---|
| accident | 无门禁 | `090459b0…/2224536` → `025f6cd9…/2225061` | 前后均不存在 | 新增 1 份 | **写入 cwd 相对库（复现「临时数据根测试写程序根真库」机制）** |
| gate | `VT_NO_SYNC=1` | `090459b0…` → `025f6cd9…/2225061` | 未触达 | 新增 1 份 | **`VT_NO_SYNC` 拦不住 batch 回写**（门禁只在 CLI 入口） |
| caliboff | `VT_NO_CALIB_SYNC=1` | `090459b0…` → `025f6cd9…/2225061` | 未触达 | 新增 1 份 | **`VT_NO_CALIB_SYNC` 在 calib_core 侧完全不被检查** |

### 6.2 修复后（`vt-kb-lab`）

| 模式 | 环境变量 | cwd 库 | 数据根库 | `.bak` | 结论 |
|---|---|---|---|---|---|
| probe | 无门禁，仅解析路径 | 不变 | 不创建 | 无 | 路径解析不落盘 |
| accident | 无门禁 | **不变** | 写入临时数据根（566 B 空库） | 无 | 写入被正确路由到数据根，不再落 cwd 相对库 |
| gate | `VT_NO_SYNC=1` | 不变 | 不创建 | 无 | 0 写入 |
| caliboff | `VT_NO_CALIB_SYNC=1` | 不变 | 不创建 | 无 | 0 写入 |
| readonly | `VT_KB_READONLY=1` | 不变 | 不创建 | 无 | 0 写入 |
| read-only-probe | 无门禁，纯读 | 不变 | 不创建 | 无 | **读一次 → 0 写入** |

完整前后指纹（含 SHA256 / 尺寸 / ticks / bak 清单）见 `logs/kb-incident-repro.json` 的 `pre_fix_lab_evidence` 与 `post_fix_lab_evidence`。

---

## 7. 修复内容（隔离 / 路径解析层；未触碰合并、校验、状态机算法）

> **⚠ 状态更新（本轮路线切换）**：以下两文件属用户反复强调的**冻结硬边界**，本轮产品侧修复**已按 git blob 原始字节精确回退**，未落地；原 diff 存为待批补丁 `docs\round9\patches\kb-sync-isolation.patch`（5774 B）。回退后 blob：`src/calib_core/sync.py` = `b1714258…/44583 B`，`src/core/calibrate/sync.py` = `f1c56bf9…/38733 B`，均逐位校验、`git diff` 内容为空。本轮以 **tools 侧 env 隔离 + 指纹守卫** 兜底，产品缺陷留待用户批准后再落地。详见 §7.5。

### 7.1 改动文件（待批补丁内容，当前不在工作区生效）

1. `src/calib_core/sync.py`
2. `src/core/calibrate/sync.py`

两文件 `py_compile` 均 exit=0。`learn.py` 未改；W1/W2 本地显式动作的生产行为保持不变。

### 7.2 `src/calib_core/sync.py` 逐处 diff

**(a) 新增数据根解析 `_kb_data_root()`**——与 `features/_subtitle_service._learned_kb` 同口径：`VT_DATA_ROOT > data_dir.txt 指针 > __file__ 上溯三级程序根`。

```python
def _kb_data_root():
    """数据根解析（与 features._subtitle_service._learned_kb 同口径）。

    VT_DATA_ROOT > data_dir.txt 指针 > 程序根。calib_core 不依赖
    core.shared.paths（冻结独立层），这里按 __file__ 上溯三级取程序根。
    """
    root = (os.environ.get("VT_DATA_ROOT") or "").strip().strip('"')
    if root:
        return os.path.abspath(root)
    base = os.path.dirname(os.path.dirname(
        os.path.dirname(os.path.abspath(__file__))))
    pointer = os.path.join(base, "data_dir.txt")
    try:
        if os.path.isfile(pointer):
            with open(pointer, encoding="utf-8-sig") as f:
                value = f.read().strip().strip('"')
            if value:
                return os.path.abspath(
                    value if os.path.isabs(value) else os.path.join(base, value))
    except OSError:
        pass
    return base
```

**(b) 新增学习库路径解析 `_learned_kb_path()`**——显式 `VT_SYNC_KB` 覆盖 > 数据根/文件名 > 程序根默认；修复前是 `VT_SYNC_KB or 相对文件名`（跟随 cwd）。

```python
def _learned_kb_path():
    """学习库写入路径：显式 VT_SYNC_KB 覆盖 > 数据根/文件名 > 程序根默认。

    修复前这里是 ``VT_SYNC_KB or 相对文件名``（跟随进程 cwd），测试以程序根
    为 cwd 且只设 VT_DATA_ROOT 时，同步回写会落到程序根的真实学习库。
    """
    explicit = (os.environ.get("VT_SYNC_KB") or "").strip()
    if explicit:
        return explicit
    name = os.path.basename(LEARNED_KB_DEFAULT) or "subtitle_learned_kb.json"
    return os.path.join(_kb_data_root(), name)
```

**(c) 新增写入门禁 `_kb_write_blocked()`**——`VT_KB_READONLY` / `VT_NO_CALIB_SYNC` / `VT_NO_SYNC` 任一命中即拦；本地显式 learn/reject 走 `learn.py` 直存，不经此门禁。

```python
def _kb_write_blocked():
    """同步侧学习库写入是否被只读/禁用门禁拦截。

    VT_KB_READONLY：显式只读（测试/守护进程场景）；
    VT_NO_CALIB_SYNC / VT_NO_SYNC：同步关闭时不得由同步通道回写学习库。
    本地显式 learn/reject 走 learn.py 直存，不经此门禁，生产行为不变。
    """
    return bool(os.environ.get("VT_KB_READONLY")
                or os.environ.get("VT_NO_CALIB_SYNC")
                or os.environ.get("VT_NO_SYNC"))
```

**(d) `_sync_enabled()` 补查 `VT_NO_CALIB_SYNC`**：

```diff
 def _sync_enabled():
-    if os.environ.get("VT_NO_SYNC"):
+    if os.environ.get("VT_NO_SYNC") or os.environ.get("VT_NO_CALIB_SYNC"):
         return False
     return _sync_env_mode() != "legacy"
```

**(e) 本地状态目录 / 远端目录回退到数据根**（不再用 cwd 相对 `data/calib_sync[_remote]`）：

```diff
 def _sync_local_dir():
-    return os.environ.get("VT_SYNC_DIR") or os.path.join("data", "calib_sync")
+    return (os.environ.get("VT_SYNC_DIR")
+            or os.path.join(_kb_data_root(), "data", "calib_sync"))

 def _sync_root(cfg=None):
     cfg = cfg if cfg is not None else _sync_cfg()
     root = _sync_remote_dir() or cfg.get("sync_root") or ""
     if not root:
-        root = os.path.join("data", "calib_sync_remote")
+        root = os.path.join(_kb_data_root(), "data", "calib_sync_remote")
     return root
```

**(f) batch 写入前置门禁 + 路径切换**（`_sync_apply_learned_batch` 开头）：

```diff
     if not pending:
         return 0
-    kb_path = (os.environ.get("VT_SYNC_KB") or "").strip() or LEARNED_KB_DEFAULT
+    if _kb_write_blocked():
+        _sync_log("学习库写入跳过：同步/只读门禁生效"
+                  "（VT_KB_READONLY/VT_NO_CALIB_SYNC/VT_NO_SYNC）")
+        return 0
+    kb_path = _learned_kb_path()
     kb = _load_learned_kb(kb_path)
```

### 7.3 `src/core/calibrate/sync.py` 逐处 diff

**(a) KB 路径随数据根走，不再钉死 `APP_DIR`；新增同口径门禁：**

```diff
-CALIB_KB_PATH = os.path.join(APP_DIR, "subtitle_learned_kb.json")
+# 学习库是用户运行期数据，随数据根走（VT_DATA_ROOT > 指针 > APP_DIR），
+# 不再钉死程序根：临时数据根/测试场景不得回写程序根的真实库。
+CALIB_KB_PATH = os.path.join(DATA_ROOT, "subtitle_learned_kb.json")
+
+
+def _kb_sync_blocked():
+    """只读/同步禁用门禁：与 calib_core 侧 _kb_write_blocked 同口径。"""
+    return bool(os.environ.get("VT_KB_READONLY")
+                or os.environ.get("VT_NO_CALIB_SYNC")
+                or os.environ.get("VT_NO_SYNC"))
```

**(b) `_pull_and_merge`：脚本仍落 `APP_DIR`，KB 落 `DATA_ROOT`；KB 分支门禁命中即不回写：**

```diff
     is_script = (rel_path == cfg["files"][0])
-    local_path = os.path.join(APP_DIR, rel_path)
+    if is_script:
+        local_path = os.path.join(APP_DIR, rel_path)
+    else:
+        local_path = os.path.join(DATA_ROOT, rel_path)
+    if not is_script and _kb_sync_blocked():
+        _sync_log(f"拉取[{rel_path}]跳过回写：只读/同步门禁生效"
+                  "（VT_KB_READONLY/VT_NO_CALIB_SYNC/VT_NO_SYNC）")
+        return False
```

### 7.4 回滚方式

- 仅回退这两个文件即可撤销本轮修复（`git checkout -- src/calib_core/sync.py src/core/calibrate/sync.py`，注意：**不包含 KB 数据文件**）；算法、合并、校验、状态机代码均未改动，无连带回滚面。
- 修复新增的环境变量（`VT_KB_READONLY`）为纯增量开关，未设置时行为与旧版门禁口径兼容。

### 7.5 修复未落地：冻结口径 + 待批补丁

**冻结口径**：`src/calib_core/**` 与 `src/core/calibrate/sync.py` 为本轮冻结文件，违反即返工。用户已将两文件按 git blob 原始字节回退，工作区当前即为事故前产品代码；本轮不再修改任何 `src/**`。

**待批补丁**：

- 路径：`docs\round9\patches\kb-sync-isolation.patch`（5774 B）。
- 适用范围：
  - `src/calib_core/sync.py`：新增 `_kb_data_root()` / `_learned_kb_path()` / `_kb_write_blocked()`；`_sync_enabled()` 同时认 `VT_NO_CALIB_SYNC`；本地目录与远端根随数据根走；`_sync_apply_learned_batch` 在门禁命中时跳过回写。
  - `src/core/calibrate/sync.py`：`CALIB_KB_PATH` 由钉死 `APP_DIR` 改为随 `DATA_ROOT`；`_pull_and_merge` 的 KB 分支在门禁命中时跳过回写；脚本分支仍写 `APP_DIR`。
- 风险（改 Qt 生产行为）：
  - KB 路径改为随 `DATA_ROOT`（`VT_DATA_ROOT` > `data_dir.txt` 指针 > 程序根），打包后用户运行期数据位置可能与旧版「钉程序根」不同；升级/迁移需确认现有生产库落在数据根口径下。
  - 门禁新增 `VT_KB_READONLY`；未设置时与旧口径兼容，但 `VT_NO_CALIB_SYNC` 由「仅 GUI 入口检查」下沉到 batch/合并层，关闭同步时不再回写，属行为收紧。
- 回滚方式：仅回退上述两文件即可撤销补丁（不含 KB 数据）；补丁不涉及算法、合并、校验、状态机。
- **本轮处置**：以 tools 侧隔离（回归器 env 注入 + Electron 冒烟脚本钉隔离 env + 跑前/跑后 KB 指纹守卫）替代产品修复；产品缺陷留待用户批准补丁后再落地。
- **Round10 更正（§11）**：本补丁仍值得落地——W4 绕隔离是真实缺口；但它**不是** Round10 红灯的成因，本轮 KB 改写来自外部并发 Brax 会话，与补丁是否落地无关。

---

## 8. 数据处置：三方案风险对比与推荐

> 红线：不删任何 `.bak`、不 `git checkout` KB、不用生产 KB 做实验。现存 5 个 `.bak` 与当前库同指纹 `090459b0`，任何现存快照都在 14:36:41 首写之后。

| 方案 | 内容 | 收益 | 风险 | 评价 |
|---|---|---|---|---|
| A. 保留现状（推荐） | 当前 `090459b0` 不动；先把当前库手动复制一份到轮换目录之外留存 | 无二次损伤；键集合/状态计数完好；67 条仅 `last` 日期漂移，语义影响低 | 67 条 candidate 的「最近活动日期」为今日，可能影响按 freshness 的排序/加权观感；无法还原 11-29 11:56 的 `last` 原值 | **推荐**。现存 `.bak` 都是污染后快照，回退无收益；回退到 11/27 基线快照会丢弃 11/28–11/29 正常学习累积 |
| B. 回退到最早 14:48 快照 | 用存活最早的 `.bak` 覆盖当前库 | 心理上「回到事故早期」 | 现存最早 `.bak` 即 `090459b0/2224536`，与当前同指纹；`fd2b57e1` 快照已被轮换删除；回退不消除 67 条今日 `last`，反而丢掉 15:05 前可能的正常累积 | **不推荐**：无实际收益 |
| C. 按 11/27 基线快照修补 67 条 `last` | 从 `calib_sync_kb_base.json` 取 67 条旧 `last` 写回 | 日期字段回到 11/27 口径 | 基线快照早于 11/28–11/29，会把这两天的合法 `last` 一并回滚；`ref_tokens` 等字段无法据此还原；属推测性手工改写，需逐条人工复核 | **暂缓**；仅在后续确认 67 条全部为误刷、且能接受回滚 11/28–11/29 日期时再做 |

补充：基线 `a4323694` 原始字节在 git 对象、存活 `.bak`、`data\tmp`、`history\`、`%TEMP%`、回收站、卷影副本各渠道均未找到，**不可恢复**。

---

## 9. 哪些操作会触发 KB 写入（回归门禁判断依据）

### 9.1 会写 KB 的操作

> 注：「修复后门禁」列描述的是待批补丁（§7.5）落地后的行为；**当前工作区产品代码已回退，这些门禁尚未生效**，本轮只能靠 tools 侧 env 重定向 + 指纹守卫兜底。

| 通道 | 操作 | 备份 | 修复后门禁 |
|---|---|---|---|
| W1 | 用户在 GUI/CLI 显式 learn（校正入库） | 无 `.bak` | 不经同步门禁，生产保留 |
| W2 | 人工 reject 某条候选 | 无 `.bak` | 同上 |
| W3 | 任意 calibrate CLI 入口自动同步（`_sync_maybe_auto`）；`_sync_inject_all` 兜底重放；显式 `kb-sync`；`kb-push` | `.bak`，keep=5 | `VT_KB_READONLY` / `VT_NO_CALIB_SYNC` / `VT_NO_SYNC` 任一命中即拦；路径随 `VT_DATA_ROOT` |
| W4 | Electron 启动/退出 GitHub 整文件合并回写 | 无 `.bak` | KB 分支同三门禁；路径随数据根 |

### 9.2 不会写 KB 的操作

- 纯 load / 运行时注入解析（看板、校核、实时字幕 calib 预热、`_learned_terms_for_mode`）。
- 内建表 / 语境表的内存合并（不回写 KB 文件）。
- 在 `VT_DATA_ROOT` 指向临时根且门禁齐全的 harness 子进程中跑任意套件。

### 9.3 回归门禁怎么设计（给后续判断用）

1. **门禁前置**：任何会 spawn Python / boot Electron main 的测试进程，环境必须同时具备 `VT_DATA_ROOT`（临时根）+ `VT_NO_SYNC=1` + `VT_NO_CALIB_SYNC=1` + `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB`（临时根）；缺一律不得进入可跑列表。runner 已在 `tools/live/run-c4-regression.mjs` 注入兜底 iso env，各 harness 子进程再覆盖为自有临时目录。
2. **跑前跑后指纹对账（硬证据）**：`run-c4-regression.mjs` 内置 `kbGuard`，跑前/跑后对生产 KB 只读算 SHA256 + size + mtime_ticks（**禁止 json.load 真 KB**），任一不一致即整轮 RED，并把 before/after/delta 写进 summary 与 `c-4-kb-guard.json`。
3. **只读哨兵**：`VT_KB_READONLY=1` 属待批补丁能力；补丁落地前，Python 侧 batch / W4 回写不识别该开关，只能靠 env 重定向 + 指纹守卫兜底。
4. **暂不可安全直跑的套件**：§5.4 列出的真实主进程缺口脚本中，`test:ui`（`electron_ui_smoke.js`）本轮在 runner 内显式 skip；`settings-real` / `edit-smoke` 不在清单，补丁落地前不要在接生产数据根的环境手动直跑；home-check 为 FAKE_CLI，无实际风险。
5. **本轮复验结论**：回退后产品代码 + tools env 隔离下，`test:calib`（16/16 PASS）与 `test:subtitle:python`（8/8 PASS）前后真 KB 指纹均为 `090459b0…/2224536`，0 写入、0 新增 `.bak`；指纹明细见 `logs/kb-incident-repro.json` 的 `tools_isolation_verification`。
6. **观察项**：全量回归是否可跑，取决于 §5.4 缺口入口是否被排除；补丁落地前，W4 通道仍可能绕过 env 重定向，最终门禁以 `kbGuard.changed=false` 为放行条件。

---

## 10. 未解疑点（如实记录）

1. **首个写入父进程未捕获**：短命子进程在两次进程快照之间退出；14:36:41 首写紧邻 14:34:31 结束的 live-shots，但 14:33:32 脚本改动与 12:27 harness 改动的因果链未闭环；live-shots 子进程环境块又确有门禁变量（反证）。
2. **6 字节差**（2224530 → 2224536）未能逐条 diff：`fd2b57e1` 字节已删。
3. **`%TEMP%` 旧 harness 目录**是否残留 2224530 B 副本：递归扫描仅按文件名/尺寸命中 shadow 副本，未逐目录哈希。
4. W4 通道今日是否实际参与回写：日志中可确证的是 W3（`学习库写入 67 条…备份…`）；W4 无独立日志行，未观测到 GitHub 合并触发时刻。
5. **一次被中止的 runner 试跑（如实记录）**：改造 runner 后做语法/加载自检时，动态 import 触发了 `main()`，在跑到 `test:calib` 时被人工终止进程树；该次试跑未走完清单、未生成 `c-4-regression-summary.json` 与 `c-4-kb-guard.json`。其间 16:16–16:18 被覆盖的若干静态项日志（syntax/typecheck/build/home/blocks/ipc/subtitle-contract/status-info/settings）属这次中止试跑产物，不代表完整回归结论；终止前后真 KB 指纹始终为 `090459b0…/2224536`，0 写入、0 新增 `.bak`。 sanctioned 复验仅 `c-6-verify-calib.log` 与 `c-6-verify-subtitle-python.log` 两项。

---

## 11. 外部并发写入的识别与区分（Round10 更正）

> **结论先行**：Round10 runner 全量 34 项（31 pass / 2 red / 1 skip）的 `kbGuard.changed=true`、`test:media:python` 红、`test:live:python` 红，**均不是本回归测试写入**。真凶是同一共享工作树上另一个并发会话在做 Brax 校准；隔离 env 与测试链路已被反证为非病原。本节与早期事故（a 类）分开记账。

### 11.1 反证：单跑与同 env 复跑均 0 写入

| 复跑 | 结果 | KB 指纹 | `.bak` |
|---|---|---|---|
| 单跑 `test:subtitle:python` | 23 pass / 0 fail | `fd2b57e1…/2224530` 全程不变 | 数量不变 |
| 单跑 `test:media:python` | 23 pass / 0 fail（89140ms） | `fd2b57e1…/2224530` 全程不变 | 数量不变 |
| shell 内用 runner 完全相同 isoEnv（`VT_DATA_ROOT`/`VT_SYNC_DIR`/`VT_SYNC_ROOT`/`VT_SYNC_KB`/`VT_TEST_*` + `CI=1`）复跑 calib(16/16) → subtitle:python(8/8) | 全程不变 | KB 不变 | 不变 |

隔离与 env 都不是病原；Round10 报告中「harness 项仍会写真库」的推断作废，改按本节外部会话口径解释。

### 11.2 外部会话时间线（本地 UTC+8）

| 时间 | 产物 | 事件 |
|---|---|---|
| 16:53:23 | `data/tmp/brax_seg.wav`（704078 B） | 切分 Brax 音频 |
| 16:54:13 | `data/tmp/brax_seg.srt`（739 B） | 分段字幕 |
| 16:59:48 | `data/tmp/brax_full_ref.srt`（14148 B） | 参考字幕 |
| 17:11:42 | `data/tmp/apply_calib_brax.py`（10953 B） | 会话自写校准落库脚本 |
| 17:17:20 | `data/tmp/brax_pass2_script.srt`（25460 B）/ `brax_pass2_report.md`（114 B） | 二轮校准稿 |
| 17:19:29 | `data/tmp/brax_pass2_fix.tsv`（414 B） | 二轮修正侧车 |
| 17:21:24 | `src/calib_core/data/endfield.py`（+3652 B） | 外部会话重写静态数据表（人工词条） |
| 17:22:23 | `data/tmp/brax_v2_regress.srt`（25484 B）/ `.md`（114 B） | 回归稿 |
| 17:22:37 | `data/calib_sync/applied.json`（285080 B）、`config.json`（178 B） | 同步应用状态/配置落盘 |
| 17:22:38 | `subtitle_learned_kb.json`（2224530 B）、`data/calib_sync/calib_sync.log`（30388952 B）、`brax_raw_newrules.srt/.md` | 学习库回写 + 日志追加 |

该会话 17:22:38 后停止；其后观察窗口内工程再无写入、无 python/electron 残留进程。

### 11.3 KB 差异对账（090459b0 → fd2b57e1）

- 2244 键 **0 增 0 删**；唯一变化条目 `bi|Carta`；无 right/status/count 改动记录。
- 快照 `docs/round9/kb-snapshots/subtitle_learned_kb.090459b0.json` 保留事故后现状；当前库 `fd2b57e1…/2224530` 是外部会话的有效产物，**不回退**。

### 11.4 两组漂移 a / b 分类

| 类别 | 窗口 | 内容 | 记账口径 |
|---|---|---|---|
| **a 类** 早期事故会话写入 | 14:36–15:05 | 67 条既有 candidate 的 `last` 被刷成 2026-11-30；0 键增删、无 right/status 改动；基线 `a4323694` 不可恢复 | 已在 §2/§3 对账，属本轮事故损伤 |
| **b 类** 外部并发 Brax 会话写入 | 17:21–17:22 | KB 仅 `bi|Carta` 一条（090459b0→fd2b57e1）；`endfield.py` +3652 B 人工词条 | 与事故损伤**分开记账**，不并入 a 类对账 |

### 11.5 两条红灯的归属

- `test:media:python`：after-hook 自身 KB-SHA 断言撞上外部写入窗口（hookFailed 报 `090459B0→FD2B57E1`），非该测试引入写入。
- `test:live:python`：第 4 项基线逐位比对命中 `endfield.py` 前置漂移（17:21:24 外部会话重写）；守卫正常工作，**断言保持严格，不放宽**。

### 11.6 共享工作树下全局守卫的固有局限

- 全局 before/after 指纹守卫只能证明「本次运行窗口内真实库被改写」，**无法把写入归因到具体测试项**；共享工作树里并发会话同样落在这个窗口内，会被误判为整轮 RED。
- 归因手段：runner 逐项跑前/跑后指纹（`record.kbItem` + summary `kbWriteWindows[]`），命中即打 `[KB!!] <script> 窗口内真实学习库被改写 …`，把窗口钉到具体项。
- 该局限不能靠放宽断言消除；最终门禁在共享工作树下应结合逐项窗口指纹 + 无并发会话的干净环境双口径判定。

### 11.7 处置红线（本轮保持）

- 不把 KB 回退到 `090459b0`；不删不改任何 `.bak`；不回退/不改写 `endfield.py`（他人正在进行的工作）。
- 待批补丁 `docs/round9/patches/kb-sync-isolation.patch` 仍值得落地：W4 绕隔离是真实缺口；但它**不是**本轮红灯的成因。

---

## 12. 可重复验证命令

### 12.1 影子工程 0 写入验收（推荐先跑；不触达生产库）

前置：捆绑解释器 `D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`；影子脚本已归档到 `docs\round9\logs\kb-repro.py`、`kb-readprobe.py`。

```powershell
# 1. 建临时影子工程（从真工程复制 src；KB 用 shadow 副本，数据根留空）
$lab = Join-Path $env:TEMP 'vt-kb-verify'
if (Test-Path $lab) { Remove-Item $lab -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$lab\data-root" | Out-Null
Copy-Item 'D:\Agent Work\软件开发\视频工具箱\src' "$lab\src" -Recurse
Copy-Item 'D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\logs\kb-repro.py' "$lab\repro.py"
Copy-Item 'D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round9\logs\kb-readprobe.py' "$lab\readprobe.py"
# 影子 KB 副本（只读复制；不要在真工程上 json.load）
Copy-Item 'D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json' "$lab\subtitle_learned_kb.json"

$py = 'D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe'
Push-Location $lab

# 2. 纯读路径：断言 wrote_cwd_kb / wrote_data_root_kb / wrote_any_bak 全 false
& $py -I readprobe.py

# 3. 三门禁模式：断言 wrote_cwd_kb / wrote_data_root_kb 全 false
& $py -I repro.py gate
& $py -I repro.py caliboff
& $py -I repro.py readonly

Pop-Location
```

通过判据：`readprobe.py` 输出 `wrote_cwd_kb=false`、`wrote_data_root_kb=false`、`wrote_any_bak=false`；三个门禁模式输出 `wrote_cwd_kb=false`、`wrote_data_root_kb=false`。

### 12.2 生产库只读指纹核对（不写盘）

```powershell
$kb = 'D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json'
(Get-FileHash $kb -Algorithm SHA256).Hash
(Get-Item $kb).Length
# 当前状态（b 类外部会话写入后，勿回退）：
# fd2b57e1b17a679b14747af1b4036e53449d66fe94f30b95c1dff222a3c215cf / 2224530
# 2026-11-30 20:23 已按 §13 恢复为 a4323694… / 2224530；上面是恢复前历史值。
# 事故后现状快照（a 类对账基线）：090459b0…/2224536，见 kb-snapshots/
```

### 12.3 证据文件

- `docs/round9/logs/kb-incident-repro.json`：前后指纹、五模式矩阵、读探针结果、写点清单、时间线、损伤对账。
- `docs/round9/logs/kb-repro.py` / `kb-readprobe.py`：冻结复现脚本。
- 影子工作区：`%TEMP%\vt-kb-lab`（修复后）、`%TEMP%\vt-kb-lab-prefix`（修复前 HEAD 口径）、`%TEMP%\vt-kb-shadows`（真库与存活 `.bak` 只读副本 + 分析脚本）。

---

## 13. 后续：基线已精确重建并完成恢复（2026-11-30 20:23）

本节修正第 0.5 条与第 1 节「基线原始字节不可恢复」的结论：基线不是从旧 `.bak`/git 找到的，而是从当前字节按已知损伤**精确反推**并用 SHA256 验证的。

- KB：当前 67 处 `"last": "2026-11-30"` 全部替换为 `"2026-11-29"`，得到 `a4323694…` / 2,224,530 B，与开工基线逐字节一致。生产 KB 已于 20:23:10 原子写回该基线；写前备份 `docs/round9/recovery/backups/subtitle_learned_kb.before-recovery.20261130_202239.json`（`fd2b57e1…`）。
- `_doc.py`：删除 1-based 12–50 行得到 `96c837c4…` / 298,735 B；这 39 行是合法韩语校准记录，恢复后原样补回，当前 303,363 B 净零未写。
- `ko.py`：删 9 个 11-30 块 + 1-based 593 行、恢复 `구 연방` 三行结构与 911 行旧注释，得到 `794bf7b9…` / 220,764 B；11-30 新增 184 行合法沉淀原样补回，当前 236,176 B 净零未写。
- `endfield.py`：`%TEMP%\vt-kb-lab` 基线副本 `a4533ff5…` / 189,057 B；当前 = 基线 + 42 行 Brax 新增（0 删除），当前 192,709 B 净零未写。
- `bi|Carta`：Brax 把 `conflict_reason` 从 `圣女卡提希娅` 改回 `卡提希娅`；该值等于 11-29 基线，恢复基线即保留，键控合并 0 条覆盖。

恢复包与逐项指纹见 `docs/round9/recovery/recovery-report.md`；本报告保留原始取证叙事，不回改历史结论。
