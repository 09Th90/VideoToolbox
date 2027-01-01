# Hermes 字幕校准预设（内置）

本目录是主仓内置 Hermes-Agent 内核的字幕校准预设，由主进程在探测/初始化时复制到 `<程序根>/userData/hermes-home/`。

- `SOUL.md`：校准 Agent 角色与边界（只读工具面、不输出 SUMMARY、不改时间轴结构）。
- `config.template.yaml`：内核配置模板（模型、MCP 工具面、技能目录；密钥不入配置）。
- `skills/calib-subtitle/SKILL.md`：字幕校准工作流技能。
- `plugins/vt_calib_kb/__init__.py`：校准库 + 知识库只读提示/预取提供者。

Hermes-Agent 内核本体内置在程序根 `vendor/hermes-agent`（随仓库源码部署），内核运行环境直接以展开目录随程序本体入库在程序根 `.runtime`（独立 Python + `hermes-venv`，安装器仅校验并重定位 `pyvenv.cfg`），不依赖外部目录或环境变量。
校准数据根位于主仓 `kb/`（校准库 `kb/calib/<scope>/calib.sqlite` 多游戏 scope 库，侧车归档库 `kb/sidecars/<scope>.sqlite`，知识库 `kb/wiki/<scope>/`），由 `kb/manage.py` 管理。
