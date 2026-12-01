# Round10 隔离豁口复查：写通道取证 + tools 侧方案（产品 `src/**` 冻结，本轮不改）

> **⚠ 已被后续更正取代（2026-11-30 晚）**：本文 §1–§4 关于「harness 项在 runner 编排下仍写真库」的推断**作废**。反证：单跑 subtitle:python / media:python 与同 isoEnv shell 复跑 calib→subtitle 全程 KB 不变；红灯写入来自同一共享工作树的**外部并发 Brax 校准会话**。以 `kb-write-incident.md` §11 与 `kb-incident-repro.json` 的 `external_concurrent_writer_2026-11-30T1722` 为准。本文保留仅作为 W3/W4 两条写通道的代码级路径取证（§2.1/§2.2 的文件:行证据仍有效），其隔离不可行结论与 skip 清单不再成立。

> 口径：只做源码/日志静态取证与 tools 侧方案设计，不跑回归、不改 `src/**`、不碰真 KB 与 `.bak`。
> 权威基线：本轮 runner 全量 34 项 = **31 pass / 2 red / 1 skip**，`kbGuard.changed=true`。
> 指纹以 guard 记录为准：before `090459b0…4a354a3` / 2224536 B → after `fd2b57e1…3c215cf` / 2224530 B。

## 1. 本轮事实（来自 `logs/c-4-kb-guard.json` / `c-4-regression-summary.json` / `c-4-regression-media-python.log`）

| 项 | 结果 | 证据 |
|---|---|---|
| `test:media:python` | RED（24 子项 23 pass / 1 fail） | after-hook 断言真实库 SHA256 被改写 `090459B0… → FD2B57E1…`；栈 `tools/media/python.test.ts:73` |
| `test:live:python` | RED | `protectedGuard` 命中 `src/calib_core/data/endfield.py`（baseline `a4533ff5…/189057` → current `fba57fe3…/192709`）；属源码树基线漂移守卫正常工作，**不得放宽** |
| `test:ui` | SKIPPED（gap） | 上一轮已显式排除，理由见 §5.4 |
| KB 写窗口 | `test:subtitle:python`（17:17:19 `.bak`）；`test:media:python`（17:22:22 / 23 / 36 / 37 `.bak`）；`test:calib` 窗口内无 `.bak` | `.bak` 时间戳 + `data/calib_sync/calib_sync.log` 17:22:37 / 17:22:38 两条「学习库写入 67 条…备份…」 |

日志原文（W3 通道）：

```
[2026-11-30 17:22:37] 学习库写入 67 条（bi|Carta、bi|弗鲁里斯…）；备份 subtitle_learned_kb.json.bak_20261130_172236；跳过 1 条…
[2026-11-30 17:22:37] 应用 733 条（terms 0 / ctx 66 / 学习库 67）
[2026-11-30 17:22:37] kb-sync 完成：baseline seq=2 增量 447 条（17 文件），应用 733，冲突 0…
[2026-11-30 17:22:38] 学习库写入 67 条…备份 …172237…
```

注意日志里远端目录是**相对路径** `data\calib_sync_remote\inbox\…`，说明写库进程内 `VT_SYNC_ROOT` / `VT_SYNC_DIR` / `VT_SYNC_KB` 均未生效（见 §2 回退链）。

## 2. 代码级取证：两条写通道各自的可重定向性

### 2.1 通道 W3 —— 增量镜像（`src/calib_core/sync.py`，有 `.bak`）

**触发链（当前回退后产品代码）**

- `src/calib_core/cli.py:132` 校准入口 `_sync_maybe_auto()`；`:133` `_sync_inject_all()`。
- `sync.py:1012-1018` `_sync_maybe_auto()` → `_sync_enabled()` 成立即 `_cmd_kb_sync(quiet=True)`。
- `sync.py:1025-1038` `_sync_inject_all()` 读 `_sync_local_dir()/applied.json` 后 `_sync_apply()`，**无任何门禁**。

**门禁现状（缺陷 1：不认 `VT_NO_CALIB_SYNC`）**

```python
# src/calib_core/sync.py:137-140
def _sync_enabled():
    if os.environ.get("VT_NO_SYNC"):
        return False
    return _sync_env_mode() != "legacy"
```

全文件 grep 无 `VT_NO_CALIB_SYNC` 引用。即 harness 注入的 `VT_NO_CALIB_SYNC=1` 对 W3 **完全无效**；只有 `VT_NO_SYNC` 能关。

**KB 目标路径（缺陷 2：env 缺失时回退 cwd 相对裸文件名）**

```python
# src/calib_core/sync.py:747
kb_path = (os.environ.get("VT_SYNC_KB") or "").strip() or LEARNED_KB_DEFAULT
# src/calib_core/learn.py:53
LEARNED_KB_DEFAULT = "subtitle_learned_kb.json"   # 裸文件名，按进程 cwd 解析
```

- 进程 cwd = `PYTHON_ROOT`（harness `cwd: PYTHON_ROOT`），裸文件名即落到真工程根 `视频工具箱/subtitle_learned_kb.json`。
- 状态/远端目录回退链：
  - `sync.py:145` `_sync_local_dir()` = `VT_SYNC_DIR` 或相对 `data/calib_sync`；
  - `sync.py:150` `_sync_remote_dir()` = `VT_SYNC_ROOT` 或 `""`；
  - `sync.py:210-215` `_sync_root(cfg)` = env 或 `cfg.sync_root` 或相对 `data/calib_sync_remote`。
  - env 缺失时全部按 cwd 相对解析 → 真工程 `data/calib_sync*`（与日志相对路径一致）。

**落盘点**：`sync.py:805-806` 先 `_learned_kb_backup(kb_path)`（keep=5 轮换）再 `_save_learned_kb(kb, kb_path)`。

**shim 覆盖与绑定漏洞（缺陷 3：模块名已绑定，shim 改不到 `sync` 命名空间）**

`tools/subtitle/lib/harness.mjs:50-91` 的 `sitecustomize.py` 只 patch `calib_core.learn` / `calib_core.sync`：

```python
import calib_core.learn as _l
import calib_core.sync as _s
_l.LEARNED_KB_DEFAULT = _kb
_s.CALIB_KB_PATH = _kb
# 包裹 _l/_s._save_learned_kb、_s._learned_kb_backup 做路径映射
```

但 `sync.py:17` 是 `from .learn import LEARNED_KB_DEFAULT`——导入时已把值**绑定到 `sync` 模块自己的全局名**。shim 事后改 `_l.LEARNED_KB_DEFAULT` **不会**回写 `_s.LEARNED_KB_DEFAULT`。一旦 `VT_SYNC_KB` 在某条子进程链路上缺失，batch 仍按 `sync` 命名空间里的裸文件名回写真库。

**可重定向性结论（W3）**：**原则上可被 env 重定向**（`VT_SYNC_KB` / `VT_SYNC_DIR` / `VT_SYNC_ROOT` 三个变量都被读取），但当前产品存在三个放行点：门禁不认 `VT_NO_CALIB_SYNC`；env 缺失回退 cwd 相对裸文件名；shim 存在跨模块绑定漏洞。只要某条子进程链路没有把 env 传进去，就回写真工程。

### 2.2 通道 W4 —— GitHub 整文件合并（`src/core/calibrate/sync.py`，无 `.bak`）

**路径钉死 `APP_DIR`，不吃任何 env**

```python
# src/core/shared/paths.py:29-30  源码态 APP_DIR = __file__ 上溯四级（程序根）
APP_DIR = os.path.dirname(os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

# src/core/calibrate/sync.py:54-55
CALIB_SCRIPT  = os.path.join(APP_DIR, "subtitle_calib_merged.py")
CALIB_KB_PATH = os.path.join(APP_DIR, "subtitle_learned_kb.json")

# sync.py:350
local_path = os.path.join(APP_DIR, rel_path)
# sync.py:365/366/373/387/388  _atomic_write(local_path, …)
```

- `VT_DATA_ROOT` 只影响 `DATA_ROOT`（`paths.py:110-129`），**不影响 `APP_DIR`**；`VT_SYNC_KB` 在 W4 链路里根本不被读取。
- shim 只 import `calib_core.*`，**从不 import / patch `core.calibrate.sync`**，其 `CALIB_KB_PATH`、`_atomic_write` 均未被接管。
- 入口门禁在 `sync.py:531 / 573 / 741 / 789`：`VT_NO_CALIB_SYNC` 或 `calib_sync_enabled()` 关则跳过启动/退出同步；但合并回写本身（`_pull_and_merge` 内 `_atomic_write`）**无独立门禁**。

**可重定向性结论（W4）**：**当前产品代码下 env 不可重定向**。写目标由 `__file__` 锚定源码树根；唯一能把写目标挪走的办法是让代码本身落在影子根（见 §3），或等待批补丁把路径改为随 `DATA_ROOT` 解析。

### 2.3 通道 C —— `src/calib_core/data/*.py` 静态数据表（本轮 endfield.py 漂移）

- 全 `src/` 写操作枚举：`open(...,'w')` / `write_text` / `_atomic_write` 目标只命中 KB json、同步 jsonl/conflict.json/config.json、输出 srt/tsv/evidence、校验脚本；**没有任何运行时代码写 `calib_core/data/*.py`**。
- `endfield.py` diff 为带日期注释的人工词条（`2026-11-26` / `2026-11-30 Brax片`…）；`ko.py` 同为 `2026-11-29` 人工复核词条。二者是**工作区既有的人工/离线策划改动**，protDelta 基线 `a4533ff5` 早于这些改动，守卫据此判红属正常工作。
- **结论**：`endfield.py` 漂移不是测试运行时写出来的；本轮不能用「隔离写库」口径去解释或消除它。它归源码树基线治理（要么把当前人工改动纳入基线，要么在工作区还原），不在 tools 隔离范围内。

## 3. tools 侧方案：影子 Python 根（不改 `src/**`）

### 3.1 思路

把一份**只读代码副本**放到 `%TEMP%`，让 Python 进程的 `__file__` / cwd 全部锚到影子根；真工程代码与数据不成为任何回写目标。

```
%TEMP%/vt-py-shadow-<rand>/
├── src/                       # 从真工程 src/ 递归复制（16.5 MB，剔除 __pycache__）
├── tools/  (junction → 真工程 tools/)   # 2.57 GB 解释器/ffmpeg 不复制， junction 只读挂接
└── data/                      # 空目录（不复制真 data/ 9.1 GB：tmp 6.6 GB + pipeline_work 2.3 GB）
```

注入 env（runner 或新 `tools/live/setup-shadow-python.mjs` 构建）：

- `VT_PYTHON_ROOT=<shadow>`（harness `tools/subtitle/lib/harness.mjs:16` 即按此解析 `PYTHON_ROOT`，其余 5 个 harness 都从 subtitle harness 取 `PYTHON_ROOT`，无需改）；
- `PYTHONPATH=<shadow>/src`；
- 保留 harness 既有的 `VT_DATA_ROOT` / `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB` 临时根覆盖（双保险）。

### 3.2 为什么影子根能同时兜住 W3 / W4

| 通道 | 真工程锚点 | 影子根下落点 |
|---|---|---|
| W4 `APP_DIR` | `paths.py:29-30` 由 `__file__` 四级上溯 | 副本在影子根 → `APP_DIR=<shadow>`，`_atomic_write` 写影子 KB / 影子合并脚本 |
| W3 裸文件名回退 | cwd 相对 `subtitle_learned_kb.json` | harness `cwd=PYTHON_ROOT=<shadow>` → 落影子根 |
| W3 状态/远端目录 | `data/calib_sync*` 相对 cwd | 落影子 `data/calib_sync*`；影子无历史 inbox，合成为空（安全方向：不重放旧增量） |
| 数据模块 | 无运行时写通道 | 不涉及 |

### 3.3 改动面（全部在 tools/ 与 runner，不动 src）

1. 新增影子根构建脚本：复制 `src/`、建 `tools` junction、建空 `data/`；runner 启动时建、结束后清理。
2. runner `isoEnv` 增加 `VT_PYTHON_ROOT=<shadow>`；`REAL_KB` 仍指真库供指纹守卫只读比对。
3. 各 harness 无需改（已认 `VT_PYTHON_ROOT`）；需复核的少量绝对路径夹具见 §3.4。

### 3.4 风险与待验证项（影子方案落地前必须逐条验）

- `editor` harness `REAL_STYLE = PYTHON_ROOT/data/subtitle_style.json`（`tools/editor/lib/harness.mjs:79`）：影子 `data/` 为空，需复制该小文件或 junction 个别数据文件。
- 内置 sidecar TSV 在 `modes.py` 里是绝对真实路径（只读输入），影子副本仍读真 data，不产生写；需确认无反向写。
- 内嵌解释器在影子 `src/` 写 `__pycache__`：可写，无妨；清理时整目录删除。
- Windows junction 创建权限与符号链接策略；`fs.symlinkSync(type:'junction')` 指向真 `tools/`。
- 必须验证：没有模块在读取 `VT_PYTHON_ROOT` 之前就把真 `APP_DIR` 解析进常量并缓存；没有 `data_dir.txt` 指针把数据根引回真工程（影子 `data/` 下不放指针）。
- 影子方案**不关闭产品侧门禁**：W3 仍会在影子根里跑同步/回写，只是写不到真工程；产品缺陷（门禁不认 `VT_NO_CALIB_SYNC`、W4 路径钉 `APP_DIR`、shim 绑定漏洞）仍待补丁。

### 3.5 若影子方案评估不通过：可辩护 skip 清单

在当前产品代码 + 仅 env 隔离下，以下入口无法证明 0 写真工程，应从可跑清单显式 skip（理由进 summary `skipped[]`，记录历史红绿）：

- **harness 真实 Python 校准/同步链**：`test:calib`、`test:subtitle:python`、`test:media:python`、`test:library:python`、`test:editor:python`、`test:pipeline:python`、`test:pipeline:e2e`、`test:live:python`。
- **boot 真实主进程的 Electron 冒烟**（W4 启动/退出通道）：`test:smoke`、`test:transparent`、`test:library:smoke`、`test:editor:electron`、`test:live:shots`。
- **已 skip**：`test:ui`（gap）。

## 4. 三分类结论（可直接写进报告）

### 4.1 可隔离、本轮未见写通道证据（static / 纯单测 / 契约 / daemon / fake-cli）

`syntax`、`typecheck`、`build`、`home`、`blocks:self`、`blocks:scan`、`ipc`、`subtitle:contract`、`settings`、`media:unit`、`library:contract`、`editor:unit`、`pipeline:daemon`、`live:contract`、`live:daemon`、`live:overlay-store`、`library:plug`、`live:electron`、`live:plug`。
- 依据：不 spawn 真实校准/同步链，不 boot 真实主进程；`electron-fake` 用 FAKE_CLI / 假 Python 根。
- 保留意见：`test:status-info`（readonly-cli）只走 status/info 只读命令，需一次只读探针跑通后再归入此类。

### 4.2 隔离不可行，当前产品代码下必须 skip

- §3.5 全部 harness Python 项与真实主进程 Electron 冒烟项。
- 根因：W3 env 缺失即回退 cwd 相对裸文件名 + 门禁不认 `VT_NO_CALIB_SYNC` + shim 跨模块绑定漏洞；W4 路径钉 `APP_DIR`、shim 不覆盖。env 隔离在这两类通道上都不能保证 0 写真工程。

### 4.3 需待批补丁落地后才能放开

- W3：`_sync_enabled()` 认 `VT_NO_CALIB_SYNC`；batch/inject/apply 在只读/禁用门禁下跳过回写；KB 路径随数据根解析（对应补丁 `docs/round9/patches/kb-sync-isolation.patch`）。
- W4：`CALIB_KB_PATH` / `local_path` 随 `DATA_ROOT` 解析，而不是钉 `APP_DIR`；合并回写纳入同一门禁。
- shim 绑定漏洞的彻底修法在产品侧：`sync` 命名空间的 `LEARNED_KB_DEFAULT` 也应被只读开关/路径常量接管（或直接在 batch 内统一走路径解析函数）。

## 5. 未解 / 待二分确认

1. **env 剥离点尚未静态定位**：已核对 `runSubtitleService`、`runDirectCalibrate`、`runMediaService` 的 `childEnv` 均 `...process.env` 后钉全量 `VT_SYNC_*`；但写库进程日志显示这些变量缺失。写方子进程究竟是哪条 spawn/worker 链路重建了精简 env（或在导入阶段被改写），需按用户二分（先 `subtitle:python` 后 `media:python`，各记前后指纹）结果对齐。
2. `media:python` 自身不 import 校准链，其窗口内 W3 写入疑似上一子进程树残留的异步同步回写；需进程树/时间线证据确认。
3. 影子根方案的 §3.4 待验证项未实测；本文件只给设计与改动面，未在本轮搭建影子工程。
4. `endfield.py` / `ko.py` / `_doc.py` 属工作区人工改动，protDelta 基线需另行治理，与 KB 写通道无关。
