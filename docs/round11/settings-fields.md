# 设置字段盘点（v3.4.0 → TS）

口径来源：`src/vt_app/settings_page.py`（界面与保存逻辑）、`src/features/_settings_service.py`（JSON 服务契约 v1）、`src/vt_engine/config.py`（ConfigItem 默认值）、`src/core/download/cookies.py`（Cookie 键与模式）。

## 1. 目录（Python 设置服务 v1 已覆盖）

| 界面标签 | Python 键 | TS 键 | 类型 / 规则 |
| --- | --- | --- | --- |
| 下载目录 | `download`（`set_saved_download_dir`） | `dirs.download` | 路径，空=默认 |
| 下载并发上限 | `download_max_concurrent` | 待增 `downloads.maxConcurrent` | int 1–6，默认 2 |
| 数据根目录 | `--data-root` / `data_root_info` | `dirs.dataRoot` | 路径，空=程序目录 |
| 引擎工作目录 | 派生值（`_live_engine_dir`） | 只读展示 | 只读，不可改 |

并发读取处：`features/download/page.py:434`（`int(cfg.get("download_max_concurrent", 2))`），写入处 `page.py:443` 夹取 `max(1, min(6, ...))`。

## 2. 下载 Cookie（TS 尚未有）

| 界面标签 | Python 键 | 取值 |
| --- | --- | --- |
| Cookie 来源 | `ytdlp_cookie_mode` | `auto` / `browser` / `file` / `guest`，默认 `auto` |
| 浏览器 | `ytdlp_cookie_browser` | `chrome` / `edge` / `firefox` / `brave` / `chromium` / `opera` / `vivaldi` / `safari` |
| cookies.txt | `ytdlp_cookie_file` | 路径；模式=file 时生效 |
| 导入/检测按钮 | — | 动作，不落配置 |

模式显示名（`COOKIE_MODE_LABELS`）：
- 自动（自备文件 → 游客 cookie）= `auto`
- 从浏览器读取登录态 = `browser`
- 使用我导出的 cookies.txt = `file`
- 只用自动游客 cookie = `guest`

数据文件：`data/user_cookies.txt`（自备）、`data/guest_cookies.txt`（游客，TTL 6h）。游客 cookie 只作兜底，新版 YouTube 基本不放行。

## 3. 全局 AI 与决策模型（Jev）

Python 设置服务 v1 只覆盖 AI 四项（enabled / baseUrl / textModel / visionModel）+ 密钥。决策模型属于 `ai_config.json` 的额外键：

| 界面标签 | Python 键 | 取值 / 规则 |
| --- | --- | --- |
| 决策模型启用（Jev 总闸） | `decision_enabled` | bool，出厂 `False`；缺键时由 `decision_mode != off` 推导 |
| 决策模式 | `decision_mode` | 下拉三项 `shadow` / `assist` / `auto`；总闸关 → 落 `off` |
| 区域端点 | `decision_base_url` | 白名单三值：空（回落全局）/ 百炼北京 / 百炼新加坡 |
| 决策密钥 | `decision_api_key` | 独立凭据（`data/credentials.json`），不随 UI 回显 |

归一函数（`decision_collect_mode(enabled, index)`）：
- 总闸关 → `"off"`；
- 总闸开 → 下拉下标映射 `shadow|assist|auto`；
- 读取回落 `decision_enabled_of(cfg)`：有键看键，无键看 `decision_mode` 是否为 `off`。

端点白名单（`DECISION_ENDPOINT_KEYS`）：
- `""` → 回落全局 `ai.baseUrl`
- `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`
- `https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1`

## 4. AI 校准（v1 六旋钮 + v3.4.0 高级项）

v1（已在 TS 契约里）：`calib_chunk_cues`、`calib_max_chars`、`calib_style`、`calib_thinking`、`calib_web_enabled`、`calib_reasoning_effort`。

v3.4.0 新增（TS 尚未有）：

| 界面标签 | Python 键 | 默认 / 范围 |
| --- | --- | --- |
| 输入（上下文预算） | `calib_context_tokens` | 1000000；32768–1048576，步长 32768；档位 128K/256K/512K/1M |
| 输出（单次上限） | `calib_max_tokens` | 65536；1024–1048576，步长 1024；档位 256K/512K/1M |
| 音画证据 | `calib_media_enabled` | bool |
| 思考轮次上限 | `calib_think_rounds` | 0–64，0=不限（内部 32 轮兜底） |
| Agent 集群 | `calib_cluster_enabled` | bool，默认 `False` |
| 集群成员 | `calib_cluster_members` | 文本，每行 `角色|名称|base_url|api_key|模型`；角色 calibrate=提议 / review=评审，空字段回落全局 |
| 协作轮数 | `calib_cluster_rounds` | 1–5 |

校准样式归一（`CALIB_STYLE_INDEX`）：`""`/`auto`/`term` → 自动（0）；`term-locked` → 1；`rewrite` → 2。保存时写 `CALIB_STYLE_VALUES` 三值。

## 5. 其它分区

| 分区 | 界面 | 键 | 说明 |
| --- | --- | --- | --- |
| 更新 | 启动时检查更新 | `check_update_at_start_up`（ConfigItem bool） | 另有“检查更新”动作与许可/组件来源展示 |
| 界面 | 主题 / 主题色 / 缩放 / 云母 | `theme_mode` / `theme_color` / 缩放 / `mica_enabled` | TS 已有 ui 分区；云母为 Windows 特有 |
| 自动同步 | 启动自动更新 + 退出后台上传 | — | 依赖同步后端，本轮不迁 |

## 6. 联动与校验要点

1. 决策：总闸关 → 模式下拉禁用且落 `off`；端点为空 → 回落 `ai.baseUrl`，UI 需明示“全局”。
2. Cookie：模式与来源行联动——`browser`/`auto` 显示浏览器下拉，`file` 显示文件选择，`guest` 两者都不显示。
3. 并发：1–6 整数，越界夹取而不是报错（Python 侧 `max(1, min(6, v))`）。
4. token 预算：输入下限 32768，输出下限 1024；低于下限的输入应夹取到下限。
5. 密钥类（AI/ASR/决策）在 UI 只显示“已配置/未配置 + 掩码”，明文不回流。
