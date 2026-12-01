# 真实学习库同字节重写只读追踪（2026-11-28）

## 结论先行

**11:40:31 重写真实库的链路是 `test:smoke`（`tools/electron_smoke.js`）里的直接 Python 校准 spawnSync——基线四个长测试中唯一一条未隔离的校准链。** 写入点是 `calib_core/cli.py:132-133` 校准入口无条件调用的 `_sync_maybe_auto()` + `_sync_inject_all()`，经 `sync.py:_sync_apply_learned_batch`（L747）落到 `VT_SYNC_KB or LEARNED_KB_DEFAULT`；electron_smoke 的 env 两者皆缺，`LEARNED_KB_DEFAULT` 是 cwd 相对路径（`learn.py:53`），spawn 的 cwd 就是真实 Python 仓库根 → 真实库。每进程写两次（kb-sync 一次、inject 兜底一次），日志实证 11:40:30/11:40:31 两次「学习库写入 67 条」。

「同字节」成因：67 条 sync 候选早已在库中且值相同，但跳过分支（`sync.py:776-778`）要求 `status=="confirmed"`，sync 条目状态机始终停在 `candidate`，于是每轮 `old.update()` 确定性重建逐字节相同的 JSON → SHA/size 不变、mtime 跳变。**I3「全部测试零写入、mtime 前后一致」对 test:smoke 链不成立**（对 test:calib / test:subtitle:python 成立——harness 隔离完备）。

## 证据链

### 1. 缺口脚本
- `tools/electron_smoke.js` L27 只设 `VT_DATA_ROOT=TEMP_ROOT`；L95-105 `spawnSync(PYTHON_EXE, [AGENT_CLI,'calibrate',…], {cwd:PYTHON_ROOT, env:{...process.env,PYTHONUTF8,PYTHONIOENCODING}})` —— 无 --kb、无 VT_NO_SYNC/VT_NO_CALIB_SYNC/VT_SYNC_DIR/VT_SYNC_ROOT/VT_SYNC_KB、无 sitecustomize shim。
- `tools/subtitle/electron-ipc-check.js` L30 同样只设 VT_DATA_ROOT；L70-81 runDirectPython 同款 cwd+env；L112-114 calibrate 无 --kb —— **同款缺口（潜伏）**。
- 隔离覆盖面：TS tools 下设 VT_NO_SYNC/VT_SYNC_KB 的仅 tools/media/electron-ipc-check.js、tools/media/lib/harness.mjs、tools/subtitle/lib/harness.mjs。两个 electron 冒烟不在其列。
- electron_ui_smoke.js 不 spawn 校准（仅 DOM）；settings_smoke/real_smoke 不跑 calibrate。排除。

### 2. 对照组（harness 链隔离完备）
tools/subtitle/lib/harness.mjs L106-115 进程级钉死全套 env、L50-91 sitecustomize shim 覆盖 learn.LEARNED_KB_DEFAULT/sync.CALIB_KB_PATH/_save_learned_kb/_learned_kb_backup、L147-168 再钉一遍、L237-258 runDirectCalibrate 显式 --kb。test:calib/test:subtitle:python 走此路径全隔离。

### 3. Python 写入点
- calib_core/cli.py L124-125：learned_kb 为 None 且 cwd 相对 LEARNED_KB_DEFAULT 存在 → 自动加载真实库；L132-133 无条件 _sync_maybe_auto()+_sync_inject_all()。
- features/_api/commands/calibrate.py L46：agent_cli calibrate 直连 calib_core.cli.main_argv → 必经 132-133。
- sync.py L137-140 _sync_enabled() 只看 VT_NO_SYNC/VT_SYNC_MODE；L144-145 _sync_local_dir()=VT_SYNC_DIR or <cwd>/data/calib_sync；L747 kb_path=VT_SYNC_KB or LEARNED_KB_DEFAULT；L776-778 confirmed 才跳过；L804-806 changed→_learned_kb_backup+_save_learned_kb；L700-729 备份命名 .bak_YYYYmmdd_HHMMSS、copy2 保留 mtime、keep=5；L1025-1038 _sync_inject_all 读 applied.json 再应用（第二写）。
- learn.py L53 LEARNED_KB_DEFAULT="subtitle_learned_kb.json"（cwd 相对）。

### 4. 日志实证（data/calib_sync/calib_sync.log）
- L399593 [11:40:30] 学习库写入 67 条；备份 bak_20261128_114030；跳过 1 条
- L399595 [11:40:30] kb-sync 完成：baseline seq=2 增量 447 条（17 文件），应用 733
- L399596 [11:40:31] 学习库写入 67 条；备份 bak_20261128_114031（inject 第二写）
- 上一次爆发 10:47:10；10:47→11:40:25 零记录 → 爆发恰落基线窗口末端，四套件中仅 test:smoke 触发该路径。**11:40:31 与 mtime 跳变精确吻合。**
- 11:40 两个 .bak 后被 12:21–12:24 新 5 份按 keep=5 挤出。

### 5. IPC 链排除
_subtitle_service.py L649-653 _run_process 直调 calib_core.engine.process，不经 main_argv，天然绕过 cli.py:132-133；_learned_kb() 按数据根定位。IPC calibRun 不写真实库（11:40:31 后至 12:21:45 零记录佐证）。

## 现场指纹
- 真实库 2224530 bytes，mtime 12:24:38.258，SHA256 3b405c4e…f4680c
- 现存 5 份 .bak：bak_122146（**文件 mtime 11:40:31.555——copy2 保留源 mtime，实证 11:40:31→12:21:46 真实库零写入**）、bak_122310/122343/122437/122438
- applied.json 存在（285KB）；config.json last_baseline_seq:2；sync_root:""（本地通道）

## 12:21–12:24 窗口归因：并行校准活动
- 4 次爆发（12:21:46/12:23:10/12:23:43/12:24:37-38），每次双写 67 条。
- calib_core/data/ark.py mtime 12:24:18.398 插在第 3、4 次爆发之间；库 size 2224530→2224536（12:23）→2224530（12:24:38）真实内容往返 —— 「改 ark.py→跑校准看效果」的人工/agent 迭代节奏，与测试链节奏不符（测试链一次基线仅 direct 爆发，凑不出 90 秒 4 连发夹带源码编辑）。
- **机制同源、活动异源**：11:40 是 test:smoke 缺隔离；12:21–12:24 是并行校准会话产物。

## 修复建议（最小 env 补齐，不改引擎）
对 electron_smoke.js（L103）与 subtitle/electron-ipc-check.js（L76）的 Python spawn env 补齐：
```js
env: { ...process.env, PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8',
  VT_DATA_ROOT: TEMP_ROOT,
  VT_NO_SYNC: '1', VT_NO_CALIB_SYNC: '1',
  VT_SYNC_DIR: path.join(TEMP_ROOT,'data','calib_sync'),
  VT_SYNC_ROOT: path.join(TEMP_ROOT,'data','calib_sync_remote'),
  VT_SYNC_KB: path.join(TEMP_ROOT,'subtitle_learned_kb.json') }
```
防御纵深（叠加）：① calibrate argv 追加 --kb <TEMP_ROOT>/subtitle_learned_kb.json 挡 cwd 自动加载；② 复用 harness sitecustomize shim 钉死所有写入路径（覆盖未来新通道）。
根修（引擎改动，超出本轮）：sync 跳过分支对值相同条目不置 changed，或 KB 解析尊重 VT_DATA_ROOT。
流程修正：I3「全部测试零写入」结论限定为 harness 链；test:smoke/test:subtitle:electron 补齐 env 前不满足零写入声明。

## 主模型处置（2026-11-28）
- env 补齐 + --kb 防御并入 P5b 集成修复（F8），修复后 test:smoke 前后 KB mtime 必须不变。
- 12:21–12:24 并行活动归档澄清，非 R5 改动；提请用户知悉（若用户未开并行校准会话则需另查）。
- I3 报告口径在 R5 实现报告中修正限定。