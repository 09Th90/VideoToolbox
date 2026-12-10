# -*- coding: utf-8 -*-
# @version 4.22.5

"""一次性：向 p6-u07-verdict.json 追加 analyst review 块，保留 raw 判定不动。"""
import json, hashlib, os, datetime

ROOT = r"D:\Agent Work\软件开发\视频工具箱"
LOG = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round7\logs\p6-u07-verdict.json"
DAEMON = os.path.join(ROOT, r"src\features\_player_daemon.py")

with open(LOG, "r", encoding="utf-8") as f:
    v = json.load(f)

with open(DAEMON, "rb") as f:
    sha_now = hashlib.sha256(f.read()).hexdigest()

v["review"] = {
    "assessedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "overall": "HOLD",
    "interpretation": (
        "自动 fallback.decision=NO-GO 由 repeatConsistency=false 规则触发，"
        "不等同于已确认产品缺陷。判据1 被全屏顶层窗口与前台锁污染，动态证据不足；"
        "判据2 100% 阶段通过、200% 仅往返自洽；判据3 通过。"
    ),
    "criteria": {
        "clickAttribution": {
            "status": "inconclusive-blocked",
            "rawPass": v["criteria"]["clickAttribution"]["pass"],
            "reason": (
                "dpr1 两轮：SendInput 注入成功但前台为 AzurPromilia(pid 48628)/Wuwa Tappo(pid 23612)，"
                "SetForegroundWindow err 5、AttachThreadInput 失败，DOM 0；侧栏对照点击同样 0，"
                "无法区分『子窗吃 hit-test』与『整窗被遮挡』。dpr2-r1 部分事件到 DOM 但被开始菜单/"
                "移动设备面板污染且对照点击误记 video-area；dpr2-r2 Space 未达。两轮不一致。"
            ),
            "staticRootCause": (
                "daemon 子窗 exstyle=0，WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS；WndProc 仅 "
                "WM_MOUSEACTIVATE→MA_NOACTIVATE，无 WM_NCHITTEST，DefWindowProc 返回 HTCLIENT，"
                "鼠标被子窗捕获，Electron web 层收不到 pointerdown。预期补丁：WM_NCHITTEST→HTTRANSPARENT。"
            ),
            "patchApplied": False,
        },
        "geometry": {
            "status": "partial-pass",
            "rawPass": v["criteria"]["geometry"]["pass"],
            "dpr1": "PASS：两轮各 8 样本，host CSS / dpr / round(CSS×dpr) / GetWindowRect 四分量 diff 全 0，透明/不透明两态相等。",
            "dpr2": (
                "往返自洽但绝对落屏未验证：force-device-scale-factor=2 模拟；CSS 视口塌陷 800×500，"
                "host CSS 1036 溢出，子窗物理宽高(如 2072×1312)超出 1600×1000 物理屏；"
                "childInHostClient 与期望 diff 全 0 仅为同口径自洽。"
            ),
            "seam": "edgeGapPx 四向全 0（相对口径）；stripColors 被游戏/菜单背景污染，不能判定是否需要 bleed 或 1px 内框+圆角补片。",
        },
        "cleanup": {
            "status": "pass",
            "rawPass": v["criteria"]["cleanup"]["pass"],
            "detail": "四轮 childDestroyed=true、daemonAlive=false、residualPython=0；跑前/跑后 python.exe=0、pythonw.exe=0。",
        },
    },
    "daemonSha256": {
        "before": v["daemonPatch"]["sha256Before"],
        "now": sha_now,
        "unchanged": sha_now == v["daemonPatch"]["sha256Before"],
    },
    "baselineUnittest": "13 tests OK（22.255s，daemon 未改状态下基线；补丁后回归结果待干净桌面复测回填）",
    "openDecisions": [
        "是否授权关闭/最小化两个全屏干扰游戏及开始菜单/面板后做干净 c1 复测",
        "200% 为 scale-factor 模拟且视口塌陷，是否接受当前证据强度或需真实 200% 系统缩放另跑",
        "接缝是否需要 bleed / 1px 内框 + 圆角补片，待干净接缝特写",
        "HTTRANSPARENT 补丁会使子窗自身收不到鼠标，mpv 悬浮控制取舍需产品拍板",
    ],
}

with open(LOG, "w", encoding="utf-8") as f:
    json.dump(v, f, ensure_ascii=False, indent=2)

print("sha_now:", sha_now)
print("unchanged:", sha_now == v["daemonPatch"]["sha256Before"])
print("review.overall:", v["review"]["overall"])
