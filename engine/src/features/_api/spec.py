# -*- coding: utf-8 -*-
# @version 4.25.0
"""_api.spec —— 11 命令参数的**唯一真源**（纯数据，2026-11-20 三层独立）。

MCP inputSchema 从本模块生成；CLI argparse 是受 check_schema_parity.py
约束的镜像（过渡期双份定义，parity 强制等价；后续可选改为生成式）。

禁 import argparse / agent_cli / features.*.cli / features.mcp / Qt。
数据以 2026-11-20 实测为准（计划书「33 参数」有误，实为 35；
features/calibrate/cli.py 的 CALIB_MODE_FLAGS 18 项已过期，不作真源）。
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class ParamSpec:
    name: str                      # "file" / "--height"
    dest: str                      # argparse dest
    kind: str                      # "positional" | "option"
    type: str = "string"           # string|integer|boolean|path
    default: object = None
    required: bool = False
    choices: tuple = ()
    action: str = "store"          # store | store_true
    nargs: str | None = None
    negatable: bool = False        # stabilize --drop / --no-drop
    help: str = ""
    source: str = ""


@dataclass(frozen=True)
class ModeFlagSpec:
    flag: str                      # "--endo"（顶层旗标）/ "--wuwa38h"（一键旗标）
    mode: str                      # 结果 mode
    one_click: bool = False        # 鸣潮一键重跑（带内置侧车）
    info_const: str = ""
    override_const: str = ""
    preserve: bool = False         # --wuwa38h 保留 >> 前缀
    ko_override: bool = False      # --wuwa40ko
    amiya: bool = False            # --arcakamiya 阿米娅侧车
    zh_first: bool = False         # --wuwaall 中文优先（names 排序 flag）
    source: str = ""


@dataclass(frozen=True)
class ConstraintSpec:
    kind: str                      # "one_of"（恰好一个）
    params: tuple = ()
    required: bool = True
    note: str = ""


@dataclass(frozen=True)
class CommandSpec:
    name: str
    help: str
    params: tuple = ()
    mode_flags: tuple = ()
    constraints: tuple = ()
    passthrough: bool = False
    timeout: str = "medium"        # fast 30s | medium 300s | async（P2 任务句柄）
    read_only: bool = False
    open_world: bool = False       # 外部副作用（bili-submit 真实投稿）
    source: str = ""


#: 全局参数（顶层 + 子命令级 parents=[common]；default=SUPPRESS 由 parity 归一）
GLOBAL_PARAMS = (
    ParamSpec("--json", "as_json", "option", "boolean", default=False,
              action="store_true",
              help="结构化输出（stdout 只落一个 JSON；日志走 stderr）",
              source="features/_cli.py:140-142"),
    ParamSpec("--data-root", "data_root", "option", "path", default="",
              help="数据根目录（默认：VT_DATA_ROOT > data_dir.txt > 程序根）",
              source="features/_cli.py:143-144"),
)

_P = ParamSpec
_M = ModeFlagSpec
_C = ConstraintSpec

#: calibrate 模式旗标（2026-11-22 P3b 子键化重构，与 calib_core/data/modes.py 的
#: _MODE_FLAGS / _RERUN 逐键核对）：
#:   · 顶层模式保留简单旗标（ak/endo/pgr/zho/wwoc/react/limbus/pbz/ffrs/ff14/
#:     ssv/tga26/zel/hsr/pkm/gfl2；bi 默认无旗标；wwm 仅经 --mode 别名进入，无旗标）；
#:   · 12 个「游戏-细类」子键（ak-ja/ak-ko/ak-arcaea/endo-bi/endo-ko/endo-ja/
#:     wuwa-ja/wuwa-ko/wuwa-40ko/wuwa-40ign/pgr-en/pgr-ja）**无顶层简单旗标**，
#:     统一经下方 params 里的「--mode <子键>」通道进入；10 个旧变体键的顶层
#:     简单旗标已随 P1 注册表子键化一并移除，此处不再登记；
#:   · 一键重跑旗标（_RERUN 表驱动）保留：flag 名不变，mode 值随子键化同步更新。
CALIBRATE_MODE_FLAGS = (
    _M("--wwoc", "wwoc", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--ak", "ak", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--zho", "zho", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--endo", "endo", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--pgr", "pgr", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--react", "react", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--limbus", "limbus", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--ffrs", "ffrs", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--pbz", "pbz", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--ff14", "ff14", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--ssv", "ssv", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--tga26", "tga26", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--zel", "zel", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--hsr", "hsr", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--pkm", "pkm", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--gfl2", "gfl2", source="calib_core/data/modes.py:_MODE_FLAGS"),
    _M("--wuwa38", "bi", one_click=True, info_const="WW38_INFO",
       override_const="WW38_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa38h", "bi", one_click=True, info_const="WW38H_INFO",
       override_const="WW38H_OVERRIDES_SRC", preserve=True,
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa38b", "bi", one_click=True, info_const="WW38B_INFO",
       override_const="WW38B_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa38j", "bi", one_click=True, info_const="WW38_J_INFO",
       override_const="WW38_J_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa38g", "bi", one_click=True, info_const="WW38G_INFO",
       override_const="WW38G_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40", "bi", one_click=True, info_const="WW40_INFO",
       override_const="WW40_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40ko", "wuwa-40ko", one_click=True, info_const="WW40KO_INFO",
       override_const="WW40KO_OVERRIDES_SRC", ko_override=True,
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40ign", "wuwa-40ign", one_click=True, info_const="WW40IGN_INFO",
       override_const="WW40IGN_OVERRIDES_SRC", ko_override=True,
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40ja", "wuwa-ja", one_click=True, info_const="WW40JA_INFO",
       override_const="WW40JA_OVERRIDES_SRC",
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40pv", "wuwa-40pv", one_click=True, info_const="WW40PV_INFO",
       override_const="WW40PV_OVERRIDES_SRC", ko_override=True,
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40reveal", "wuwa-40reveal", one_click=True, info_const="WW40REVEAL_INFO",
       override_const="WW40REVEAL_OVERRIDES_SRC",
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwa40anim", "wuwa-40anim", one_click=True, info_const="WW40ANIM_INFO",
       override_const="WW40ANIM_OVERRIDES_SRC",
       source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwasol", "bi", one_click=True, info_const="WUSOL_INFO",
       override_const="WUSOL_OVERRIDES_SRC", source="calib_core/data/modes.py:_RERUN"),
    _M("--wuwaall", "bi", one_click=True, info_const="WUWAALL_INFO",
       override_const="WUWAALL_OVERRIDES_SRC", zh_first=True,
       source="calib_core/data/modes.py:_RERUN"),
    _M("--arcakamiya", "ak-arcaea", amiya=True,
       source="calib_core/data/modes.py:_RERUN"),
)

COMMANDS = (
    CommandSpec(
        name="status",
        help="环境/AI 配置自检（工具在位性、AI/ASR 槽是否已配）",
        params=(_P("--ping", "ping", "option", "boolean", default=False,
                   action="store_true",
                   help="实测全局 AI 连通性（发一次真实请求）",
                   source="features/status/cli.py:90"),),
        timeout="fast", read_only=True,
        source="features/status/cli.py"),
    CommandSpec(
        name="info",
        help="媒体/字幕元信息（ffprobe；字幕给 cue 数与时间跨度）",
        params=(_P("file", "file", "positional", "path", required=True,
                   help="视频 / 音频 / 字幕文件路径",
                   source="features/info/cli.py:113"),),
        timeout="fast", read_only=True,
        source="features/info/cli.py"),
    CommandSpec(
        name="download",
        help="下载视频（yt-dlp，自动代理+游客 cookie，合并 mp4）",
        params=(
            _P("url", "url", "positional", "string", required=True,
               help="视频链接（YouTube/B站等 yt-dlp 支持的站点）",
               source="features/download/cli.py:141"),
            _P("--dir", "dir", "option", "path", default="",
               help="输出目录（默认 data\\downloads\\agent\\<标题>\\）",
               source="features/download/cli.py:142"),
            _P("--height", "height", "option", "integer", default=0,
               help="限制最大分辨率高度（如 1080；0=不限制）",
               source="features/download/cli.py:143"),
            _P("--subs", "subs", "option", "boolean", default=False,
               action="store_true",
               help="同时下载字幕（job 编排模式下生效）",
               source="features/download/cli.py:145"),),
        timeout="async",
        source="features/download/cli.py"),
    CommandSpec(
        name="transcribe",
        help="ASR 转录出 SRT（模型/密钥读设置页 ASR 槽）",
        params=(
            _P("file", "file", "positional", "path", required=True,
               help="视频或音频文件", source="features/transcribe/cli.py:115"),
            _P("--lang", "lang", "option", "string", default="",
               help="识别语言：ISO 码或引擎标签（ja/en/zh/日本語…；空=自动检测）",
               source="features/transcribe/cli.py:116"),
            _P("--out", "out", "option", "path", default="",
               help="输出 .srt 或目录（默认 data\\agent_out\\<时间戳>\\）",
               source="features/transcribe/cli.py:117"),),
        timeout="async",
        source="features/transcribe/cli.py"),
    CommandSpec(
        name="translate",
        help="翻译字幕（bing/google/deeplx；DeepL 官方需 stdin 草稿密钥）",
        params=(
            _P("file", "file", "positional", "path", required=True,
               help="输入字幕（.srt/.ass/.vtt）",
               source="features/translate/cli.py:117"),
            _P("--to", "to", "option", "string", default="zh-Hans",
               help="目标语言（zh-Hans/简体中文/en…）",
               source="features/translate/cli.py:118"),
            _P("--engine", "engine", "option", "string", default="bing",
               choices=("bing", "google", "deeplx", "deepl",
                        "微软翻译", "谷歌翻译", "DeepLx 翻译"),
               help="翻译服务（默认 bing）",
               source="features/translate/cli.py:119"),
            _P("--threads", "threads", "option", "integer", default=4,
               help="并发线程数（默认 4）", source="features/translate/cli.py:122"),
            _P("--batch", "batch", "option", "integer", default=20,
               help="每块 cue 数（默认 20）", source="features/translate/cli.py:123"),
            _P("--deepl-pro", "deepl_pro", "option", "boolean", default=False,
               action="store_true",
               help="DeepL 官方使用 pro 端点（默认 free）",
               source="features/translate/cli.py:124"),
            _P("--deeplx-endpoint", "deeplx_endpoint", "option", "string", default="",
               help="DeepLx 自定义端点（空=Python 默认；不静默改远程）",
               source="features/translate/cli.py:125"),
            _P("--out", "out", "option", "path", default="",
               help="输出字幕或目录（默认 data\\agent_out\\<时间戳>\\<名>.zh.srt）",
               source="features/translate/cli.py:126"),),
        timeout="medium",
        source="features/translate/cli.py"),
    CommandSpec(
        name="calibrate",
        help="字幕术语校准（透传 subtitle_calib_merged.py，只改文字不动时间轴）",
        params=(
            _P("input", "input", "positional", "path", required=True,
               help="输入 SRT（透传段第一个非旗标 token）",
               source="agent_cli.py:151-170"),
            _P("--out", "out", "option", "path", default=None,
               help="输出 SRT；不给只做命中统计、不改文件",
               source="calib_core/cli.py:88"),
            _P("--report", "report", "option", "path", default=None,
               help="TSV 差异报告", source="calib_core/cli.py:90"),
            _P("--kb", "kb", "option", "path", default=None,
               help="学习库路径（默认 CWD 下 subtitle_learned_kb.json）",
               source="calib_core/cli.py:147"),
            _P("--bi-override", "bi_override", "option", "path", default=None,
               help="逐 cue 侧车 TSV（序号+终稿整行；回退 VT_BI_OVERRIDE）",
               source="calib_core/cli.py:149"),
            _P("--fix-en", "fix_en", "option", "boolean", default=False,
               action="store_true", help="修正英文参考行 ASR 错词",
               source="calib_core/cli.py:145"),
            _P("--evidence", "evidence", "option", "path", default=None,
               help="逐条证据 JSON 侧车（AI 校准代理读基线改动词来源）",
               source="calib_core/cli.py:85"),
            _P("--mode", "mode", "option", "string", default="bi",
               help="模式别名通道（12 个子键 ak-ja/ak-ko/ak-arcaea/endo-bi/endo-ko/"
                    "endo-ja/wuwa-ja/wuwa-ko/wuwa-40ko/wuwa-40ign/pgr-en/pgr-ja "
                    "无顶层简单旗标，只能走本通道；顶层键 ak/endo/pgr/zho/… 亦可用；"
                    "cli 端 normalize_mode 归一旧键与别名）",
               source="calib_core/cli.py:96-101"),),
        mode_flags=CALIBRATE_MODE_FLAGS,
        passthrough=True, timeout="medium",
        source="features/calibrate/cli.py + calib_core/cli.py:86-207"),
    CommandSpec(
        name="stabilize",
        help="cue 稳定化（透传 subtitle_calib_merged.py 的 stabilize 子命令）",
        params=(
            _P("input", "input", "positional", "path", required=True,
               help="输入 SRT", source="agent_cli.py:151-170"),
            _P("--out", "out", "option", "path", default=None,
               help="不给只出报告（退出码 1＝有候选）",
               source="calib_core/cli.py:443-453"),
            _P("--report", "report", "option", "path", default=None,
               help="报告路径", source="calib_core/cli.py:358"),
            _P("--drop", "drop", "option", "boolean", default=True,
               negatable=True, help="丢弃候选（--no-drop 关）",
               source="calib_core/cli.py:354-357"),
            _P("--merge", "merge", "option", "boolean", default=True,
               negatable=True, help="碎片合并（--no-merge 关）",
               source="calib_core/cli.py:354-357"),
            _P("--split", "split", "option", "boolean", default=True,
               negatable=True, help="超长 cue 拆分（--no-split 关）",
               source="calib_core/cli.py:354-357"),),
        passthrough=True, timeout="medium",
        source="features/calibrate/cli.py + calib_core/cli.py:443-453"),
    CommandSpec(
        name="audit",
        help="名词漏校三扫（透传 subtitle_calib_merged.py 的 audit 子命令；"
             "拉丁残留 / 错形残留 / 同词族一致性，退出码 1＝有候选）",
        params=(
            _P("input", "input", "positional", "path", required=True,
               help="校准后 SRT", source="agent_cli.py:151-170"),
            _P("--mode", "mode", "option", "string", default="bi",
               help="术语族（_audit_mode_scope 解析）",
               source="calib_core/cli.py:456-466"),
            _P("--out", "out", "option", "path", default=None,
               help="Markdown 报告（MCP 侧建议必填）",
               source="calib_core/cli.py:358"),
            _P("--loose", "loose", "option", "boolean", default=False,
               action="store_true", help="追加无佐证低置信项",
               source="calib_core/cli.py:363"),
            _P("--window", "window", "option", "integer", default=0,
               help="扫 2/3 判官方名已译时向前后各看 N 条（0=严格逐 cue）",
               source="calib_core/cli.py:342"),),
        passthrough=True, timeout="medium", read_only=True,
        source="features/calibrate/cli.py + calib_core/cli.py:456-466"),
    CommandSpec(
        name="trace",
        help="开发版校准观测事件查询（工作流/AI 思考链/校准方向/数据访问；list/tail/show）",
        params=(
            _P("action", "action", "positional", "string", default="list",
               choices=("list", "tail", "show"),
               help="list=会话清单 / tail=事件流 / show=单会话摘要",
               source="features/calibrate/cli.py:setup_trace"),
            _P("--session", "session", "option", "string", default="",
               help="会话 ID（默认最新）",
               source="features/calibrate/cli.py:setup_trace"),
            _P("--kind", "kind", "option", "string", default="",
               choices=("workflow", "ai", "direction", "data"),
               help="事件类别过滤：workflow/ai/direction/data",
               source="features/calibrate/cli.py:setup_trace"),
            _P("--limit", "limit", "option", "integer", default=50,
               help="tail 取末尾 N 条事件（0=全部；list 时为会话数上限）",
               source="features/calibrate/cli.py:setup_trace"),
            _P("--follow", "follow", "option", "boolean", default=False,
               action="store_true",
               help="实时跟踪（0.5s 轮询；--json 模式输出 NDJSON 事件流）",
               source="features/calibrate/cli.py:setup_trace"),
        ),
        timeout="fast", read_only=True,
        source="features/calibrate/cli.py + features/_api/commands/trace.py"),
    CommandSpec(
        name="compose",
        help="字幕合成：软封装（copy）/ 硬烧录 / 带独立音轨合并",
        params=(
            _P("video", "video", "positional", "path", required=True,
               help="视频文件", source="features/compose/cli.py:78"),
            _P("sub", "sub", "positional", "path", required=True,
               help="字幕文件（.srt/.ass）", source="features/compose/cli.py:79"),
            _P("--audio", "audio", "option", "path", default="",
               help="独立音轨（.m4a/.weba，如下载产物分离音轨；可选）",
               source="features/compose/cli.py:80"),
            _P("--mode", "mode", "option", "string", default="soft",
               choices=("soft", "burn", "mkv"),
               help="soft=软封装不重编码（默认）；burn=硬烧录（ASS，重编码）；mkv=封装进 MKV",
               source="features/compose/cli.py:81"),
            _P("--out", "out", "option", "path", default="",
               help="输出文件（默认 data\\agent_out\\<时间戳>\\<名>.composed.mp4）",
               source="features/compose/cli.py:83"),),
        timeout="medium",   # burn/mkv 属 async 档（P2）；soft 同步
        source="features/compose/cli.py"),
    CommandSpec(
        name="split",
        help="视频切片：按时间点（HH:MM:SS）或时长（xHyMzS）拆成多段，逐段校验可播放",
        params=(
            _P("file", "file", "positional", "path", required=True,
               help="源视频", source="features/split/cli.py:75"),
            _P("--points", "points", "option", "string", default="",
               help="时间点列表（HH:MM:SS），如 \"00:00:00,01:00:00,02:00:00\"",
               source="features/split/cli.py:76"),
            _P("--durations", "durations", "option", "string", default="",
               help="时长列表（xHyMzS），如 \"1h,1h\" / \"1h30m,30m,45s\"",
               source="features/split/cli.py:78"),
            _P("--mode", "mode", "option", "string", default="auto",
               choices=("copy", "auto", "encode"),
               help="copy=无损快切；auto=快切校验不过就重编码（默认）；encode=精确重编码",
               source="features/split/cli.py:80"),
            _P("--out", "out", "option", "path", default="",
               help="输出目录（默认 data\\agent_out\\<时间戳>\\<名>_split）",
               source="features/split/cli.py:82"),
            _P("--verify", "verify", "option", "string", default="quick",
               choices=("quick", "full"),
               help="逐段校验强度：quick=片头片尾抽检（默认）；full=整段全解码",
               source="features/split/cli.py:84"),),
        constraints=(_C("one_of", ("points", "durations"), required=True,
                        note="恰好给一个；都空或都给都报错（运行时校验）"),),
        timeout="async",
        source="features/split/cli.py"),
    CommandSpec(
        name="publish",
        help="发布素材：从字幕生成 10 段时间轴 + 10 tag + 中文标题（投稿信息.txt）",
        params=(
            _P("srt", "srt", "positional", "path", required=True,
               help="字幕文件（校准产物优先）",
               source="features/publish/cli.py:18"),
            _P("--video", "video", "option", "path", default="",
               help="源视频（取时长；缺省用字幕末条时间）",
               source="features/publish/cli.py:19"),
            _P("--game", "game", "option", "string", default="",
               help="游戏名（标题【游戏名】，缺省读配置默认）",
               source="features/publish/cli.py:20"),
            _P("--streamer", "streamer", "option", "string", default="",
               help="主播名（标题【主播名】，缺省读配置默认）",
               source="features/publish/cli.py:21"),
            _P("--title-en", "title_en", "option", "string", default="",
               help="英文原始标题（缺省从视频信息.txt/文件名推断）",
               source="features/publish/cli.py:22"),
            _P("--out", "out", "option", "path", default="",
               help="素材输出目录（缺省字幕同目录 <名>_素材）",
               source="features/publish/cli.py:23"),),
        timeout="medium",
        source="features/publish/cli.py"),
    CommandSpec(
        name="bili-submit",
        help="B 站后台自动投稿（UI Automation 定位 + 后台输入；素材目录内含投稿信息.txt）",
        params=(
            _P("material", "material", "positional", "path", default="",
               nargs="?", help="素材目录",
               source="features/automation/cli.py:31"),
            _P("--probe", "probe", "option", "boolean", default=False,
               action="store_true", help="只输出当前页面 UIA 结构",
               source="features/automation/cli.py:32"),
            _P("--dry-run", "dry_run", "option", "boolean", default=False,
               action="store_true", help="填完但不点立即投稿",
               source="features/automation/cli.py:33"),
            _P("--edit", "edit", "option", "boolean", default=False,
               action="store_true", help="修复当前编辑页（不新上传视频）",
               source="features/automation/cli.py:34"),
            _P("--only", "only", "option", "string", default="",
               help="只跑阶段：basic,chapters,cover,topic,subtitle,visibility",
               source="features/automation/cli.py:35"),
            _P("--visibility", "visibility", "option", "string", default="self",
               choices=("self", "public"),
               help="可见范围（默认 self=仅自己可见）",
               source="features/automation/cli.py:36"),
            _P("--topic", "topic", "option", "string", default="",
               help="覆盖参与话题", source="features/automation/cli.py:38"),
            _P("--cover", "cover", "option", "path", default="",
               help="覆盖封面图片", source="features/automation/cli.py:39"),
            _P("--subtitle", "subtitle", "option", "path", default="",
               help="覆盖 SRT 字幕", source="features/automation/cli.py:40"),),
        timeout="async", open_world=True,
        source="features/automation/cli.py"),
)


def get_command(name: str) -> CommandSpec:
    for c in COMMANDS:
        if c.name == name:
            return c
    raise KeyError(name)


def iter_commands() -> tuple:
    return COMMANDS