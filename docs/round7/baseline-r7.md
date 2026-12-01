# Round7 基线测量（I5 实现改动前）

- 测量时间：2026-11-28 16:39 - 16:53（UTC+8）
- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（video-toolbox@1.15.4）
- Python：`D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`
- 完整日志：`docs/round7/logs/baseline-20261128-163940.log`（每项 tee）
- 结论：**15/16 项绿，1 项红灯（test:media:python，确定性失败×2，非偶发）**；KB 指纹前后一致；未改动任何 src/ 生产代码。

## 1. 构建 / 类型

| 项 | 结果 | 关键数字 | Exit |
| --- | --- | --- | --- |
| `npm run typecheck` | PASS | node + web 双 tsconfig 无错误 | 0 |
| `npm run build` | PASS | main 171.69 kB / preload 5.93 kB / renderer index 741.37 kB js（138 modules） | 0 |

## 2. 快速组

| 项 | 结果 | 实测数字 | Exit |
| --- | --- | --- | --- |
| `test:blocks:self` | PASS | 17/17 fixture（SELF-TEST PASSED） | 0 |
| `test:blocks:scan` | PASS | 14 规则 / totals violations=0 | 0 |
| `test:ipc` | PASS | 12/12 | 0 |
| `test:subtitle:contract` | PASS | 7/7（含 "IPC 契约：25 个业务通道" 断言） | 0 |
| `test:home` | PASS | 4/4 | 0 |
| `test:status-info` | PASS | 10/10 | 0 |
| `test:settings` | PASS | 46/46 | 0 |

## 3. 长测试

| 项 | 结果 | 实测数字 | Exit |
| --- | --- | --- | --- |
| `test:calib` | PASS | 16/16（duration 31.5s） | 0 |
| `test:subtitle:python` | PASS | 8/8（duration 48.5s） | 0 |
| `test:media:unit` | PASS | 18/18 | 0 |
| `test:media:python` | **FAIL** | 23 tests：22 pass / 1 fail（跑两次均失败，非偶发） | 1 |
| `test:smoke` | PASS | SMOKE PASS，changes=108，byteEqual=true | 0 |
| `test:ui` | PASS | UI SMOKE PASS（mode=--ak、deepl 显隐、theme=light） | 0 |

### 3.1 红灯：test:media:python（完整失败输出）

失败用例：`download-cancel：waitMs 内任务落终态 → accepted=true state=cancelled（轮询收敛）`（tools/media/python.test.ts:666）

```
✖ download-cancel：waitMs 内任务落终态 → accepted=true state=cancelled（轮询收敛） (2027.8999ms)
✔ merge：auto 无字幕成功——copy 模式、产物与实测时长 (2819.644ms)
（…中间用例略，见日志…）
ℹ tests 23
ℹ suites 0
ℹ pass 22
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 193228.3759

✖ failing tests:

test at tools\media\python.test.ts:6:19206
✖ download-cancel：waitMs 内任务落终态 → accepted=true state=cancelled（轮询收敛） (2027.8999ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  false !== true

      at TestContext.<anonymous> (D:\Agent Work\软件开发\视频工具箱-TypeScript\tools\media\python.test.ts:680:12)
      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)
      at async Test.run (node:internal/test_runner/test:1404:7)
      at async Test.processPendingSubtests (node:internal/test_runner/test:969:7) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: false,
    expected: true,
    operator: 'strictEqual',
    diff: 'simple'
  }
```

**复跑记录**：立即整文件复跑一次，同一用例同位置再次失败（2683.2668ms，同样的 `false !== true`）。判定为当前环境下的确定性失败，不是偶发资源碰撞。

**机理分析（只读代码，未改任何代码）**：

- 该用例先 `writeJobJson(jobId,'running')`，800ms 后外部把 job.json 翻成 `cancelled`（python.test.ts:666-685）；
- harness `runMediaService`（tools/media/lib/harness.mjs:103-208）对每个请求**新起一个 Python 进程**（spawn → stdin 写入请求）；
- 服务须在 800ms 内完成 Python 冷启动并首次读取 job.json（看到 running → accepted=true → 轮询到 cancelled 收敛）；
- 两次失败用例耗时 2027ms / 2683ms，说明本轮 Python 冷启动明显超过 800ms 翻转窗口；服务首次读状态时 job.json 已是终态 `cancelled`，走"终态幂等"分支返回 `accepted=false`（对应 python.test.ts:652 那条同语义断言的 accepted=false 口径），与期望 `accepted=true` 相撞。
- 结论：这是**时序敏感用例在当前机器负载 / Python 启动时长下的失败**（本轮 Python 工程正在被另一子模型改动、机器有并行负载）。同文件其余 22 条（含全部 merge/split/probe/协议/schema）全绿；KB 隔离 after 钩子（SHA256/size 前后一致）也通过。未修代码，按指示照实记录。

### 3.2 数字口径差异说明

任务书预期 `test:media:python（50/50）`，实际该脚本（package.json → `node --import tsx --test tools/media/python.test.ts`）本轮共 **23 条用例**（18+23=41 也不是 50）。其余预期数字（17/17、14 规则、12/12、7/7+25 通道、4/4、10/10、46/46、16/16、8/8、18/18、108 byteEqual）均与实测一致。"50/50" 口径疑为过期数字，未按它判定。

## 4. KB 指纹（前后对照）

文件：`D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json`（python hashlib + os.stat，脚本 `docs/round7/scripts/kb_fingerprint.py`）

| 字段 | 前（16:39:40） | 后（16:53:02） | 变化 |
| --- | --- | --- | --- |
| sha256 | `3b405c4ed7932e7f22cb1a079759b08bec132bf8b12adde8f8f81b6f54f4680c` | 同左 | 无 |
| size_bytes | 2224530 | 2224530 | 无 |
| mtime_ns | 1795839878258491000 | 1795839878258491000 | 无 |
| mtime_local | 2026-11-28T12:24:38.258491 | 同左 | 无 |

整个基线测量期间 KB 文件未被触碰（media 测试自带的 KB 隔离断言同样通过）。

## 5. 基线判定（供 I5 实现参照）

- 唯一红灯集中在 `test:media:python` 的单条**轮询收敛时序用例**，与 I5（editor 服务）无代码路径交集；若 I5 实现后该条仍为唯一红灯且机理相同（冷启动 >800ms 翻转窗口），可与基线同口径对照，不算 I5 回归。
- 其余 15 项全部通过，可与 I5 改动后的同口径复测直接对比。
