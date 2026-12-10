# -*- coding: utf-8 -*-
# @version 4.22.5

"""隔离台 · Python 审计钩子（临时审计工具，非产品代码）。

经 PYTHONPATH 注入：目录里的 sitecustomize.py 会被解释器自动 import。
行为：
- 写入沙箱外 → 记录（audit）/ 抛 PermissionError（deny）；
- 读取 VT_GUARD_PYROOT 下的文件 → 去重记录（用于清点对 Python 工程的读依赖）；
- socket 外联（非回环）→ 记录并抛 OSError；
- subprocess → 记录 argv，不阻断。

环境变量：
  VT_FSGUARD_LOG / VT_FSGUARD_MODE / VT_GUARD_ALLOW / VT_GUARD_PYROOT
"""
import json
import os
import sys
import time

_LOG = (os.environ.get("VT_FSGUARD_LOG") or "").strip()
_MODE = (os.environ.get("VT_FSGUARD_MODE") or "audit").strip().lower()
_ALLOW = [
    os.path.normcase(os.path.abspath(p))
    for p in (os.environ.get("VT_GUARD_ALLOW") or "").split(";")
    if p.strip()
]
_PYROOT = (os.environ.get("VT_GUARD_PYROOT") or "").strip()
_PYROOT_NC = os.path.normcase(os.path.abspath(_PYROOT)) if _PYROOT else ""

_BUSY = False
_SEEN_READS = set()
_WRITE_FLAGS = (
    getattr(os, "O_WRONLY", 0)
    | getattr(os, "O_RDWR", 0)
    | getattr(os, "O_CREAT", 0)
    | getattr(os, "O_TRUNC", 0)
    | getattr(os, "O_APPEND", 0)
)


def _inside(p, roots):
    try:
        ap = os.path.normcase(os.path.abspath(p))
    except Exception:
        return False
    for root in roots:
        if ap == root or ap.startswith(root + os.sep):
            return True
    return False


def _record(kind, target, extra=None):
    global _BUSY
    if not _LOG or _BUSY:
        return
    _BUSY = True
    try:
        payload = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "pid": os.getpid(),
            "kind": kind,
            "target": str(target),
            "src": "python",
        }
        if extra:
            payload.update(extra)
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(payload, ensure_ascii=False) + "\n")
    except Exception:
        pass
    finally:
        _BUSY = False


def _allow_path(p):
    return _inside(p, _ALLOW)


def _is_loopback(host):
    h = str(host or "").strip().lower()
    if h.startswith("[") and h.endswith("]"):
        h = h[1:-1]
    return h in ("127.0.0.1", "localhost", "::1", "0.0.0.0", "") or h.endswith(".localhost")


def _hook(event, args):
    try:
        if event == "open":
            path, mode, flags = args
            if isinstance(path, bytes):
                path = path.decode("utf-8", "replace")
            if not isinstance(path, str) or not path:
                return
            writing = False
            if isinstance(mode, str) and any(c in mode for c in "wax+"):
                writing = True
            if isinstance(flags, int) and (flags & _WRITE_FLAGS):
                writing = True
            if writing:
                if not _allow_path(path):
                    _record("py.open.write", path, {"mode": str(mode)})
                    if _MODE == "deny":
                        raise PermissionError("fsguard: blocked write outside sandbox: " + path)
            elif _PYROOT_NC and _inside(path, [_PYROOT_NC]):
                key = os.path.normcase(os.path.abspath(path))
                if key not in _SEEN_READS:
                    _SEEN_READS.add(key)
                    _record("py.open.read", path)
            return

        if event in ("os.remove", "os.mkdir", "os.rmdir", "os.chmod", "os.utime"):
            target = args[0] if args else ""
            if isinstance(target, bytes):
                target = target.decode("utf-8", "replace")
            if not isinstance(target, str) or _allow_path(target):
                return
            _record("py." + event.split(".")[-1], target)
            if _MODE == "deny":
                raise PermissionError("fsguard: blocked %s outside sandbox: %s" % (event, target))
            return

        if event == "os.rename":
            src, dst = args[0], args[1]
            if isinstance(dst, str) and not _allow_path(dst):
                _record("py.os.rename", dst, {"src": str(src)})
                if _MODE == "deny":
                    raise PermissionError("fsguard: blocked rename outside sandbox: " + dst)
            return

        if event in ("socket.connect", "socket.getaddrinfo", "socket.gethostbyname"):
            if event == "socket.connect":
                address = args[1] if len(args) > 1 else args[0]
                host = address[0] if isinstance(address, (tuple, list)) and address else address
            else:
                host = args[0] if args else ""
            if _is_loopback(host):
                return
            _record("py." + event.split(".")[-1], str(host))
            raise OSError("netguard: blocked %s %r" % (event, host))

        if event == "subprocess.Popen":
            exe = args[0] if args else ""
            argv = args[1] if len(args) > 1 else ""
            _record("py.subprocess", str(exe), {"argv": str(argv)[:400]})
            return
    except PermissionError:
        raise
    except OSError:
        raise
    except Exception:
        return


def _install():
    if (os.environ.get("VT_PYGUARD") or "1").strip() == "0":
        return
    sys.addaudithook(_hook)
    _record("guard.loaded", "siteguard", {"allow": len(_ALLOW), "mode": _MODE})


try:
    _install()
except Exception:
    pass
