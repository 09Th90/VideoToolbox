# Round13 变异验证记录

- 时间：2026-12-02 14:40–14:55（Asia/Shanghai）
- 原则：变异只在目标仓源码上临时进行；每个变异均记录「改前哈希 → 改后哈希 → 测试由绿变红的报错摘要 → 还原后哈希一致 → 复跑变绿」。源仓全程未触碰。
- 备份位置（目标仓 `.cache/round13/verify/`，非业务代码）：`backup-merge-native.ts`、`backup-voiceprint-filter.ts`。
- 哈希算法：SHA256。基线哈希取自变异前 `Get-FileHash`；还原后与基线逐字符比对。
- 本次执行变异 A、变异 C 共 2 个；变异 B（split-native 失败段 push 进 outputs）未执行。

## 0. 基线快照

- 基线 git 状态：`.cache/round13/verify/git-status-baseline.txt`（307 行 porcelain）。
- 变异目标文件基线哈希：

| 文件 | 基线 SHA256 |
|------|-------------|
| `apps/desktop/src/main/services/merge-native.ts` | `99D53446D1619CDDC2C2E1AE7F6199FD9AD90BE5517E356E33D31895336E7401` |
| `apps/desktop/src/main/services/split-native.ts` | `CED1AC31718DBDAF3E0D7713453CF888A6CB9BB009DD4BE452AB0080896A7B8E` |
| `apps/desktop/src/main/services/voiceprint-filter.ts` | `779E687C8810550DCBA5B51C6B137C0853BECA8EDB25B957F75F0D7EAABD8961` |

---

## 1. 变异 A：merge-native「retried 才算 reencode」判定改坏

### 1.1 变异点

- 文件：`apps/desktop/src/main/services/merge-native.ts`
- 位置：手动重试分支（原 `:346`）。
- 改动：`retried = true` → `retried = false // MUTATION-A: 恒置 false`。
- 意图：首次 copy 失败后即便走了 H.264 重编码重试，`retried` 仍恒为 false，`:368 else if (retried) modeUsed = 'reencode'` 不成立，产物模式被误判为 `copy`。

### 1.2 改前 / 改后哈希

| 状态 | SHA256 |
|------|--------|
| 改前（= 基线） | `99D53446D1619CDDC2C2E1AE7F6199FD9AD90BE5517E356E33D31895336E7401` |
| 改后 | `E187FF454D284BE90B9E4A300173B4E51895BC10F1804EB825BDCCBC1A20C11F` |

### 1.3 变红证据

命令：

```powershell
node --import tsx --test tools/merge/merge-core.test.ts tools/merge/merge-native.test.ts
```

- 退出码：**1**
- 统计：`tests 17 / pass 16 / fail 1`（日志 `mutation-A-red.log`）
- 失败用例：`✖ 真实 ffmpeg：vp8 copy 失败 → 手动重试 H.264，mode=reencode`
- 报错摘要：

```
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  false !== true
  actual: 'copy', expected: 'reencode', operator: 'strictEqual'
  at ipc-registry 无关；用例位于 tools/merge/merge-native.test.ts（重试模式断言）
```

即：重编码重试成功后，模式被变异成 `copy`，与期望 `reencode` 不符，测试如期变红。

### 1.4 还原与复跑

- 还原方式：从 `.cache/round13/verify/backup-merge-native.ts` 复制回原路径。
- 还原后哈希：`99D53446D1619CDDC2C2E1AE7F6199FD9AD90BE5517E356E33D31895336E7401`，**与基线逐字符一致（HASH MATCH BASELINE）**。
- 复跑命令同上；退出码 **0**，`tests 17 / pass 17 / fail 0`（日志 `mutation-A-green.log`）。

---

## 2. 变异 C：voiceprint-filter「空名单也 run:true」

### 2.1 变异点

- 文件：`apps/desktop/src/main/services/voiceprint-filter.ts`
- 位置：`resolveFilterDecision` 启用名单为空分支（原 `:184-191`）。
- 改动：该分支返回值 `run: false` → `run: true, // MUTATION-C: 空名单也放行`。
- 意图：启用模板名单为空时仍判定需要跑筛选，绕过「空名单不调用执行器」的保护。

### 2.2 改前 / 改后哈希

| 状态 | SHA256 |
|------|--------|
| 改前（= 基线） | `779E687C8810550DCBA5B51C6B137C0853BECA8EDB25B957F75F0D7EAABD8961` |
| 改后 | `C13BBF386D79BE116DF09F505BCFB9B6BC0F2B56FBE7321A9158F67DD33841D9` |

### 2.3 变红证据

命令：

```powershell
node --import tsx --test tools/voiceprint/filter-decide.test.ts tools/voiceprint/filter-run.test.ts tools/voiceprint/filter-real.test.ts tools/subtitle/voiceprint-chain.test.ts
```

- 退出码：**1**
- 统计：`tests 22 / pass 19 / fail 3`（日志 `mutation-C-red.log`）
- 失败用例：
  1. `✖ 名单为空：不调用筛选` —— 断言执行器调用次数 `actual: 1, expected: 0`（chain 接线层：空名单不应触发筛选）。
  2. `✖ 决策：auto_filter=true + 空名单 → run:false，reason 指向名单为空`（decide 层：决策被变异成 `run:true`）。
  3. `✖ run:false 分支零执行器调用：只有 decision.run 才允许调用 runner`（run 层：决策放行后执行器被误调用）。
- 报错摘要：

```
AssertionError [ERR_ASSERTION]: actual: 1, expected: 0, operator: 'strictEqual'
```

三层（决策 / 执行器调用约束 / 接线链）均捕获到该变异，如期变红。

### 2.4 还原与复跑

- 还原方式：从 `.cache/round13/verify/backup-voiceprint-filter.ts` 复制回原路径。
- 还原后哈希：`779E687C8810550DCBA5B51C6B137C0853BECA8EDB25B957F75F0D7EAABD8961`，**与基线逐字符一致（HASH MATCH BASELINE）**。
- 复跑命令同上；退出码 **0**，`tests 22 / pass 22 / fail 0`（日志 `mutation-C-green.log`）。

---

## 3. 还原后全局一致性核验

变异全部结束后执行：

```powershell
# 三个目标文件哈希 vs 基线
Get-FileHash -LiteralPath <file> -Algorithm SHA256
# 残留变异标记扫描
Select-String -Path merge-native.ts,voiceprint-filter.ts -Pattern 'MUTATION'
# git 状态对比基线
git status --porcelain > git-status-after.txt
Compare-Object (Get-Content git-status-baseline.txt) (Get-Content git-status-after.txt)
```

结果：

| 文件 | 还原后哈希前缀 | 与基线一致 |
|------|----------------|-----------|
| `merge-native.ts` | `99D53446D1619CDD` | ✅ match=True |
| `split-native.ts` | `CED1AC31718DBDAF` | ✅ match=True（未参与变异） |
| `voiceprint-filter.ts` | `779E687C8810550D` | ✅ match=True |

- 源码中 `MUTATION` 标记残留扫描：**0 条**。
- `git status --porcelain`：基线 307 行，还原后 307 行；`Compare-Object` **无差异**。
- 未对 `package.json`、`p0-gate.mjs`、测试文件、源仓做任何写入；新增内容仅为本报告、`verify-report.md` 与 `.cache/round13/verify/` 下的日志/备份。

## 4. 结论

- 变异 A：真实变红（17 中 1 失败，`copy` ≠ `reencode`）→ 还原哈希一致 → 复跑 17/17 绿。
- 变异 C：真实变红（22 中 3 失败，空名单被误放行）→ 还原哈希一致 → 复跑 22/22 绿。
- 两条被改坏的保护语义均有对应测试能捕获，变异杀死率符合预期；工作树已回到变异前状态。
