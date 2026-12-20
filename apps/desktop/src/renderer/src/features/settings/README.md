
# 设置积木（settings）

由 settings schema 驱动的独立设置积木：聚合渲染、写回、订阅变化都在本目录内完成。页面不认识具体字段，也不直接接触任何 IPC 通道名。

- 积木 id：`settings`，由 `feature.json` + `page.tsx` 自动发现，接管原「设置」导航项
- 契约：`contracts/settings.schema.json`（分片声明） + `src/shared/contracts/settings.ts`（服务接口） + `src/shared/settings-schema.ts`（canonical 枚举）
- 存储接线：主进程原生 `settings-store` 持久化，渲染层通过 preload 的 `settings:get / settings:patch / settings:test` 调用；旧磁盘别名只在读取迁移层归一
- 声明式基线：**目录 / 全局 AI / ASR / AI 校准 / 字幕翻译 / 界面** 六组；前四组读写经设置服务，翻译与界面组走 `config.save`，`config:set` 仍拒绝 `ai / asr / dirs / calib` 四个分区
- 排版母版：分组可声明 `layout: "rows"`（目前 `translate` 使用），渲染成 refs 的「区块标题 + 每条字段一张行卡片（图标 + 名称 + 说明 + 右侧控件）」；`translate.threads` 声明 `widget: "slider"`，按 refs 显示为「数值 ▬▬」拉条，不是数字步进器
- 总卡片：6 张声明式 + 3 张 legacy = **9 张**
- 旧 `config.calib` 的六个键（`blockSize / blockChars / style / thinking / webEnabled / effort`）只作一次性迁移源与只读历史快照；`CalibSection` 已不保存、不测试、不写 `config.save`
- 已知边界：字幕转录 / AI 校准等运行期引擎仍从 `AppConfig` 读 AI/ASR；设置保存后的原生配置由现有引擎读取路径消费

## 目录结构

```
features/settings/
├─ feature.json               # 积木清单，settings 数组 = 本积木声明拥有的 21 个配置键
├─ page.tsx                   # 聚合渲染 + 路由保存 + 订阅（不认识任何具体 key）
├─ api.ts                     # 唯一服务边界：4 个设置方法 + 按路由表保存分组
├─ index.ts                   # 公共出口（无旧页面再导出）
├─ groups/
│  ├─ dirs.json               # 目录组（order 10，2 字段）
│  ├─ ai.json                 # 全局 AI 组（order 20，5 字段）
│  ├─ asr.json                # ASR 组（order 30，8 字段）
│  └─ calib.json              # AI 校准（Python）组（order 40，6 字段）
├─ schema/
│  ├─ types.ts                # SettingsField / SettingsGroup / SettingsGroupTest …
│  ├─ parse.ts                # 分片形状校验（纯函数，含 test.target / confirm / migrate）
│  ├─ assemble.ts             # 合并 + 归属校验 + key 去重 + Python-only 白名单
│  └─ registry.ts             # 唯一读 feature.json / 分片的地方（import.meta.glob）
├─ runtime/
│  ├─ routes.ts               # 分区 → 写入路由表（settings / config）+ SETTINGS_PYTHON_ONLY_KEYS
│  ├─ config.ts               # 快照 / AppConfig 双源读取、补丁打包、脏检查、条件显示
│  ├─ calib.ts                # calib 六字段草稿 / settingsPatch / 本地校验适配
│  └─ secret.ts               # 只读密钥状态、掩码、日志脱敏
├─ components/
│  ├─ SchemaGroupCard.tsx     # 一张卡片 = 一个声明式分组（含测试结果 / 确认 / 重启提示）
│  ├─ SchemaField.tsx         # 按 type 分派（string/boolean/enum/path/secret/number）
│  └─ SchemaIssues.tsx        # 分片写错时的可见提示
├─ legacy/                    # 3 张卡片（Calib 只读历史快照 / Sync 未接入说明 / About 静态信息）
├─ styles/settings.css        # 只补声明式标记，复用全局样式
└─ verify/
   ├─ schema-smoke.mts        # 分片 / 路由 / 密钥 / 确认 / calib 冒烟（不参与打包）
   └─ settings-routing-smoke.mts # 假桥证明两套写入路由与失败传播（不参与打包）
```

## 写入路由表（`runtime/routes.ts`）

| 分区 | 路由 | 通道 | 说明 |
|---|---|---|---|
| `dirs` | `settings` | `settings:patch` | 下载目录 / 数据根目录，原生设置存储唯一真源 |
| `ai` | `settings` | `settings:patch` | 全局 AI 配置，密钥字段 `secret` 只写不读 |
| `asr` | `settings` | `settings:patch` | ASR 配置，密钥字段 `secret` 只写不读 |
| `calib` | `settings` | `settings:patch` | 六字段热更新；无测试 target；不写 config |
| 其他所有分区 | `config` | `config.save` | 未迁分组，原 TS config.json 语义不变 |

新增一个声明式设置项时，只要 key 落在前四类分区就自动走 `settings:patch`；落在其他分区就自动走 `config.save`。**不需要改 page.tsx、SchemaGroupCard 或保存逻辑。** calib 六键不在 `AppConfig`，由 `schema/assemble.ts` 的 `SETTINGS_PYTHON_ONLY_KEYS` 白名单放行，避免被“未知配置键”校验剔除（导入名保持兼容，实际指向 canonical 设置分区）。

## 服务边界（`api.ts`）

页面只能调用 `api.ts` 暴露的函数：

- `createSettingsApi(bridge)`：封装 `settingsGet / settingsPatch / settingsTest / pickDirectory`；桥缺失时所有动作返回失败，不伪装成功。
- `saveSettingsGroup(service, config, group, draft)`：按路由表拆字段；设置分组打包 canonical `SettingsPatch`，未迁组打包 `ConfigPatch`；任一失败都返回 `ok=false`，部分成功标 `partial`。
- `buildTestDraft(group, draft)`：用未保存的草稿做真实测试；密钥只随补丁单向传递。
- 错误码统一映射为可操作提示（`store-corrupt` → 检查 `data/settings.json`；`invalid-patch` / `invalid-value` → 就地显示字段问题，不写入）。

## 密钥与数据根目录

- `secret` 字段初始只显示「已配置 / 未配置」；服务端旧密钥永不回填到输入框。
- 留空保存表示保留原密钥：表单字段 `ai.key / asr.key` 在 `buildSettingsPatch` 中映射为 canonical 补丁字段 `secret`；留空时整键省略（纯空格同样视为留空），绝不把空串写回。
- 输入新密钥时才随补丁提交；测试按钮可以用未保存的新密钥，但不会回显。
- 已配置密钥的字段旁有「清除已保存密钥」按钮：点击只在内存里标记，点「保存并应用」后才下发 `clearSecret: true`；再点一次可撤销；输入新密钥会自动撤销标记。
- `dirs.dataRoot` 的 `confirm` 文案由 schema 声明，确认框默认**不勾选**、不持久化；未确认时保存按钮禁用。
- `dirs.dataRoot` 的 `migrateLabel` 迁移开关同样默认**不勾选**：不勾选只发 `dataRoot: { path }`（只改指针），勾选后才发 `dataRoot: { path, migrate: true }`；清空路径发 `reset: true`。
- 有 `apply: restart` 的字段保存后会明确提示重启；改数据根目录时提示会说明「需重启程序后完全生效」。
- `calib` 六字段没有 `secret`，也不存在清理密钥或测试路径；保存前只在本地做边界 / 枚举校验，通过后只发 `settings:patch`。

## 新增一个声明式设置项（无需改设置页）

1. 在拥有该配置项积木的 `feature.json` 里，把 key 加进 `settings` 数组（归属声明）；
2. 在该积木目录下放 `settings/<分组>.json`，按契约声明字段；
3. 若新 key 属于 `dirs` / `ai` / `asr` / `calib`，无需改路由表；若属于新分区，先在 `runtime/routes.ts` 登记为 `settings`。

设置页与 `SchemaField.tsx` 都不需要改：字段会按 `group.order` 出现在对应卡片里。

## 配置分组清单（共 10 张卡片）

| 顺序 | 分组 | 实现 | 字段 | 写入 |
|---|---|---|---|---|
| 10 | 目录 | 声明式 | `dirs.download`、`dirs.dataRoot`(restart + confirm + migrate) | Python |
| 20 | 全局 AI | 声明式 | `ai.enabled`、`ai.key`(secret)、`ai.baseUrl`、`ai.textModel`、`ai.visionModel` | Python |
| 30 | ASR | 声明式 | `asr.mode`、`asr.baseUrl`、`asr.key`(secret)、`asr.model`、`asr.prompt`、`asr.protocol`、`asr.localModel`、`asr.localModelDir` | Python |
| 40 | AI 校准（Python） | 声明式 `groups/calib.json` | `calib.chunkCues`、`calib.maxChars`、`calib.style`、`calib.thinking`、`calib.webEnabled`、`calib.reasoningEffort` | Python `settings:patch`；无测试按钮 |
| — | 字幕翻译 | 手写 `TranslateSection` | `translate.service / enabled / target / threads / deeplxEndpoint / deeplPro` | `config.save` |
| — | AI 校准（历史快照） | 手写 `CalibSection`（只读） | 旧 `calib.blockSize / blockChars / style / thinking / webEnabled / effort` | 不写 |
| — | 校准知识同步 | 手写 `SyncSection` | 无配置键（静态演示状态） | 不写 |
| — | 界面美化 | 手写 `AppearanceSection` | 无配置键（演示背景图 / 遮罩） | 不写 |
| — | 界面 | `groups/ui.json`（声明式，config 路由） | `ui.themeMode / ui.accent / ui.scale` | 写 `config.json`，App 从 config 读主题并应用缩放 |
| — | 关于 | 手写 `AboutSection` | 无配置字段 | 不写 |

ASR 条件显示：`asr.mode = service` 显示服务 6 项；`asr.mode = local` 显示本地 3 项。

## calib 六字段口径

| 字段 | UI 类型 | 默认 | 写回 |
|---|---|---|---|
| `calib.chunkCues` | 文本数字 | 400 | 整数 20–1000，步长 10；越界本地 `invalid-value` |
| `calib.maxChars` | 文本数字 | 60000 | 整数 1000–200000，步长 500；越界本地 `invalid-value` |
| `calib.style` | 三档枚举（界面哨兵 auto） | auto | `auto` → `''`；`term-locked` / `rewrite` 原样 |
| `calib.thinking` | 开关 | 开 | boolean |
| `calib.webEnabled` | 开关 | 开 | boolean |
| `calib.reasoningEffort` | 五档枚举 | high | `low / medium / high / xhigh / max` |

旧配置迁移只在 Python 侧首次执行一次；此后 TS 只读快照，不参与写回。

## 旧实现退役清单

| 旧实现 | 处理 | 验证 |
|---|---|---|
| `src/renderer/src/pages/SettingsPage.tsx` | 删除，未保留任何依赖积木的旧实现 | 生产代码无 import；`pages/` 只剩下载 / 编辑 / 流水线三页 |
| `src/renderer/src/features/settings/compat.tsx` | 删除 | 无文件、无 import；`legacy/CompatNote.tsx` 亦已随注记清零删除 |
| `src/renderer/src/app/legacy-pages.tsx` 的 settings import / 登记 | 删除 | 该文件只登记 download / edit / pipeline |
| `runtime/config.ts` 把 AI / ASR / 目录写入 `AppConfig` | 改为按 `runtime/routes.ts` 分流：四组只进 `SettingsPatch` | `settings-routing-smoke.mts` 断言 `config.save` 0 次 |
| 目录选择的“未接入”提示、AI / ASR 测试的演示按钮 | 改为 `settings:pickDirectory` / `settings:test` 真实调用 | Electron 设置冒烟 + 路由冒烟覆盖取消与失败态 |
| 旧 CalibSection 的保存 / 测试按钮 | 删除，卡改为只读历史快照 | 保存路径只有 `calib.json` → `settings:patch`；`config.save` 0 次 |

## 验证

```bash
npx tsx src/renderer/src/features/settings/verify/schema-smoke.mts
npx tsx src/renderer/src/features/settings/verify/settings-routing-smoke.mts
npm run typecheck
npm run build
npm run test:settings
npm run test:settings:electron
npm run test:settings:plug
npm run test:ui
```

两组冒烟都不依赖 Electron / Python：schema 冒烟证明 4 组 / 21 字段、新增声明式项不改渲染逻辑、密钥留空省略、确认文案存在；路由冒烟用假桥证明 AI/ASR/目录/calib 只走 `settingsPatch`、未迁组只走 `configSave`、失败与取消不包装成成功。

### 本轮验证结果（2026-11-27）

| 验证 | 结果 |
|---|---|
| `npm run typecheck` | 通过（node + web 两个 tsconfig 均 0 错误） |
| `npm run build` | 通过；渲染层 113 modules，设置页独立 chunk 生成 |
| `schema-smoke.mts` | PASS：`groups=dirs,ai,asr,calib fields=21`；探针字段自动进模型；坏分片被拦；密钥留空省略；calib 数字 450 / 80000、auto→`""`、越界拦截；旧 calib 六键不在声明式模型里 |
| `settings-routing-smoke.mts` | PASS：AI / ASR / 目录 / AI 校准保存 `config.save` 0 次；未迁组 `settingsPatch` 0 次；calib 数字 500 / 120000、auto→`""`、越界本地拒绝；config 补丁 null；密钥不随补丁 |
| `npm run test:settings` | 44 项通过（服务契约 / 密钥脱敏 / Python 根发现 / config 所有权） |
| `npm run test:settings:electron` | PASS：`cards=10 passwords=2 settings:get=ok patch=ok test=ok config:get/set=ok`；真实用户配置目录未被触碰（fake CLI） |
| `npm run test:ui` | PASS：字幕校准 AI 提示、明日方舟模式、DeepL Key 显隐、设置主题浅色切换均正常；无 console.error |
| `settings-plug-test.mjs` | PASS：有设置 7 导航 / 10 卡；移出后 build 通过、6 导航且设置消失、其余页可用；恢复后 7 导航 / 10 卡 |

说明：`electron_settings_smoke.js` 用临时 Node 假 CLI，只证明渲染层 ↔ preload ↔ main 的桥接与设置页渲染，不代表真实 AI / ASR 连通；真实写入链路由 `settings-python.test.ts` 与 `electron_settings_real_smoke.js` 在临时数据根中验证。

## 整目录拔插

自动化验收：`npm run test:settings:plug`。脚本把工程复制到系统临时目录（node_modules 用 junction），在副本里依次执行：

1. 有 settings：build + Electron 检查 → 7 导航、设置 10 卡、密码框 2 个；
2. 移出 `src/renderer/src/features/settings/`：build + 检查 → 6 导航、设置导航消失、其余 6 页逐项可用、字幕 5 分段；
3. `finally` 恢复目录：build + 检查 → 设置页完整可用。

真实工程目录不会被移动；即使中途失败，`finally` 也会恢复目录并重建正常版本。`feature-registry.ts` 的 glob 找不到 `settings/feature.json` 时，导航项与页面一起消失；`legacy-pages.tsx` 不再有 settings 登记；`pages/SettingsPage.tsx` 与 `compat.tsx` 已删除，没有生产文件再引用 `features/settings` 内部模块。
