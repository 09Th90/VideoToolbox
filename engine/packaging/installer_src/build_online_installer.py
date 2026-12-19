# -*- coding: utf-8 -*-
# @version 4.24.0
"""构建「视频工具箱」Qt Installer Framework 在线安装器。

流程（对应在线安装架构）：
  1. 把各组件文件暂存到 build/ifw_packages/<组件>/data（优先硬链接，秒级完成）
  2. repogen 打包 data 为 7z 组件仓库 installer_repository/（含 Updates.xml 校验和）
  3. binarycreator --online-only 生成只含向导、不含组件数据的在线安装器 exe

v1.11.0 说明：LLM 拆为两条独立通道、新增全局 ASR 配置、字幕校准新增 Agent 级
  AI 校准（src/calib_ai_agent.py），均为自研源码，由「主程序」组件随 exe 一并
  分发；分发方式与文件清单不变（在线形态仍不含 tools/python 运行时）。
v1.10.4 说明：界面与设置整合（导航宽度自适应、导航底部统一「设置」页、
  跨屏拖拽修正、字幕引擎界面后台预热），改动均在主程序内，分发方式不变。
v1.10.3 说明：字幕引擎已内嵌进主程序 exe（videocaptioner 及其资源打进
  dist/视频工具箱.exe），在线安装器只分发 exe + 校准脚本 + 源码/文档，
  「字幕处理」页开箱可用，不再依赖 tools/python 运行时。
  docs/ 下的 VideoCaptioner 许可全文与组件来源声明仍随组件分发，以尽合规义务。

用法：
  python packaging/installer_src/build_online_installer.py
  python packaging/installer_src/build_online_installer.py --repo-url http://192.168.1.10:8123/
  python packaging/installer_src/build_online_installer.py --force-copy   # 不用硬链接
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

#: 脚本位于 <仓库根>/packaging/installer_src/，仓库根再上一级
ROOT = Path(__file__).resolve().parent.parent.parent
#: ⚠ 本脚本所在的 installer_src 目录。2026-10-08 文件功能分类后它从仓库根搬进了
#:   packaging\，**不能再写死 `ROOT / "installer_src"`**（那条路径已不存在，
#:   报 WinError 3 找不到 ...\installer_src\packages\...\meta）。
HERE = Path(__file__).resolve().parent
IFW_BIN = ROOT / ".buildvenv/qtifw/Tools/QtInstallerFramework/4.7/bin"
STAGE = ROOT / "build/ifw_packages"
REPO = ROOT / "installer_repository"
CONFIG_OUT = ROOT / "build/ifw_config"
INSTALLER_OUT = ROOT / "installer"

APP_VERSION = "3.4.0"
EXCLUDES = {"__pycache__", "*.pyc", "*.pyo"}

# 组件 -> 文件来源映射：(源路径, data 内相对位置)
# 说明：仅打包自研内容。Python/Chromium/ffmpeg/yt-dlp/Whisper 等开源组件
# 一律不参与安装包构建，由 tools/download_open_source_deps.py 运行时从网上拉取。
#
# ⚠️ v1.14.1 安全整改：以下内容**严禁**进入发布包（曾随 tools.7z 泄漏到公网
#    gh-pages）——
#      · github_proxy.yaml（含代理节点 uuid/password/secret）
#      · tools\mihomo\（config.yaml/runtime.yaml 均含节点凭据，runtime.yaml
#        与 cache.db 还是运行期生成物，staging 时会被一并硬链接进来）
COMPONENTS = {
    "com.videotoolbox.base": [
        # onedir（2026-10-23）：只收 exe + _internal，避免 test data/logs 进包。
        ("dist/视频工具箱/视频工具箱.exe", "视频工具箱.exe"),
        ("dist/视频工具箱/_internal", "_internal"),
        ("subtitle_calib_merged.py", "subtitle_calib_merged.py"),
        ("src", "src"),
        ("docs", "docs"),
        ("tools/ai_client.py", "tools/ai_client.py"),
        ("tools/credential_store.py", "tools/credential_store.py"),
        ("tools/download_open_source_deps.py", "tools/download_open_source_deps.py"),
        # v3.1.4 补漏：与 iss / 在线 PACKAGES 三处同步（Jev 动态加载客户端）。
        ("tools/decision_client.py", "tools/decision_client.py"),
    ],
}


def reset_dir(p: Path, trash_root: Path) -> None:
    """清空目录。中文路径下 rmtree 可能被安全删除钩子拦截（误报），
    此时退化为「整体移走」，保证 staging 目录是全新状态。"""
    if not p.exists():
        return
    try:
        shutil.rmtree(p)
        return
    except Exception as e:  # 例如 SAFE_DELETE_FAIL_CLOSED / trash-failed
        print(f"   [warn] 删除 {p.name} 失败（{e}），改用移走方式")
    try:
        trash_root.mkdir(parents=True, exist_ok=True)
        dst = trash_root / f"{p.name}_{time.strftime('%Y%m%d_%H%M%S')}"
        shutil.move(str(p), str(dst))
        print(f"   已移走 -> {dst}")
    except Exception as e:
        print(f"   [warn] 移走也失败：{e}")


def stage_one(src: Path, dest: Path, force_copy: bool) -> int:
    """把 src 暂存到 dest，返回复制的文件数。目录做排除过滤，文件优先硬链接。"""
    if src.is_file():
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            return 0
        link_or_copy(src, dest, force_copy)
        return 1
    n = 0
    for cur, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in EXCLUDES]
        rel = Path(cur).relative_to(src)
        (dest / rel).mkdir(parents=True, exist_ok=True)
        for f in files:
            if f.endswith((".pyc", ".pyo")):
                continue
            s, d = Path(cur) / f, dest / rel / f
            if not d.exists():
                link_or_copy(s, d, force_copy)
                n += 1
    return n


def link_or_copy(s: Path, d: Path, force_copy: bool):
    if not force_copy:
        try:
            os.link(s, d)
            return
        except OSError:
            pass
    shutil.copy2(s, d)


def verify_embedded_sources(exe: Path, expect_first: str) -> None:
    """生成后自检：扫描 exe 明文里的 <Url> 序列，确认主源与配置一致。

    历史事故（v1.15.8 在线包，2026-09-27）：生成时用了
    `--repo-url http://127.0.0.1:8123/`，它会把 config.xml 的**第一个** <Url>
    （官方源）原地顶掉，而 <DisplayName> 仍是「官方源（GitHub Pages · 海外）」，
    外观完全看不出异常。发布后用户端 Welcome 页直接报
    `Cannot retrieve remote tree.`——因为 8123 端口根本没有服务。
    此后每次生成都强制自检，主源不是官方源就显式告警。
    """
    blob = exe.read_bytes()
    found = [u.decode("utf-8", "replace").strip()
             for u in re.findall(rb"<Url>([^<]*)</Url>", blob)]
    if not found:
        print("   [warn] exe 内未解析到 <Url>（可能被压缩存储），跳过主源自检")
        return
    print("   exe 内嵌仓库源（顺序 = 下载优先级）：")
    for u in found:
        print(f"      {u}")
    if expect_first and found[0] != expect_first:
        sys.exit(f"自检失败：exe 主源为 {found[0]!r}，与 config 预期 "
                 f"{expect_first!r} 不一致，请检查是否误用了 --repo-url")
    if ("github.io" not in found[0]
            and "releases/download/repo-latest" not in found[0]):
        print("   [warn] 主源既不是 GitHub Release repo-latest 通道也不是 "
              "GitHub Pages——仅调试/局域网部署才应如此，发布前请去掉 "
              "--repo-url 重新生成！")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-url", help="重写主源（config.xml 里第一个 <Url>，局域网/自建源部署用）")
    ap.add_argument("--mirror-url", action="append", default=[], metavar="URL",
                    help="追加一个加速镜像源（可重复）。默认写成 Enabled=0，用户可在"
                         "安装器「设置」页取消官方源后勾选它；下载时 IFW 按源顺序取第一个可用的")
    ap.add_argument("--mirror-enabled", action="store_true",
                    help="让 --mirror-url 追加的镜像默认启用（仍排在官方源之后）")
    ap.add_argument("--force-copy", action="store_true", help="禁用硬链接，使用真实复制")
    ap.add_argument("--compression", type=int, default=0, choices=[0, 1, 3, 5, 7, 9],
                    help="repogen 7z 压缩级别（0 不压缩/存储 / 1 快 / 9 小，默认 0）")
    ap.add_argument("--skip-staging", action="store_true", help="跳过组件暂存")
    ap.add_argument("--skip-repo", action="store_true", help="跳过 repogen（仓库已存在时用）")
    ap.add_argument("--skip-installer", action="store_true", help="跳过 binarycreator")
    args = ap.parse_args()

    if not IFW_BIN.exists():
        sys.exit("未找到 IFW 工具链，先执行: aqt install-tool windows desktop "
                 "tools_ifw qt.tools.ifw.47 --outputdir .buildvenv/qtifw "
                 "-b https://mirrors.aliyun.com/qt/")

    # 1. 暂存组件数据 + meta
    if not args.skip_staging:
        print("== 暂存组件数据 ==")
        for comp, items in COMPONENTS.items():
            trash_root = ROOT / "build/ifw_trash"
            data_dir = STAGE / comp / "data"
            reset_dir(data_dir, trash_root)
            n = sum(stage_one(ROOT / s, data_dir / d, args.force_copy) for s, d in items)
            meta_src = HERE / "packages" / comp / "meta"
            meta_dst = STAGE / comp / "meta"
            reset_dir(meta_dst, trash_root)
            if not meta_dst.exists():
                shutil.copytree(meta_src, meta_dst)
            size = sum(f.stat().st_size for f in data_dir.rglob("*") if f.is_file())
            print(f"  {comp}: {n} 项, {size / 1048576:.0f}MB")

    # 2. 仓库地址写进 config 副本（源文件保持默认；多源顺序 = 下载优先级）
    CONFIG_OUT.mkdir(parents=True, exist_ok=True)
    cfg = (HERE / "config/config.xml").read_text(encoding="utf-8")
    if args.repo_url:
        # 只替换第一个 <Url>（主源），其余镜像源不动
        cfg = re.sub(r"<Url>[^<]*</Url>", f"<Url>{args.repo_url}</Url>", cfg, count=1)
    for i, mirror in enumerate(args.mirror_url, 1):
        url = mirror.strip()
        if url and not url.endswith("/"):
            url += "/"
        item = ("        <Repository>\n"
                f"            <Url>{url}</Url>\n"
                f"            <Enabled>{1 if args.mirror_enabled else 0}</Enabled>\n"
                f"            <DisplayName>加速镜像 {i}</DisplayName>\n"
                "        </Repository>\n")
        if "    </RemoteRepositories>" not in cfg:
            sys.exit("config.xml 结构异常：找不到 </RemoteRepositories>")
        cfg = cfg.replace("    </RemoteRepositories>", item + "    </RemoteRepositories>", 1)
    config_xml = CONFIG_OUT / "config.xml"
    config_xml.write_text(cfg, encoding="utf-8")

    srcs = re.findall(r"<Url>([^<]*)</Url>", cfg)
    print("== 组件仓库源（顺序 = 下载优先级，后面的是备用）==")
    for s in srcs:
        print(f"   {s}")

    # 3. repogen 生成在线仓库
    if args.skip_repo:
        print("== 跳过 repogen ==")
    else:
        print("== repogen 生成组件仓库（大组件压缩需要几分钟）==")
        REPO.mkdir(exist_ok=True)
        r = subprocess.run([str(IFW_BIN / "repogen.exe"), "-r", "--unite-metadata",
                            "--ac", str(args.compression), "--af", "7z",
                            "-p", str(STAGE), str(REPO)],
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace")
        print((r.stdout or "")[-3000:], (r.stderr or "")[-2000:] if r.returncode else "")
        if r.returncode:
            sys.exit("repogen 失败")
        if not (REPO / "Updates.xml").exists():
            sys.exit("Updates.xml 未生成")

    if args.skip_installer:
        return

    # 4. binarycreator 生成在线安装器（--online-only：组件全部走仓库下载）
    print("== binarycreator 生成在线安装器 ==")
    INSTALLER_OUT.mkdir(exist_ok=True)
    out = INSTALLER_OUT / f"视频工具箱_在线安装_v{APP_VERSION}.exe"
    r = subprocess.run([str(IFW_BIN / "binarycreator.exe"), "--online-only",
                        "-p", str(STAGE),
                        "-c", str(config_xml), str(out)],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace")
    print((r.stdout or "")[-2000:], (r.stderr or "")[-2000:])
    if r.returncode or not out.exists():
        sys.exit("binarycreator 失败")
    print(f"完成: {out} ({out.stat().st_size / 1048576:.1f}MB)")
    verify_embedded_sources(out, srcs[0] if srcs else "")
    print(f"仓库: {REPO.resolve()}  "
          f"（python packaging/installer_src/repo_server.py 启动镜像）")


if __name__ == "__main__":
    main()
