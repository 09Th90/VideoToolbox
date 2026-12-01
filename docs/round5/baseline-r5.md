# Round 5 基线测量报告（baseline-r5）

- 测量时间：2026-11-28 11:33 - 11:45
- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（video-toolbox v1.15.4）
- 测量性质：改动前基线，只跑测试与读文件，未改动任何 `src/` 生产代码
- 完整日志：`docs/round5/logs/baseline-20261128-113317.log`（每项命令输出已 tee，含 EXIT_* 退出码行）
- 结论：**全绿，无红灯**。所有退出码均为 0，学习库内容指纹前后一致。

## 1. 逐项结果

| # | 项目 | 退出码 | 通过数 / 关键数值 | 耗时 |
| --- | --- | --- | --- | --- |
| 1 | `npm run typecheck` | 0 | typecheck:node + typecheck:web 均无错误 | ~5s |
| 2 | `npm run build` | 0 | out/main 128.14 kB、out/preload 5.16 kB、renderer index 750.44 kB | ~10s |
| 3a | `npm run test:blocks:self` | 0 | **16/16 夹具** PASS，`SELF-TEST PASSED` | <1s |
| 3b | `npm run test:blocks:scan` | 0 | **13 规则 / 0 违规**（totals.violations=0） | <1s |
| 3c | `npm run test:ipc` | 0 | **12/12**；断言 preload **20 个 invoke 通道**全部走白名单常量 | 1.4s |
| 3d | `npm run test:subtitle:contract` | 0 | **7/7**；schema **42 defs / 17 valid / 11 invalid**、IPC **20 业务通道**、设置基线 **4 组 / 21 字段 / 10 卡**、calib:modes 12 项 | 6.6s |
| 3e | `npm run test:home` | 0 | **4/4**；正常导航 **7 项**顺序固定；移出 home 后 6 项 | 1.0s |
| 3f | `npm run test:status-info` | 0 | **10/10**；`status --json` **19/19 模块**、fixture_bi.srt **142 cue**、真实 ffprobe 正常 | 12.1s |
| 3g | `npm run test:settings` | 0 | **46/46**；schema 真实分片 **3 组 / 15 字段**、密钥四通道不泄漏、calib 迁移幂等 | 3.0s |
| 4a | `npm run test:calib` | 0 | **16/16**（4 格式夹具 + 11 旧模式映射 + 2 静态断言），IPC 产物 == 直接 Python 引擎产物 | 69.2s |
| 4b | `npm run test:subtitle:python` | 0 | **8/8**；calibrate statsOnly **108 处改动**、DeepLx/DeepL mock、真实 ffmpeg compose、超时信封 | 96.6s |
| 4c | `npm run test:smoke` | 0 | `SMOKE PASS`：modeCount **12**、changes **108**、**byteEqual=true**、ffmpegOk=true、calibOk=true | ~30s |
| 4d | `npm run test:ui` | 0 | `UI SMOKE PASS`：aiNoteShown=true、modeText=明日方舟（--ak）、deeplShown/deeplHidden=true、theme=light | ~25s |

导航 7 项的数值由 `test:home` 断言（第三轮正常导航 = 7 项）；设置 10 卡由 `test:subtitle:contract` 的静态基线断言（4 组 / 21 字段 / 10 卡）；`test:ui` 冒烟 JSON 本身不输出这两项计数。

## 2. 学习库指纹（D:\Agent Work\软件开发\视频工具箱\subtitle_learned_kb.json）

| 时点 | SHA256 | size (bytes) | mtime |
| --- | --- | --- | --- |
| before（11:33） | `3b405c4ed7932e7f22cb1a079759b08bec132bf8b12adde8f8f81b6f54f4680c` | 2224530 | 2026-11-28 10:55:54 |
| after（11:44） | `3b405c4ed7932e7f22cb1a079759b08bec132bf8b12adde8f8f81b6f54f4680c` | 2224530 | 2026-11-28 11:40:31 |
| 复查（11:44，+3s） | 同上 | 2224530 | 2026-11-28 11:40:31（稳定） |

- **内容未变**：SHA256 与 size 前后完全一致。
- mtime 变化说明：测试链路（11:40 附近的长测试）重写过该文件，但写入内容与原内容逐字节相同；之后复查 mtime 不再变化，非持续写入。

## 3. 红灯清单

无。13 项检查（typecheck / build / 7 项快速测试 / 4 项长测试）退出码全部为 0。

## 4. 基线数字速查（供改动后对照）

```
typecheck        exit 0
build            exit 0 (main 128.14 kB / preload 5.16 kB)
blocks:self      16/16 夹具
blocks:scan      13 规则, violations 0
ipc              12/12 (preload 20 通道)
subtitle:contract 7/7 (schema 42 defs / 17 valid / 11 invalid; 设置 21 字段 / 10 卡; calib modes 12)
home             4/4 (导航 7 项)
status-info      10/10 (status 19/19 模块; fixture 142 cue)
settings         46/46
calib            16/16 (69.2s)
subtitle:python  8/8 (statsOnly 108 处改动; 96.6s)
smoke            SMOKE PASS (modeCount 12, changes 108, byteEqual true)
ui               UI SMOKE PASS (theme light, deepl 显隐正确)
KB sha256        3b405c4ed7932e7f22cb1a079759b08bec132bf8b12adde8f8f81b6f54f4680c
KB size          2224530
```
