# -*- coding: utf-8 -*-
"""下载依赖引导（yt-dlp / ffmpeg / deno / libmpv，首次运行自动落 tools\\）。

P2：依赖下载优先走 Range 分段（core.download.segment），失败回退 urllib 单流。
公开函数签名保持不变；VT_DEPS_SEGMENTED=0 可强制回退旧单流。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlparse

from core.shared.paths import (
    DENO_MIRROR_URL, DENO_PATH, DENO_URL,
    FFMPEG_PATH, FFMPEG_ZIP_URL, FFPROBE_PATH,
    TOOLS_DIR, YTDLP_PATH, YTDLP_URL,
)
from core.shared.proc import _BOOTSTRAP_LOCK
from core.shared.proxy import ensure_builtin_proxy, ytdlp_proxy_args
from core.shared.runtime import vc_bundled_resource_dir

#: 仅使用已验证可用、可配置的 GitHub 前缀镜像；不随机抓公共反代。
#: ghfast 在 2026-11-30 实测可用；gh-proxy 保留为第二候选。
_GITHUB_MIRRORS = ("https://ghfast.top/", "https://gh-proxy.com/")
_GITHUB_HOSTS = frozenset({
    "github.com", "codeload.github.com", "objects.githubusercontent.com",
    "raw.githubusercontent.com", "release-assets.githubusercontent.com",
})
#: no-Lua 构建（2026-11-20）：带 LuaJIT 的旧 DLL 在嵌入式场景会以 SEH
#: 0xE24C4A02 逃逸致崩（jaseg/python-mpv#305），换 -Dlua=disabled 构建。
#: 旧 SHA 6f059354…（deps-mpv-lgpl-20260914）保留可回滚。
_MPV_DLL_SHA256 = "8ccd4ce4382a3e46de1185fac60905ee7b099be47919e57c3a0062730a35236c"
_MIN_YTDLP_SIZE = 1 << 20
_MIN_DENO_SIZE = 1 << 20
_MIN_FFMPEG_SIZE = 1 << 20
_YTDLP_SUMS_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS"

# ---------------------------------------------------------------------------
# 实时字幕 I7 可选依赖（soundcard / CrispASR + Index-Echo）
# ---------------------------------------------------------------------------
#: 补装锁：同一时刻只允许一个补装任务改内嵌 Python / tools 目录。
_LIVE_INSTALL_LOCK = threading.Lock()

CRISPASR_VERSION = "0.8.55"
CRISPASR_URL = ("https://github.com/CrispStrobe/CrispASR/releases/download/"
                "v%s/crispasr-windows-x86_64-cpu.zip" % CRISPASR_VERSION)
#: 标准 CPU 构建；老 CPU 若 --version 直接失败，再试 cpu-legacy。
CRISPASR_SHA256 = "f3b9643b7874e66cd366cda81d37d101677f18ab6e3a3255ff65dae19a439740"
CRISPASR_SIZE = 9_702_256
CRISPASR_LEGACY_URL = ("https://github.com/CrispStrobe/CrispASR/releases/download/"
                       "v%s/crispasr-windows-x86_64-cpu-legacy.zip" % CRISPASR_VERSION)
CRISPASR_LEGACY_SHA256 = "38da2792bb8afd36b7b0eea568bd33f36c42ee3d2736ff0334e06c36316d4527"
#: CrispASR 运行时 MIT、Index-Echo 模型 Apache-2.0；随包分发允许，保留 NOTICE。
CRISPASR_DISTRIBUTION_ALLOWED = True
CRISPASR_LICENSE = "CrispASR runtime: MIT; Index-Echo model: Apache-2.0"

#: 模型来源；HuggingFace 直连在部分网络不可用，hf-mirror 作为首选镜像。
_INDEX_ECHO_REPO = "https://huggingface.co/cstr/index-echo-2b-GGUF/resolve/main"
_INDEX_ECHO_MIRROR = "https://hf-mirror.com/cstr/index-echo-2b-GGUF/resolve/main"
INDEX_ECHO_FILES = (
    {
        "name": "index-echo-2b-q8_0.gguf",
        "size": 702_951_040,
        "sha256": "c1d0d99086204c8640452666ca854f0140261c9654c47ace4e9eee4a72e7e06a",
        "url": _INDEX_ECHO_REPO + "/index-echo-2b-q8_0.gguf",
        "mirror": _INDEX_ECHO_MIRROR + "/index-echo-2b-q8_0.gguf",
    },
    {
        "name": "index-echo-2b-decoder-q8_0.gguf",
        "size": 2_012_012_256,
        "sha256": "4c18f70d402600f74fce568ebe7fddff9d3d14ba3b97c19c59e79b11636c3ce1",
        "url": _INDEX_ECHO_REPO + "/index-echo-2b-decoder-q8_0.gguf",
        "mirror": _INDEX_ECHO_MIRROR + "/index-echo-2b-decoder-q8_0.gguf",
    },
)
_INDEX_ECHO_TOTAL = sum(int(f["size"]) for f in INDEX_ECHO_FILES)
_LIVE_PACKAGE_BYTES = CRISPASR_SIZE + _INDEX_ECHO_TOTAL


def _log(message: str, log=None) -> None:
    if log is not None:
        try:
            log(message)
            return
        except Exception:
            pass
    print(message)


def _sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _verify(path, *, expected_size=None, expected_sha256="") -> None:
    actual = os.path.getsize(path)
    if expected_size is not None and actual != expected_size:
        raise RuntimeError("大小不一致：%s/%s" % (actual, expected_size))
    if expected_sha256 and _sha256_file(path).lower() != expected_sha256.lower():
        raise RuntimeError("SHA256 不一致")


def _githubMirrors(url: str) -> tuple[str, ...]:
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        return ()
    if host not in _GITHUB_HOSTS:
        return ()
    return tuple(prefix + url for prefix in _GITHUB_MIRRORS)


def _proxyMap():
    args = ytdlp_proxy_args()
    if not args:
        return None
    url = args[1] if len(args) > 1 else ""
    if not url:
        return None
    return {"http": url, "https": url}


def _fetch_text(url: str, timeout=10, log=None) -> str:
    """取小型文本（校验清单）；直连/镜像尝试，不用 Cookie。"""
    candidates = (*_githubMirrors(url), url)
    headers = {"User-Agent": "VideoToolbox/2.7.0"}
    for candidate in dict.fromkeys(candidates):
        try:
            request = urllib.request.Request(candidate, headers=headers)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read(1 << 20).decode("utf-8", errors="ignore")
        except Exception as e:  # noqa: BLE001
            _log("[setup] 取校验清单失败（%s）: %s" % (candidate, e), log)
    return ""


def _fetch_ytdlp_sha256(log=None) -> str:
    text = _fetch_text(_YTDLP_SUMS_URL, log=log)
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[-1].rstrip("*").lower() == "yt-dlp.exe":
            value = parts[0].strip().lower()
            if len(value) == 64:
                return value
    return ""


def _download_single(url, dest, label, *, expected_size=None, expected_sha256="",
                     timeout=180, proxy="", log=None) -> None:
    """旧 urllib 单流回退：先写 .part，校验后原子替换。"""
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "VideoToolbox/2.7.0"})
        opener = (urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
            if proxy else urllib.request)
        open_url = opener.open if proxy else urllib.request.urlopen
        with open_url(request, timeout=timeout) as response, open(tmp, "wb") as out:
            declared = response.headers.get("Content-Length")
            shutil.copyfileobj(response, out)
        if declared:
            try:
                if tmp.stat().st_size != int(declared):
                    raise RuntimeError("连接提前结束：%s/%s" % (tmp.stat().st_size, declared))
            except ValueError:
                pass
        _verify(tmp, expected_size=expected_size, expected_sha256=expected_sha256)
        os.replace(tmp, dest)
    finally:
        try:
            if tmp.is_file():
                tmp.unlink()
        except OSError:
            pass


def _download(url, dest, label, use_proxy=True, *, expected_size=None,
              expected_sha256="", mirrors=(), connections=4, progress=None, log=None):
    """分段优先、单流回退；最终路径只在校验通过后替换。"""
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    _log("[setup] 正在下载 %s ..." % label, log)
    candidates = list(dict.fromkeys(
        [url, *[m for m in mirrors if m], *_githubMirrors(url)]
    ))
    expected_sha256 = (expected_sha256 or "").strip().lower()

    def segmented(proxy_map=None, tag=""):
        try:
            from core.download.segment import DownloadRequest, download_file
        except Exception as e:  # noqa: BLE001
            _log("[setup] 分段下载不可用（%s），回退单流" % e, log)
            return False
        try:
            result = download_file(DownloadRequest(
                url=url,
                dest=dest,
                mirrors=tuple(m for m in candidates if m != url),
                expected_size=expected_size,
                expected_sha256=expected_sha256,
                connections=max(1, int(connections)),
                proxies=proxy_map,
                overwrite=True,
            ), progress=progress, log=lambda m: _log(m, log))
        except Exception as e:  # noqa: BLE001
            _log("[setup] 分段下载异常（%s）: %s" % (tag or "direct", e), log)
            return False
        if result.ok:
            _log("[setup] %s 下载完成（分段 %s 个 Range）" % (label, result.ranges), log)
            return True
        _log("[setup] 分段下载失败（%s）: %s" % (tag or "direct", result.error), log)
        return False

    is_http = urlparse(url).scheme.lower() in ("http", "https")
    if is_http and os.environ.get("VT_DEPS_SEGMENTED", "1") != "0" and segmented():
        return
    if is_http and use_proxy and os.environ.get("VT_DEPS_SEGMENTED", "1") != "0":
        proxy_map = _proxyMap()
        if proxy_map and segmented(proxy_map, "proxy"):
            return

    errors = []
    for candidate in candidates:
        try:
            _download_single(candidate, dest, label,
                             expected_size=expected_size,
                             expected_sha256=expected_sha256, log=log)
            _log("[setup] %s 下载完成（单流）" % label, log)
            return
        except Exception as e:  # noqa: BLE001
            errors.append("%s: %s" % (candidate, e))
            _log("[setup] 单流下载失败（%s）: %s" % (candidate, e), log)

    if use_proxy:
        _pa = ytdlp_proxy_args()
        proxy = _pa[1] if _pa and len(_pa) > 1 else ""
        if proxy:
            for candidate in candidates:
                try:
                    _download_single(candidate, dest, label,
                                     expected_size=expected_size,
                                     expected_sha256=expected_sha256,
                                     proxy=proxy, log=log)
                    _log("[setup] %s 下载完成（代理单流）" % label, log)
                    return
                except Exception as e:  # noqa: BLE001
                    errors.append("%s (proxy): %s" % (candidate, e))
                    _log("[setup] 代理下载失败（%s）: %s" % (candidate, e), log)
    raise RuntimeError("下载失败：%s；%s" % (label, " | ".join(errors[-3:])))


def _ensure_deno(log=None):
    """yt-dlp 提取 YouTube 需要 JS 运行时 deno；缺失时自动下载到 tools\\deno.exe。"""
    if os.path.isfile(DENO_PATH) and os.path.getsize(DENO_PATH) >= _MIN_DENO_SIZE:
        return True
    os.makedirs(TOOLS_DIR, exist_ok=True)
    zip_path = os.path.join(TOOLS_DIR, "deno.zip")
    try:
        _download(DENO_URL, zip_path, "deno",
                  mirrors=tuple(dict.fromkeys((DENO_MIRROR_URL, *_githubMirrors(DENO_URL)))),
                  log=log)
        with zipfile.ZipFile(zip_path) as z:
            bad = z.testzip()
            if bad:
                raise RuntimeError("deno zip 损坏: %s" % bad)
            with z.open("deno.exe") as src:
                tmp = DENO_PATH + ".part"
                with open(tmp, "wb") as dst:
                    shutil.copyfileobj(src, dst)
                os.replace(tmp, DENO_PATH)
        _log("[setup] deno 就绪: %s" % DENO_PATH, log)
        return True
    except Exception as e:  # noqa: BLE001
        _log("[setup] deno 下载失败: %s" % e, log)
        _log("[setup] 可手动下载 deno-x86_64-pc-windows-msvc.zip 解压出 deno.exe 放到 "
             "%s 目录" % TOOLS_DIR, log)
        return False
    finally:
        try:
            if os.path.isfile(zip_path):
                os.remove(zip_path)
        except OSError:
            pass


def ensure_ytdlp():
    with _BOOTSTRAP_LOCK:
        if os.path.isfile(YTDLP_PATH) and os.path.getsize(YTDLP_PATH) >= _MIN_YTDLP_SIZE:
            _ensure_deno()
            return YTDLP_PATH
        os.makedirs(TOOLS_DIR, exist_ok=True)
        sha = _fetch_ytdlp_sha256()
        _download(YTDLP_URL, YTDLP_PATH, "yt-dlp",
                  expected_sha256=sha,
                  mirrors=_githubMirrors(YTDLP_URL))
        return YTDLP_PATH


def ensure_ffmpeg(allow_download=True):
    """返回 (ffmpeg, ffprobe) 路径；优先 tools 目录，其次环境变量与系统 PATH。

    allow_download=True（默认，兼容既有调用方）：都找不到时联网下载。
    allow_download=False：纯本地查找，找不到立即抛 RuntimeError，绝不联网下载
    （编辑页波形提取等交互功能使用，避免用户打开面板即被触发 170MB 外网下载）。
    """
    env_ff = os.environ.get("VT_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH")
    env_fp = os.environ.get("FFPROBE_PATH")
    if (os.path.isfile(FFMPEG_PATH) and os.path.getsize(FFMPEG_PATH) >= _MIN_FFMPEG_SIZE
            and os.path.isfile(FFPROBE_PATH) and os.path.getsize(FFPROBE_PATH) >= _MIN_FFMPEG_SIZE):
        return FFMPEG_PATH, FFPROBE_PATH
    if env_ff and os.path.isfile(env_ff) and os.path.getsize(env_ff) > 0:
        # ffprobe 与 ffmpeg 同目录同名前缀时优先采用
        cand_fp = os.path.join(os.path.dirname(env_ff), "ffprobe.exe")
        if env_fp and os.path.isfile(env_fp):
            return env_ff, env_fp
        if os.path.isfile(cand_fp):
            return env_ff, cand_fp
    with _BOOTSTRAP_LOCK:
        if (os.path.isfile(FFMPEG_PATH) and os.path.getsize(FFMPEG_PATH) >= _MIN_FFMPEG_SIZE
                and os.path.isfile(FFPROBE_PATH) and os.path.getsize(FFPROBE_PATH) >= _MIN_FFMPEG_SIZE):
            return FFMPEG_PATH, FFPROBE_PATH
        sys_ff = shutil.which("ffmpeg")
        sys_fp = shutil.which("ffprobe")
        if sys_ff and sys_fp:
            return sys_ff, sys_fp
        if not allow_download:
            raise RuntimeError(
                "未找到本机 ffmpeg/ffprobe（已查随包 tools、VT_FFMPEG_PATH、PATH；"
                "离线模式不会自动从外网下载），请检查程序组件是否完整。"
            )
        os.makedirs(TOOLS_DIR, exist_ok=True)
        zip_path = os.path.join(TOOLS_DIR, "ffmpeg.zip")
        try:
            _download(FFMPEG_ZIP_URL, zip_path, "ffmpeg（约 170MB，仅首次）",
                      mirrors=_githubMirrors(FFMPEG_ZIP_URL))
            with zipfile.ZipFile(zip_path) as z:
                bad = z.testzip()
                if bad:
                    raise RuntimeError("ffmpeg zip 损坏: %s" % bad)
                found = {"ffmpeg.exe": False, "ffprobe.exe": False}
                for name in z.namelist():
                    low = name.replace("\\", "/").lower()
                    if low.endswith("/bin/ffmpeg.exe") or low.endswith("/bin/ffprobe.exe"):
                        base = os.path.basename(name)
                        target = FFMPEG_PATH if base.lower() == "ffmpeg.exe" else FFPROBE_PATH
                        tmp = target + ".part"
                        with z.open(name) as src, open(tmp, "wb") as dst:
                            shutil.copyfileobj(src, dst)
                        os.replace(tmp, target)
                        found[base.lower()] = True
            if not all(found.values()):
                raise RuntimeError("ffmpeg zip 缺少 ffmpeg.exe/ffprobe.exe")
        finally:
            try:
                if os.path.isfile(zip_path):
                    os.remove(zip_path)
            except OSError:
                pass
        return FFMPEG_PATH, FFPROBE_PATH


MPV_DLL_URL = ("https://github.com/09Th90/VideoToolbox/releases/download/"
               "deps-mpv-nolua-20261120/libmpv-2.zip")


def ensure_mpv_dll(mpv_dir):
    """确保 <mpv_dir>\\libmpv-2.dll 就位；缺失时从自有 release 下载解压。

    返回 (True, "") 或 (False, 错误说明)。P2：分段下载 + 镜像候选 + DLL SHA256 校验。
    """
    dll = os.path.join(mpv_dir, "libmpv-2.dll")
    if os.path.isfile(dll) and os.path.getsize(dll) > 10 * 1024 * 1024:
        try:
            if _sha256_file(dll).lower() == _MPV_DLL_SHA256:
                return True, ""
        except OSError:
            pass
    os.makedirs(mpv_dir, exist_ok=True)
    zpath = os.path.join(TOOLS_DIR, "_libmpv.zip")
    try:
        _download(MPV_DLL_URL, zpath, "libmpv 播放组件（约 40MB，仅首次）",
                  mirrors=_githubMirrors(MPV_DLL_URL))
        with zipfile.ZipFile(zpath) as z:
            bad = z.testzip()
            if bad:
                raise RuntimeError("libmpv zip 损坏: %s" % bad)
            name = next(n for n in z.namelist()
                        if n.replace("\\", "/").lower().endswith("libmpv-2.dll"))
            tmp = dll + ".part"
            with z.open(name) as src, open(tmp, "wb") as dst:
                shutil.copyfileobj(src, dst)
        actual = _sha256_file(tmp)
        if actual.lower() != _MPV_DLL_SHA256:
            raise RuntimeError("libmpv SHA256 不一致：%s" % actual)
        os.replace(tmp, dll)
        return True, ""
    except Exception as e:  # noqa: BLE001
        try:
            if os.path.isfile(dll + ".part"):
                os.remove(dll + ".part")
        except OSError:
            pass
        return False, ("下载/解压 libmpv-2.dll 失败：%s\n"
                       "可到发布页手动下载 %s 解压到 %s"
                       % (e, MPV_DLL_URL, mpv_dir))
    finally:
        try:
            if os.path.isfile(zpath):
                os.remove(zpath)
        except OSError:
            pass


def _emit_progress(progress, **payload) -> None:
    """进度回调兼容两种形态：dict（I7 新链路）或纯文本（旧调用）。"""
    if progress is None:
        return
    payload.setdefault("message", "")
    try:
        progress(payload)
    except TypeError:
        try:
            progress(str(payload.get("message") or ""))
        except Exception:  # noqa: BLE001
            pass
    except Exception:  # noqa: BLE001 - 进度永远不能打断补装
        pass


def _python_exe(python_exe: str | None = None) -> str:
    """补装目标解释器：显式 > VT_PYTHON_EXE > 内嵌 Python > 当前解释器。"""
    if python_exe:
        return os.path.abspath(str(python_exe))
    env = (os.environ.get("VT_PYTHON_EXE") or "").strip().strip('"')
    if env and os.path.isfile(env):
        return os.path.abspath(env)
    embedded = os.path.join(TOOLS_DIR, "python", "python.exe")
    if os.path.isfile(embedded):
        return os.path.abspath(embedded)
    return os.path.abspath(sys.executable)


def _run_command(cmd, *, timeout=1800, log=None, progress=None,
                 stage="", label="") -> tuple[int, str]:
    """跑子进程并逐行回传进度；返回 (returncode, 末尾输出)。"""
    env = dict(os.environ)
    env.setdefault("PYTHONIOENCODING", "utf-8")
    env.setdefault("PYTHONUTF8", "1")
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    _emit_progress(progress, component="capture", stage=stage,
                   percent=1, message=(label or "准备执行") + "…")
    proc = subprocess.Popen(
        [str(x) for x in cmd], stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, encoding="utf-8",
        errors="replace", cwd=str(TOOLS_DIR), env=env,
        creationflags=flags)
    tail: list[str] = []
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            text = line.rstrip()
            if not text:
                continue
            tail.append(text)
            tail[:] = tail[-40:]
            _log("[setup] " + text, log)
            if progress is not None:
                _emit_progress(progress, component="capture", stage=stage,
                               percent=1, message=(label + "：" + text)[:300])
        rc = proc.wait(timeout=max(1, int(timeout)))
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            pass
        rc = -1
        tail.append("命令超时（%ss）" % timeout)
    finally:
        try:
            if proc.stdout is not None:
                proc.stdout.close()
        except OSError:
            pass
    return rc, "\n".join(tail)


def _python_import_ok(python_exe: str, module: str, timeout=30) -> tuple[bool, str]:
    flags = 0x08000000 if os.name == "nt" else 0
    try:
        proc = subprocess.run(
            [python_exe, "-I", "-c", "import %s" % module],
            capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=timeout, creationflags=flags)
    except Exception as e:  # noqa: BLE001
        return False, "%s: %s" % (type(e).__name__, e)
    if proc.returncode == 0:
        return True, ""
    text = (proc.stderr or proc.stdout or "").strip()
    return False, text[-600:]


def _soundcard_version(python_exe: str) -> tuple[bool, str, str]:
    """返回 (ok, version, error)；同进程优先，临时解释器走子进程。"""
    same = os.path.normcase(os.path.abspath(python_exe)) == \
        os.path.normcase(os.path.abspath(sys.executable))
    if same:
        try:
            import importlib.metadata as md
            import soundcard  # noqa: F401
            try:
                return True, md.version("soundcard"), ""
            except Exception:  # noqa: BLE001
                return True, "", ""
        except Exception as e:  # noqa: BLE001
            return False, "", "%s: %s" % (type(e).__name__, e)
    code = ("import importlib.metadata as m, soundcard; "
            "print(m.version('soundcard'))")
    flags = 0x08000000 if os.name == "nt" else 0
    try:
        proc = subprocess.run(
            [python_exe, "-I", "-c", code], capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=30,
            creationflags=flags)
    except Exception as e:  # noqa: BLE001
        return False, "", "%s: %s" % (type(e).__name__, e)
    if proc.returncode == 0:
        text = (proc.stdout or "").strip()
        version = text.splitlines()[-1] if text else ""
        return True, version, ""
    return False, "", ((proc.stderr or proc.stdout or "").strip()[-600:])


def soundcard_status(python_exe: str | None = None) -> dict:
    py = _python_exe(python_exe)
    ok, version, error = _soundcard_version(py)
    return {"ok": bool(ok), "python": py, "module": "soundcard",
            "version": version, "error": error or None}


def _pip_install(python_exe: str, package: str, *, progress=None,
                 log=None) -> tuple[bool, str]:
    """pip 安装单个包；默认 index 失败时回退清华镜像。"""
    base = [python_exe, "-m", "pip", "install", "--disable-pip-version-check",
            "--no-input", "--progress-bar", "off", "--upgrade"]
    attempts: list[list[str]] = []
    env_index = (os.environ.get("VT_PIP_INDEX_URL") or "").strip()
    if env_index:
        attempts.append(base + ["--index-url", env_index, package])
    attempts.append(base + [package])
    if not env_index:
        attempts.append(base + ["--index-url",
                                "https://pypi.tuna.tsinghua.edu.cn/simple",
                                package])

    # 内嵌 Python 通常带 pip；极端裁剪包先 ensurepip。
    rc, _ = _run_command([python_exe, "-m", "pip", "--version"],
                         timeout=60, log=log, progress=progress,
                         stage="check", label="检查 pip")
    if rc != 0:
        _run_command([python_exe, "-m", "ensurepip", "--upgrade"],
                     timeout=300, log=log, progress=progress,
                     stage="pip", label="初始化 pip")

    last = ""
    for idx, cmd in enumerate(attempts):
        label = "安装 %s（源 %s/%s）" % (package, idx + 1, len(attempts))
        rc, out = _run_command(cmd, timeout=1800, log=log, progress=progress,
                               stage="install", label=label)
        if rc == 0:
            return True, ""
        last = out
    return False, last


def ensure_soundcard(progress=None, log=None,
                     python_exe: str | None = None) -> tuple[bool, str]:
    """确保内嵌 Python 可 import soundcard；缺失时 pip 补装。

    返回 (True, "") 或 (False, 可操作错误)。与 mpv 补装同口径：只写
    ``tools/python/Lib/site-packages``，不碰系统 Python、不碰用户数据。
    """
    py = _python_exe(python_exe)
    st = soundcard_status(py)
    if st["ok"]:
        _emit_progress(progress, component="capture", stage="done",
                       percent=100, message="系统内录组件已就绪")
        return True, ""
    with _LIVE_INSTALL_LOCK:
        st = soundcard_status(py)
        if st["ok"]:
            return True, ""
        _emit_progress(progress, component="capture", stage="install",
                       percent=5, message="正在为内嵌 Python 补装 soundcard…")
        ok, out = _pip_install(py, "soundcard", progress=progress, log=log)
        if not ok:
            msg = ("soundcard 补装失败（目标解释器：%s）。\n%s\n"
                   "可重试；或手动执行：%s -m pip install soundcard"
                   % (py, out[-1200:], py))
            _emit_progress(progress, component="capture", stage="error",
                           percent=100, message=msg)
            return False, msg
        st = soundcard_status(py)
        if not st["ok"]:
            msg = ("soundcard 安装命令成功但导入仍失败：%s\n目标解释器：%s"
                   % (st.get("error") or "未知错误", py))
            _emit_progress(progress, component="capture", stage="error",
                           percent=100, message=msg)
            return False, msg
        _emit_progress(progress, component="capture", stage="done",
                       percent=100, message="系统内录组件补装完成")
        return True, ""


def _live_engine_dir(engine_dir: str | None = None) -> str:
    return os.path.abspath(str(engine_dir or os.path.join(
        TOOLS_DIR, "live_engine", "crispasr")))


def _live_model_dir(model_dir: str | None = None) -> str:
    return os.path.abspath(str(model_dir or os.path.join(
        TOOLS_DIR, "live_model", "index-echo")))


def _write_live_notice(engine_dir: str) -> None:
    """写分发许可 / 来源 / 指纹 NOTICE；与 zip 内 LICENSE 同时保留。"""
    path = os.path.join(engine_dir, "LIVE_DEPS_NOTICE.txt")
    lines = [
        "VideoToolbox live dependencies notice",
        "CrispASR: %s (MIT)" % CRISPASR_VERSION,
        "Index-Echo 2B GGUF: Apache-2.0 (cstr/index-echo-2b-GGUF)",
        "Runtime: %s" % CRISPASR_URL,
        "Runtime SHA256: %s" % CRISPASR_SHA256,
        "Model source: %s" % _INDEX_ECHO_REPO,
    ]
    for item in INDEX_ECHO_FILES:
        lines.append("%s  size=%s  sha256=%s" % (
            item["name"], item["size"], item["sha256"]))
    text = "\n".join(lines) + "\n"
    tmp = path + ".part"
    os.makedirs(engine_dir, exist_ok=True)
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


def _extract_crispasr(zip_path: str, engine_dir: str, log=None) -> None:
    """只提取 exe / dll / license，拒绝路径穿越；校验 exe 可执行。"""
    os.makedirs(engine_dir, exist_ok=True)
    with zipfile.ZipFile(zip_path) as z:
        bad = z.testzip()
        if bad:
            raise RuntimeError("CrispASR zip 损坏：%s" % bad)
        exe_found = False
        for info in z.infolist():
            if info.is_dir():
                continue
            base = os.path.basename(info.filename.replace("\\", "/"))
            low = base.lower()
            if not (low == "crispasr.exe" or low.endswith(".dll")
                    or low in ("license", "third_party_notices.txt")):
                continue
            if low == "crispasr.exe":
                exe_found = True
            tmp = os.path.join(engine_dir, base + ".part")
            with z.open(info) as src, open(tmp, "wb") as dst:
                shutil.copyfileobj(src, dst)
            os.replace(tmp, os.path.join(engine_dir, base))
        if not exe_found:
            raise RuntimeError("CrispASR zip 缺少 crispasr.exe")
    exe = os.path.join(engine_dir, "crispasr.exe")
    rc, out = _run_command([exe, "--version"], timeout=30,
                           log=log, label="校验 crispasr.exe")
    if rc != 0:
        raise RuntimeError("crispasr.exe --version 失败（rc=%s）：%s"
                           % (rc, out[-600:]))


def crispasr_status(engine_dir: str | None = None,
                    model_dir: str | None = None) -> dict:
    engine_dir = _live_engine_dir(engine_dir)
    model_dir = _live_model_dir(model_dir)
    exe = os.path.join(engine_dir, "crispasr.exe")
    notice = os.path.join(engine_dir, "LIVE_DEPS_NOTICE.txt")
    license_file = os.path.join(engine_dir, "LICENSE")
    missing: list[str] = []
    if not os.path.isfile(exe) or os.path.getsize(exe) < (1 << 20):
        missing.append("crispasr.exe")
    if not (os.path.isfile(notice) or os.path.isfile(license_file)):
        missing.append("LICENSE/LIVE_DEPS_NOTICE.txt")
    installed = 0
    verified = True
    for item in INDEX_ECHO_FILES:
        path = os.path.join(model_dir, item["name"])
        if not os.path.isfile(path) or os.path.getsize(path) != int(item["size"]):
            missing.append(item["name"])
        else:
            installed += int(item["size"])
            sidecar = path + ".sha256"
            try:
                with open(sidecar, encoding="utf-8") as f:
                    got = f.read().strip().split()[0].lower()
            except (OSError, IndexError):
                got = ""
            if got != str(item["sha256"]).lower():
                verified = False
    ok = (not missing) and bool(CRISPASR_DISTRIBUTION_ALLOWED)
    download = 0
    if not os.path.isfile(exe) or os.path.getsize(exe) < (1 << 20):
        download += CRISPASR_SIZE
    for item in INDEX_ECHO_FILES:
        path = os.path.join(model_dir, item["name"])
        if not os.path.isfile(path) or os.path.getsize(path) != int(item["size"]):
            download += int(item["size"])
    return {
        "ok": ok,
        "version": CRISPASR_VERSION,
        "exe": exe,
        "model_dir": model_dir,
        "missing": missing,
        "license": CRISPASR_LICENSE,
        "distribution_allowed": bool(CRISPASR_DISTRIBUTION_ALLOWED),
        "verified": bool(verified and not missing),
        "download_bytes": download,
        "installed_bytes": installed,
        "error": ("" if ok else
                  (("分发许可未确认，已禁用 CrispASR 下载" )
                   if not CRISPASR_DISTRIBUTION_ALLOWED else
                   "缺少：" + "、".join(missing))),
    }


def _model_progress(progress, *, base: int, total: int, label: str):
    def cb(p) -> None:
        try:
            downloaded = int(getattr(p, "downloaded", 0))
        except (TypeError, ValueError):
            downloaded = 0
        pct = 100 if total <= 0 else min(99, int((base + downloaded) * 100 / total))
        speed = float(getattr(p, "speed", 0) or 0)
        eta = float(getattr(p, "eta", -1) or -1)
        msg = "%s %.1f%%（%.1f/%.1f MB）" % (
            label, pct, (base + downloaded) / 1048576.0, total / 1048576.0)
        if speed > 0:
            msg += "  %.1f MB/s" % (speed / 1048576.0)
        if eta > 0:
            msg += "  剩余 %.0fs" % eta
        _emit_progress(progress, component="local_asr", stage="download",
                       percent=pct, downloaded=base + downloaded,
                       total=total, message=msg)
    return cb


def ensure_crispasr(progress=None, log=None, engine_dir: str | None = None,
                    model_dir: str | None = None,
                    force: bool = False) -> tuple[bool, str]:
    """确保 crispasr.exe + Index-Echo q8 模型就位。

    先查分发许可；不允许时**不下载**，由上层把本地默认切到 faster-whisper。
    下载走分段 + GitHub/HF 镜像，运行时 zip 与两个模型均做 SHA256 校验；
    模型校验通过后写 ``.sha256`` sidecar，状态页不重复哈希 2GB 文件。
    """
    if not CRISPASR_DISTRIBUTION_ALLOWED:
        msg = ("CrispASR / Index-Echo 分发许可未确认，已禁用自动补装；"
               "本地 ASR 将使用 faster-whisper 兜底。")
        _emit_progress(progress, component="local_asr", stage="error",
                       percent=100, message=msg)
        return False, msg
    engine_dir = _live_engine_dir(engine_dir)
    model_dir = _live_model_dir(model_dir)
    os.makedirs(engine_dir, exist_ok=True)
    os.makedirs(model_dir, exist_ok=True)
    _write_live_notice(engine_dir)
    st = crispasr_status(engine_dir, model_dir)
    if st["ok"] and not force:
        _emit_progress(progress, component="local_asr", stage="done",
                       percent=100, message="本地 Index-Echo 已就绪")
        return True, ""

    with _LIVE_INSTALL_LOCK:
        st = crispasr_status(engine_dir, model_dir)
        if st["ok"] and not force:
            return True, ""
        exe = os.path.join(engine_dir, "crispasr.exe")
        runtime_ok = os.path.isfile(exe) and os.path.getsize(exe) >= (1 << 20)
        model_missing_bytes = sum(
            int(item["size"]) for item in INDEX_ECHO_FILES
            if force or not os.path.isfile(os.path.join(model_dir, item["name"]))
            or os.path.getsize(os.path.join(model_dir, item["name"])) != int(item["size"]))
        total = CRISPASR_SIZE + model_missing_bytes
        base_done = CRISPASR_SIZE if (runtime_ok and not force) else 0

        if force or not runtime_ok:
            variants = (
                ("标准 CPU", CRISPASR_URL, CRISPASR_SHA256, CRISPASR_SIZE),
                ("legacy CPU", CRISPASR_LEGACY_URL, CRISPASR_LEGACY_SHA256, None),
            )
            last_err = ""
            for label, url, sha, size in variants:
                zpath = os.path.join(TOOLS_DIR, "_crispasr_runtime.zip")
                try:
                    _emit_progress(progress, component="local_asr",
                                   stage="download", percent=1,
                                   message="下载 CrispASR 运行时（%s，约 9MB）…" % label)
                    _download(url, zpath, "CrispASR 运行时（%s）" % label,
                              expected_size=size, expected_sha256=sha,
                              mirrors=_githubMirrors(url),
                              progress=_model_progress(
                                  progress, base=base_done, total=total,
                                  label="CrispASR 运行时"),
                              log=log)
                    _extract_crispasr(zpath, engine_dir, log=log)
                    last_err = ""
                    break
                except Exception as e:  # noqa: BLE001
                    last_err = "%s: %s" % (label, e)
                    _log("[setup] CrispASR 运行时 %s 失败：%s" % (label, e), log)
                    try:
                        if os.path.isfile(zpath):
                            os.remove(zpath)
                    except OSError:
                        pass
            if last_err:
                msg = ("CrispASR 运行时补装失败：%s\n"
                       "可重试，或手动下载 %s 解压到 %s"
                       % (last_err[-800:], CRISPASR_URL, engine_dir))
                _emit_progress(progress, component="local_asr", stage="error",
                               percent=100, message=msg)
                return False, msg
            base_done += CRISPASR_SIZE

        for item in INDEX_ECHO_FILES:
            dest = os.path.join(model_dir, item["name"])
            good = (os.path.isfile(dest)
                    and os.path.getsize(dest) == int(item["size"]))
            if good and not force:
                base_done += int(item["size"])
                continue
            try:
                _download(item["url"], dest, "Index-Echo %s（约 %.2fGB）"
                          % (item["name"], int(item["size"]) / 1073741824.0),
                          expected_size=int(item["size"]),
                          expected_sha256=str(item["sha256"]),
                          mirrors=(item["mirror"],),
                          connections=4,
                          progress=_model_progress(
                              progress, base=base_done, total=total,
                              label=item["name"]),
                          log=log)
                with open(dest + ".sha256", "w", encoding="utf-8",
                          newline="\n") as f:
                    f.write("%s  %s\n" % (item["sha256"], item["name"]))
            except Exception as e:  # noqa: BLE001
                msg = ("Index-Echo 模型补装失败：%s\n%s\n"
                       "可重试（分段下载支持断点续传），或手动下载到 %s"
                       % (item["name"], e, model_dir))
                _emit_progress(progress, component="local_asr", stage="error",
                               percent=100, message=msg)
                return False, msg
            base_done += int(item["size"])

        _write_live_notice(engine_dir)
        st = crispasr_status(engine_dir, model_dir)
        if not st["ok"]:
            msg = "CrispASR 补装后自检失败：%s" % (st.get("error") or "未知原因")
            _emit_progress(progress, component="local_asr", stage="error",
                           percent=100, message=msg)
            return False, msg
        _emit_progress(progress, component="local_asr", stage="done",
                       percent=100, message="本地 Index-Echo 补装完成")
        return True, ""


def faster_whisper_status() -> dict:
    """检查随包 faster-whisper 包与 tools/asr_model 权重（离线兜底）。"""
    import importlib.util
    root = os.path.join(TOOLS_DIR, "asr_model", "faster-whisper")
    names: list[str] = []
    try:
        names = sorted(n for n in os.listdir(root)
                       if os.path.isdir(os.path.join(root, n))
                       and not n.startswith("_"))
    except OSError:
        names = []
    required = ("config.json", "model.bin", "tokenizer.json")
    good: list[str] = []
    for name in names:
        d = os.path.join(root, name)
        if all(os.path.isfile(os.path.join(d, f)) and
               os.path.getsize(os.path.join(d, f)) > 0 for f in required):
            good.append(name)
    preferred = "large-v3" if "large-v3" in good else (good[0] if good else "")
    pkg = importlib.util.find_spec("faster_whisper") is not None
    ok = bool(pkg and preferred)
    if not pkg:
        err = "未安装 faster-whisper Python 包"
    elif not preferred:
        err = "缺少 tools/asr_model/faster-whisper 完整权重"
    else:
        err = ""
    return {"ok": ok, "package": pkg, "model": preferred,
            "model_dir": os.path.join(root, preferred) if preferred else root,
            "available": good, "error": err or None}


def live_deps_status(python_exe: str | None = None,
                     cloud_configured: bool = False) -> dict:
    """实时字幕首跑状态：采集 / 本地 ASR / 云端增强。"""
    cap = soundcard_status(python_exe)
    crisp = crispasr_status()
    fw = faster_whisper_status()
    local_ok = bool(crisp["ok"] or fw["ok"])
    if crisp["ok"]:
        backend = "local-index-echo"
        detail = "Index-Echo 2B（CrispASR，离线）"
        version = str(crisp["version"])
        local_error = None
    elif fw["ok"]:
        backend = "local-faster-whisper"
        detail = "faster-whisper %s（离线兜底）" % fw["model"]
        version = str(fw["model"])
        local_error = None
    else:
        backend = "none"
        detail = "本地 ASR 未就绪"
        version = ""
        local_error = str(crisp.get("error") or fw.get("error") or "本地 ASR 不可用")
    return {
        "capture": {
            "ok": bool(cap["ok"]),
            "name": "系统内录组件",
            "version": str(cap.get("version") or ""),
            "detail": ("soundcard %s 已就绪" % cap["version"]
                       if cap["ok"] and cap.get("version") else
                       ("soundcard 已就绪" if cap["ok"] else "soundcard 未安装")),
            "error": cap.get("error"),
            "action": None if cap["ok"] else "install",
        },
        "local_asr": {
            "ok": local_ok,
            "name": "本地 ASR",
            "version": version,
            "detail": detail,
            "error": local_error,
            "action": None if local_ok else "install",
            "backend": backend,
            "download_bytes": 0 if local_ok else int(crisp.get("download_bytes") or 0),
            "crispasr": crisp,
            "faster_whisper": fw,
        },
        "cloud": {
            "ok": bool(cloud_configured),
            "name": "百炼云端增强",
            "version": "",
            "detail": "已配置 key（可选增强）" if cloud_configured
                      else "未配置 key（可选增强）",
            "error": None,
            "action": None if cloud_configured else "configure",
        },
        "local_backend": backend,
        "all_ready": bool(cap["ok"] and local_ok),
        "package_bytes": _LIVE_PACKAGE_BYTES,
        "license": CRISPASR_LICENSE,
    }


__all__ = [
    "ensure_ytdlp",
    "ensure_ffmpeg",
    "ensure_mpv_dll",
    "ensure_soundcard",
    "ensure_crispasr",
    "soundcard_status",
    "crispasr_status",
    "faster_whisper_status",
    "live_deps_status",
    "MPV_DLL_URL",
    "CRISPASR_VERSION",
    "CRISPASR_URL",
    "CRISPASR_SHA256",
    "CRISPASR_SIZE",
    "CRISPASR_LEGACY_URL",
    "CRISPASR_LEGACY_SHA256",
    "CRISPASR_DISTRIBUTION_ALLOWED",
    "CRISPASR_LICENSE",
    "INDEX_ECHO_FILES",
]
