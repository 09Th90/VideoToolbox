# -*- coding: utf-8 -*-
"""B-3 网络闸门（测试侧注入，不改任何产品代码）。

经 PYTHONPATH 注入 pipeline daemon 子进程；包装 socket 的三个出口
（socket.socket.connect / socket.create_connection / socket.getaddrinfo，
另加 gethostbyname 兜底），每次尝试追加一行到 VT_NETGUARD_LOG 并抛 OSError，
确保 --fake-stages 全链期间零外网请求。
"""
import os
import socket
import time

_LOG = (os.environ.get("VT_NETGUARD_LOG") or "").strip()


def _record(kind, target):
    if not _LOG:
        return
    try:
        line = "%s\t%s\t%s\n" % (
            time.strftime("%Y-%m-%d %H:%M:%S"), kind, repr(target))
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(line)
    except Exception:
        pass


_orig_connect = socket.socket.connect
_orig_create_connection = socket.create_connection
_orig_getaddrinfo = socket.getaddrinfo
_orig_gethostbyname = socket.gethostbyname


def _blocked_connect(self, address):
    _record("socket.socket.connect", address)
    raise OSError("netguard: blocked outbound connect %r" % (address,))


def _blocked_create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT,
                               source_address=None):
    _record("socket.create_connection", address)
    raise OSError("netguard: blocked outbound create_connection %r" % (address,))


def _blocked_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    _record("socket.getaddrinfo", (host, port))
    raise OSError("netguard: blocked outbound getaddrinfo %r" % ((host, port),))


def _blocked_gethostbyname(host):
    _record("socket.gethostbyname", host)
    raise OSError("netguard: blocked outbound gethostbyname %r" % (host,))


socket.socket.connect = _blocked_connect
socket.create_connection = _blocked_create_connection
socket.getaddrinfo = _blocked_getaddrinfo
socket.gethostbyname = _blocked_gethostbyname

# 链加载既有测试 shim（学习库 / calib 路径重定向），若指定 VT_NETGUARD_CHAIN_SHIM。
_shim = (os.environ.get("VT_NETGUARD_CHAIN_SHIM") or "").strip()
if _shim and os.path.isfile(_shim):
    try:
        with open(_shim, encoding="utf-8") as fh:
            exec(compile(fh.read(), _shim, "exec"), {"__file__": _shim})
    except Exception:
        pass
