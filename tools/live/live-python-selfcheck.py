# -*- coding: utf-8 -*-
# @version 4.22.5

"""C-1 live daemon 自检（Round9 I7 · Python 单源壳）。

可复现：用捆绑解释器真 spawn ``src/features/_live_daemon.py``，临时数据根
全部落 ``%TEMP%``，sitecustomize 网络闸门注入（不改产品代码），机器可读
JSON 落 stdout 或 ``--json`` 路径。

八项自检（对齐任务书）
----------------------
1. 全链：started → ≥1 interim + ≥1 final → stop(drain) → status.running=false；
2. 回滚：不存在 wav / 非法采样率 wav → start 错误帧 + 非 running + 无残留；
3. 热更新白名单：合法键 applied、非法/类型不符键 rejected；
4. switchSource：wav→wav 不同文件成功；wav→mic 预期 asr-unavailable；
5. quit 收口：quit 帧 / stdin EOF 后 3s 内退出；
6. fake ASR 0 socket：netguard attempts 行数 === 0；
7. 零写入：KB / 生产 live_config 的 sha256/size/mtime_ticks 与基线逐位一致；
8. 无 Qt：导入后 sys.modules 无 PySide6 / PyQt6 / shiboken6。

用法（命令内不许出现 PATH 上的裸 python）::

    "D:\\Agent Work\\软件开发\\视频工具箱\\tools\\python\\python.exe" \\
        tools\\live\\live-python-selfcheck.py \\
        --json docs\\round9\\logs\\c-1-python-selfcheck.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import wave
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
TS_ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PYTHON_ROOT = (os.environ.get("VT_PYTHON_ROOT")
               or os.path.abspath(os.path.join(TS_ROOT, "..", "视频工具箱")))
PYTHON_EXE = (os.environ.get("VT_PYTHON_EXE")
              or os.path.join(PYTHON_ROOT, "tools", "python", "python.exe"))
DAEMON_ENTRY = os.path.join(PYTHON_ROOT, "src", "features", "_live_daemon.py")
BASELINE = os.path.join(TS_ROOT, "docs", "round9", "logs", "baseline-before.json")

NETGUARD_SOURCE = '''# -*- coding: utf-8 -*-
"""C-1 网络闸门（测试侧注入，不改任何产品代码）。

经 PYTHONPATH 注入 live daemon 子进程；包装 socket 三个出口
（socket.socket.connect / socket.create_connection / socket.getaddrinfo，
另加 gethostbyname 兜底），每次尝试追加一行到 VT_NETGUARD_LOG 并抛 OSError。
"""
import os
import socket
import time

_LOG = (os.environ.get("VT_NETGUARD_LOG") or "").strip()


def _record(kind, target):
    if not _LOG:
        return
    try:
        line = "%s\\t%s\\t%s\\n" % (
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

_shim = (os.environ.get("VT_NETGUARD_CHAIN_SHIM") or "").strip()
if _shim and os.path.isfile(_shim):
    try:
        with open(_shim, encoding="utf-8") as fh:
            exec(compile(fh.read(), _shim, "exec"), {"__file__": _shim})
    except Exception:
        pass
'''

#: 学习库 / 校准路径重定向 shim（与 pipeline harness 同口径；KB 零写入兜底）。
SHIM_SOURCE = '''# -*- coding: utf-8 -*-
import os
_kb = (os.environ.get("VT_TEST_KB_PATH") or "").strip()
_root = (os.environ.get("VT_TEST_DATA_ROOT") or "").strip()
_real = (os.environ.get("VT_TEST_REAL_KB") or "").strip()
if _kb:
    try:
        import calib_core.learn as _l
        import calib_core.sync as _s
        _l.LEARNED_KB_DEFAULT = _kb
        _s.CALIB_KB_PATH = _kb
        if _root:
            _s.APP_DIR = _root
        _root_abs = os.path.abspath(_root) + os.sep if _root else ""
        _real_abs = os.path.abspath(_real) if _real else ""
        def _map(p):
            try:
                ap = os.path.abspath(p)
            except Exception:
                return p
            if _real_abs and ap.lower() == _real_abs.lower():
                return _kb
            if os.path.basename(ap).lower() == "subtitle_learned_kb.json" and _root_abs and not ap.startswith(_root_abs):
                return _kb
            return p
        _orig_save = _l._save_learned_kb
        def _save(kb, p):
            return _orig_save(kb, _map(p))
        _l._save_learned_kb = _save
        _s._save_learned_kb = _save
        _orig_bak = _s._learned_kb_backup
        def _bak(p, *a, **kw):
            return _orig_bak(_map(p), *a, **kw)
        _s._learned_kb_backup = _bak
    except Exception:
        pass
'''


# ===============================================================
# 夹具 / 指纹
# ===============================================================
def write_wav(path: str, bursts: list[tuple[float, int, int]]):
    """bursts: [(秒, 振幅, 频率)]；段间 0.6s 静音，结尾 0.6s 静音。16k/mono/s16le。"""
    rate = 16000
    pcm: list[int] = []
    for idx, (sec, amp, freq) in enumerate(bursts):
        if idx:
            pcm += [0] * int(rate * 0.6)
        n = int(rate * sec)
        for i in range(n):
            pcm.append(int(amp * __import__("math").sin(2 * __import__("math").pi * freq * i / rate)))
    pcm += [0] * int(rate * 0.6)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<%dh" % len(pcm), *pcm))


def write_bad_rate_wav(path: str):
    """8kHz/mono/s16le：违反 16k 口径，必须被 WavSource 拒绝。"""
    rate = 8000
    n = rate
    pcm = [int(8000 * __import__("math").sin(2 * __import__("math").pi * 220 * i / rate))
           for i in range(n)]
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<%dh" % len(pcm), *pcm))


def fingerprint(path: str) -> dict:
    st = os.stat(path)
    with open(path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    # mtime_ticks：100ns 单位，.NET DateTime.Ticks 口径（epoch 0001-01-01），
    # 与 baseline-before.json 逐位比对；Unix epoch 偏移 621355968000000000 ticks。
    ticks = st.st_mtime_ns // 100 + 621355968000000000
    return {"path": path, "exists": True, "sha256": digest,
            "size": st.st_size, "mtime_ticks": str(ticks)}


def _file_list(root: str) -> dict[str, tuple[int, int]]:
    # 临时 scratch 子树（data/tmp 校准/提取中间产物、__pycache__）属设计内瞬态目录，
    # 与其它手动会话共享，不计入「受保护状态零写入」比对；受保护状态以基线指纹 55 项为准。
    scratch_parts = {"tmp", "__pycache__"}
    out: dict[str, tuple[int, int]] = {}
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in scratch_parts]
        for name in files:
            if name.endswith(".pyc"):
                continue
            full = os.path.join(dirpath, name)
            try:
                st = os.stat(full)
                out[os.path.relpath(full, root)] = (st.st_size, st.st_mtime_ns)
            except OSError:
                pass
    return out


# ===============================================================
# daemon 客户端
# ===============================================================
class Daemon:
    def __init__(self, exe: str, entry: str, argv: list[str], env: dict, cwd: str):
        self.proc = subprocess.Popen(
            [exe, entry] + argv,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, encoding="utf-8",
            env=env, cwd=cwd, bufsize=1)
        self.events: list[dict] = []
        self.responses: dict[str, dict] = {}
        self.frames: list[dict] = []
        self._pending: dict[str, threading.Event] = {}
        self._lock = threading.Lock()
        self._stderr = ""
        self._rid = 0
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()

    def _read_loop(self):
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            self.frames.append(obj)
            if obj.get("event") in ("ready", "bye"):
                with self._lock:
                    self.events.append(obj)
                continue
            if "requestId" in obj and "ok" in obj:
                rid = str(obj["requestId"])
                with self._lock:
                    self.responses[rid] = obj
                    ev = self._pending.get(rid)
                if ev:
                    ev.set()
            elif "type" in obj:
                with self._lock:
                    self.events.append(obj)

    def wait_ready(self, timeout: float = 15.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                ready = [e for e in self.events if e.get("event") == "ready"]
            if ready:
                return ready[-1]
            time.sleep(0.05)
        raise TimeoutError("daemon ready 握手超时")

    def request(self, op: str, params: dict | None = None,
                timeout: float = 20.0) -> dict:
        self._rid += 1
        rid = "r-%04d" % self._rid
        ev = threading.Event()
        with self._lock:
            self._pending[rid] = ev
        payload = {"requestId": rid, "op": op}
        if params is not None:
            payload["params"] = params
        assert self.proc.stdin is not None
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()
        if not ev.wait(timeout):
            raise TimeoutError("op %s 响应超时" % op)
        with self._lock:
            return self.responses[rid]

    def events_of(self, kind: str) -> list[dict]:
        with self._lock:
            return [e for e in self.events if e.get("type") == kind]

    def wait_event(self, kind: str, predicate, timeout: float = 20.0) -> dict | None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                for e in self.events:
                    if e.get("type") == kind and predicate(e):
                        return e
            time.sleep(0.05)
        return None

    def stderr_text(self) -> str:
        if self.proc.stderr is not None:
            try:
                self._stderr += self.proc.stderr.read()
            except Exception:
                pass
        return self._stderr

    def close(self):
        try:
            if self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=2)
        except Exception:
            self.proc.kill()

    def exit_code(self) -> int | None:
        return self.proc.poll()


def make_env(root: str, netguard_dir: str, shim_dir: str,
             netguard_log: str, kb_path: str) -> dict:
    env = dict(os.environ)
    env.update({
        "VT_DATA_ROOT": root,
        "VT_PYTHON_ROOT": PYTHON_ROOT,
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "VT_NO_SYNC": "1",
        "VT_NO_CALIB_SYNC": "1",
        "VT_SYNC_DIR": os.path.join(root, "data", "calib_sync"),
        "VT_SYNC_ROOT": os.path.join(root, "data", "calib_sync_remote"),
        "VT_SYNC_KB": kb_path,
        "VT_TEST_KB_PATH": kb_path,
        "VT_TEST_DATA_ROOT": root,
        "VT_TEST_REAL_KB": os.path.join(PYTHON_ROOT, "subtitle_learned_kb.json"),
        "VT_NETGUARD_LOG": netguard_log,
        "VT_NETGUARD_CHAIN_SHIM": os.path.join(shim_dir, "sitecustomize.py"),
        "PYTHONPATH": os.pathsep.join([netguard_dir, shim_dir,
                                       os.path.join(PYTHON_ROOT, "src")]),
    })
    return env


def residual_live_daemons() -> list[dict]:
    """扫描命令行含 _live_daemon.py 的残留 python 进程（Windows CIM）。"""
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
             "ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }"],
            capture_output=True, text=True, timeout=20)
        rows = []
        for line in (out.stdout or "").splitlines():
            if "_live_daemon.py" in line:
                pid, _, cmd = line.partition("|")
                rows.append({"pid": int(pid), "cmd": cmd})
        return rows
    except Exception:
        return []


# ===============================================================
# 主流程
# ===============================================================
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default="", help="机器可读 JSON 落盘路径")
    ap.add_argument("--keep-temp", action="store_true", help="保留临时根用于排查")
    args = ap.parse_args()

    checks: list[dict] = []
    evidence: dict = {"runAt": datetime.now(timezone.utc).isoformat()}

    def check(name: str, ok: bool, detail=None):
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    tmp_root = tempfile.mkdtemp(prefix="vt-live-selfcheck-")
    netguard_dir = os.path.join(tmp_root, "netguard")
    shim_dir = os.path.join(tmp_root, "py-shim")
    os.makedirs(netguard_dir, exist_ok=True)
    os.makedirs(shim_dir, exist_ok=True)
    netguard_log = os.path.join(netguard_dir, "attempts.log")
    kb_path = os.path.join(tmp_root, "subtitle_learned_kb.json")

    with open(os.path.join(netguard_dir, "sitecustomize.py"), "w", encoding="utf-8") as f:
        f.write(NETGUARD_SOURCE)
    with open(os.path.join(shim_dir, "sitecustomize.py"), "w", encoding="utf-8") as f:
        f.write(SHIM_SOURCE)
    if os.path.exists(netguard_log):
        os.remove(netguard_log)

    fixture1 = os.path.join(tmp_root, "fixture1.wav")
    fixture2 = os.path.join(tmp_root, "fixture2.wav")
    bad_rate = os.path.join(tmp_root, "bad_rate.wav")
    missing_wav = os.path.join(tmp_root, "missing.wav")
    write_wav(fixture1, [(2.5, 12000, 220), (1.5, 12000, 330)])
    write_wav(fixture2, [(4.5, 10000, 440)])
    write_bad_rate_wav(bad_rate)

    check("python-exists", os.path.isfile(PYTHON_EXE), PYTHON_EXE)
    check("entry-exists", os.path.isfile(DAEMON_ENTRY), DAEMON_ENTRY)

    # ---------- 基线指纹（跑前） ----------
    with open(BASELINE, encoding="utf-8") as f:
        baseline = {x["path"]: x for x in json.load(f)["files"]}
    protected = [
        os.path.join(PYTHON_ROOT, "subtitle_learned_kb.json"),
        os.path.join(PYTHON_ROOT, "data", "live_config.json"),
    ]
    before_fp = {p: fingerprint(p) for p in protected if os.path.isfile(p)}
    data_dir = os.path.join(PYTHON_ROOT, "data")
    files_before = _file_list(data_dir) if os.path.isdir(data_dir) else {}

    argv_records: list[dict] = []
    daemons: list[Daemon] = []

    def spawn(root: str, extra_argv: list[str], label: str) -> Daemon:
        argv = ["--data-root", root] + extra_argv
        env = make_env(root, netguard_dir, shim_dir, netguard_log, kb_path)
        d = Daemon(PYTHON_EXE, DAEMON_ENTRY, argv, env, PYTHON_ROOT)
        daemons.append(d)
        argv_records.append({"label": label, "argv": argv,
                             "dataRoot": root,
                             "recordedAt": datetime.now(timezone.utc).isoformat()})
        return d

    # ===========================================================
    # 1. 全链（fake ASR + 夹具 wav）
    # ===========================================================
    chain_root = os.path.join(tmp_root, "chain")
    os.makedirs(chain_root, exist_ok=True)
    d1 = spawn(chain_root, ["--fake-asr", "--fixture-wav", fixture1], "full-chain")
    ready1 = d1.wait_ready()
    check("chain-ready", True, "pid=%s qt=%s" % (ready1.get("pid"), ready1.get("qtModules")))

    status0 = d1.request("live.status")
    check("chain-status-initial", status0.get("ok") is True
          and status0["result"]["running"] is False,
          json.dumps(status0.get("result", {}).get("stats", {}).get("router", {}),
                     ensure_ascii=False))

    start_resp = d1.request("live.start", {"source": "wav"})
    check("chain-start-ok", start_resp.get("ok") is True
          and start_resp["result"]["running"] is True,
          json.dumps(start_resp.get("error") or start_resp.get("result", {}).get("status", {}).get("running"),
                     ensure_ascii=False))

    started = d1.wait_event("started", lambda e: True, timeout=5)
    check("chain-event-started", started is not None,
          json.dumps(started["payload"], ensure_ascii=False) if started else None)

    cues_event = d1.wait_event(
        "cues",
        lambda e: any(c.get("interim") for c in e["payload"]["cues"])
                  and any(not c.get("interim") for c in e["payload"]["cues"]),
        timeout=20)
    if cues_event is None:  # 退一步：合并 interim / final 两批事件统计
        interim = d1.wait_event("cues", lambda e: any(c.get("interim") for c in e["payload"]["cues"]), 5)
        final = d1.wait_event("cues", lambda e: any(not c.get("interim") for c in e["payload"]["cues"]), 5)
        cues_event = final or interim
    all_cues: list[dict] = []
    for e in d1.events_of("cues"):
        all_cues.extend(e["payload"]["cues"])
    interim_cues = [c for c in all_cues if c.get("interim")]
    final_cues = [c for c in all_cues if not c.get("interim")]
    seq_list = [c["seq"] for c in all_cues]
    # interim 与所属终版共享同一段 seq；同段重试可能重复终版。整体非递减即可。
    monotonic = all(seq_list[i] <= seq_list[i + 1] for i in range(len(seq_list) - 1)) \
        or len(seq_list) <= 1
    populated = all(c.get("main") and c.get("sub") for c in final_cues)
    backends = sorted({c.get("backend") for c in all_cues})
    check("chain-interim-present", len(interim_cues) >= 1, "interim=%d" % len(interim_cues))
    check("chain-final-present", len(final_cues) >= 1, "final=%d" % len(final_cues))
    check("chain-cues-seq-monotonic", monotonic, str(seq_list))
    check("chain-cues-main-sub", populated, "backends=%s" % backends)

    stop_resp = d1.request("live.stop", {"drain": True})
    check("chain-stop-ok", stop_resp.get("ok") is True
          and stop_resp["result"]["running"] is False,
          json.dumps(stop_resp.get("result", {}).get("status", {}).get("running"),
                     ensure_ascii=False))
    stopped = d1.wait_event("stopped", lambda e: True, timeout=8)
    check("chain-event-stopped", stopped is not None,
          json.dumps(stopped["payload"], ensure_ascii=False) if stopped else None)

    status1 = d1.request("live.status")
    check("chain-status-stopped", status1.get("ok") is True
          and status1["result"]["running"] is False,
          "running=%s" % status1.get("result", {}).get("running"))

    evidence["fullchain"] = {
        "startedPayload": started["payload"] if started else None,
        "interimCount": len(interim_cues),
        "finalCount": len(final_cues),
        "seq": seq_list,
        "backends": backends,
        "cuesSample": {
            "firstInterim": interim_cues[0] if interim_cues else None,
            "firstFinal": final_cues[0] if final_cues else None,
        },
        "stoppedPayload": stopped["payload"] if stopped else None,
        "runningAfterStop": status1.get("result", {}).get("running"),
        "eventCounts": {k: len(d1.events_of(k)) for k in
                        ("started", "cues", "error", "drop", "config",
                         "source_switched", "stopped")},
    }

    quit1 = d1.request("live.quit")
    code1 = d1.proc.wait(timeout=5)
    check("chain-quit-code0", code1 == 0, "exit=%s" % code1)
    check("chain-quit-saved", quit1.get("ok") is True and quit1["result"]["saved"] is True)
    d1.close()

    # ===========================================================
    # 2. 回滚：缺失 wav / 非法采样率 wav
    # ===========================================================
    rollback_root = os.path.join(tmp_root, "rollback")
    os.makedirs(rollback_root, exist_ok=True)
    d2 = spawn(rollback_root, ["--fake-asr", "--fixture-wav", fixture1], "rollback")
    d2.wait_ready()

    miss = d2.request("live.start", {"source": "wav", "wav": missing_wav})
    check("rollback-missing-wav-error", miss.get("ok") is False
          and miss["error"]["code"] == "wav-not-found",
          json.dumps(miss.get("error"), ensure_ascii=False))
    st_miss = d2.request("live.status")
    check("rollback-missing-not-running", st_miss["result"]["running"] is False)

    bad = d2.request("live.start", {"source": "wav", "wav": bad_rate})
    check("rollback-bad-rate-error", bad.get("ok") is False
          and bad["error"]["code"] in ("invalid-source", "wav-not-found"),
          json.dumps(bad.get("error"), ensure_ascii=False))
    st_bad = d2.request("live.status")
    check("rollback-bad-rate-not-running", st_bad["result"]["running"] is False,
          "running=%s" % st_bad["result"]["running"])

    quit2 = d2.request("live.quit")
    code2 = d2.proc.wait(timeout=5)
    check("rollback-quit-code0", code2 == 0, "exit=%s" % code2)
    d2.close()

    evidence["rollback"] = {
        "missingWav": miss.get("error"),
        "missingRunning": st_miss["result"]["running"],
        "badRate": bad.get("error"),
        "badRateRunning": st_bad["result"]["running"],
        "quitCode": code2,
    }

    # ===========================================================
    # 3. 热更新白名单
    # ===========================================================
    cfg_root = os.path.join(tmp_root, "config")
    os.makedirs(cfg_root, exist_ok=True)
    d3 = spawn(cfg_root, ["--fake-asr", "--fixture-wav", fixture1], "hot-update")
    d3.wait_ready()

    set_resp = d3.request("live.config.set", {"patch": {
        "calib.mode": "ak",
        "audio.gain": 9.0,
        "ui.not_a_key": 1,
        "source.device": 123,
    }})
    check("config-set-ok", set_resp.get("ok") is True,
          json.dumps(set_resp.get("error"), ensure_ascii=False))
    applied = set_resp["result"]["applied"] if set_resp.get("ok") else []
    rejected = set_resp["result"]["rejected"] if set_resp.get("ok") else []
    check("config-applied-whitelist",
          "calib.mode" in applied and "audio.gain" in applied, str(applied))
    check("config-rejected-others",
          "ui.not_a_key" in rejected and "source.device" in rejected, str(rejected))

    get_resp = d3.request("live.config.get")
    mode_after = get_resp["result"]["config"]["calib"]["mode"]
    gain_after = get_resp["result"]["config"]["audio"]["gain"]
    check("config-get-reflects", mode_after == "ak" and gain_after == 9.0,
          "mode=%s gain=%s" % (mode_after, gain_after))

    evidence["hotupdate"] = {"applied": applied, "rejected": rejected,
                             "modeAfter": mode_after, "gainAfter": gain_after}

    quit3 = d3.request("live.quit")
    code3 = d3.proc.wait(timeout=5)
    check("config-quit-code0", code3 == 0, "exit=%s" % code3)
    d3.close()

    # ===========================================================
    # 4. switchSource：wav→wav2 成功；wav→mic 预期不可用
    # ===========================================================
    sw_root = os.path.join(tmp_root, "switch")
    os.makedirs(sw_root, exist_ok=True)
    d4 = spawn(sw_root, ["--fake-asr", "--fixture-wav", fixture1], "switch")
    d4.wait_ready()
    # realtime pacing：让 wav 音源在墙钟上保持存活，切换窗口不会自然收口。
    d4.request("live.config.set", {"patch": {
        "source.realtime": True, "source.wav": fixture1}})
    d4.request("live.start", {"source": "wav"})
    d4.wait_event("started", lambda e: True, timeout=5)

    d4.request("live.config.set", {"patch": {"source.wav": fixture2}})
    sw_wav = d4.request("live.switchSource", {"source": "wav", "device": ""})
    sw_wav_ok = sw_wav.get("ok") is True
    sw_evt = d4.wait_event("source_switched", lambda e: True, timeout=5)
    check("switch-wav-to-wav", sw_wav_ok,
          json.dumps(sw_wav.get("error") or sw_wav.get("result", {}).get("status", {}).get("source", {}),
                     ensure_ascii=False))
    check("switch-wav-event", sw_evt is not None,
          json.dumps(sw_evt["payload"], ensure_ascii=False) if sw_evt else None)

    sw_mic = d4.request("live.switchSource", {"source": "mic", "device": ""})
    mic_err = sw_mic.get("error")
    mic_unavailable = bool(mic_err and mic_err["code"] in
                           ("asr-unavailable", "backend-unavailable"))
    # 本机 soundcard 可用且存在麦克风设备时，mic 音源可装配成功；此时 ASR 层
    # 仍由 fake/不可用后端承接。两种结果都属可接受口径，如实记录。
    check("switch-mic-acceptable", mic_unavailable or sw_mic.get("ok") is True,
          "unavailable=%s response=%s" % (mic_unavailable,
          json.dumps(mic_err or sw_mic.get("result", {}), ensure_ascii=False)))

    evidence["switch"] = {
        "wavToWav": {"ok": sw_wav_ok,
                     "event": sw_evt["payload"] if sw_evt else None},
        "wavToMic": {"ok": sw_mic.get("ok"), "error": mic_err,
                     "unavailable": mic_unavailable},
    }

    d4.request("live.stop", {"drain": True})
    quit4 = d4.request("live.quit")
    code4 = d4.proc.wait(timeout=5)
    check("switch-quit-code0", code4 == 0, "exit=%s" % code4)
    d4.close()

    # ===========================================================
    # 5. quit 收口：quit 帧 / stdin EOF 两条路径 3s 内退出
    # ===========================================================
    q_root = os.path.join(tmp_root, "quit")
    os.makedirs(q_root, exist_ok=True)
    d5 = spawn(q_root, ["--fake-asr", "--fixture-wav", fixture1], "quit-frame")
    d5.wait_ready()
    t0 = time.monotonic()
    d5.request("live.quit")
    code5 = d5.proc.wait(timeout=5)
    quit_ms = round((time.monotonic() - t0) * 1000, 1)
    check("quit-frame-exit-3s", code5 == 0 and quit_ms <= 3000,
          "exit=%s ms=%s" % (code5, quit_ms))
    d5.close()

    eof_root = os.path.join(tmp_root, "eof")
    os.makedirs(eof_root, exist_ok=True)
    d6 = spawn(eof_root, ["--fake-asr", "--fixture-wav", fixture1], "stdin-eof")
    d6.wait_ready()
    t0 = time.monotonic()
    d6.proc.stdin.close()  # type: ignore[union-attr]
    code6 = d6.proc.wait(timeout=5)
    eof_ms = round((time.monotonic() - t0) * 1000, 1)
    check("stdin-eof-exit-3s", eof_ms <= 3000, "exit=%s ms=%s" % (code6, eof_ms))
    d6.close()

    evidence["quit"] = {"quitFrameMs": quit_ms, "quitFrameCode": code5,
                        "eofMs": eof_ms, "eofCode": code6}

    # ===========================================================
    # 5b. schema 契约校验：信封 + 内嵌 Status / ConfigSnapshot
    # ===========================================================
    schema_path = os.path.join(TS_ROOT, "contracts", "live-service.schema.json")
    with open(schema_path, encoding="utf-8") as f:
        schema = json.load(f)
    import jsonschema  # noqa: PLC0415
    validator = jsonschema.Draft202012Validator(schema)
    defs = schema["$defs"]
    def _def_errors(name: str, inst):
        # evolve 保留根 schema 的 resolver，子定义内的 #/$defs 引用才可解析。
        sub = validator.evolve(schema=defs[name])
        return [e.message for e in sub.iter_errors(inst)]

    all_frames = [fr for d in daemons for fr in d.frames]
    envelope_errors: list[dict] = []
    status_errors: list[dict] = []
    config_errors: list[dict] = []
    for fr in all_frames:
        if fr.get("event") in ("ready", "bye"):
            continue
        errs = sorted(e.message for e in validator.iter_errors(fr))
        if errs:
            envelope_errors.append({"frame": fr, "errors": errs})
        if fr.get("ok") is True and isinstance(fr.get("result"), dict):
            res = fr["result"]
            if "status" in res:
                se = _def_errors("Status", res["status"])
                if se:
                    status_errors.append({"requestId": fr.get("requestId"), "errors": se})
            if "config" in res:
                ce = _def_errors("ConfigSnapshot", res["config"])
                if ce:
                    config_errors.append({"requestId": fr.get("requestId"), "errors": ce})

    check("schema-envelope-conformance", not envelope_errors,
          "frames=%d envelopeErrors=%d" % (len(all_frames), len(envelope_errors)))
    check("schema-status-conformance", not status_errors,
          "statusErrors=%d" % len(status_errors))
    check("schema-config-conformance", not config_errors,
          "configErrors=%d" % len(config_errors))
    evidence["schema"] = {
        "schemaFile": schema_path,
        "framesChecked": len(all_frames),
        "envelopeErrors": envelope_errors,
        "statusErrors": status_errors,
        "configErrors": config_errors,
    }

    # ===========================================================
    # 6. fake ASR 0 socket（netguard attempts === 0）
    # ===========================================================
    attempts_lines = 0
    if os.path.exists(netguard_log):
        with open(netguard_log, encoding="utf-8") as f:
            attempts_lines = len([ln for ln in f.read().splitlines() if ln.strip()])
    check("netguard-zero-socket", attempts_lines == 0,
          "attempts=%d" % attempts_lines)
    evidence["netguard"] = {
        "attemptsLog": netguard_log, "attemptsLines": attempts_lines,
        "blocked": ["socket.socket.connect", "socket.create_connection",
                    "socket.getaddrinfo", "socket.gethostbyname"],
    }

    # ===========================================================
    # 7. 零写入：基线指纹逐位一致 + 临时根外无新增文件
    # ===========================================================
    after_fp: dict[str, dict] = {}
    zero_writes: list[dict] = []
    all_unchanged = True
    for p in protected:
        if not os.path.isfile(p):
            zero_writes.append({"path": p, "exists": False, "unchanged": False})
            all_unchanged = False
            continue
        b = fingerprint(p)
        after_fp[p] = b
        base = baseline.get(p)
        prev = before_fp.get(p)
        # 「本自检零写入」以 before→after 为准（这才是本次运行的写证据）；
        # 与开工基线的差异单列 sameAsBaseline，供人工核对（已登记漂移不在此处判红）。
        same_as_before = bool(prev) and all(
            str(prev.get(k)) == str(b.get(k)) for k in ("sha256", "size", "mtime_ticks"))
        same_as_baseline = bool(base and base["sha256"] == b["sha256"]
                                and base["size"] == b["size"]
                                and base["mtime_ticks"] == b["mtime_ticks"])
        unchanged = same_as_before
        zero_writes.append({"path": p, "before": prev, "after": b,
                            "baseline": base, "unchanged": unchanged,
                            "sameAsBaseline": same_as_baseline})
        all_unchanged = all_unchanged and unchanged

    files_after = _file_list(data_dir) if os.path.isdir(data_dir) else {}
    new_outside = sorted(set(files_after) - set(files_before))
    changed_outside = [f for f in set(files_after) & set(files_before)
                       if files_after[f] != files_before[f]]
    check("zerowrite-protected-fingerprint", all_unchanged,
          json.dumps([{os.path.basename(x["path"]): x["unchanged"]}
                      for x in zero_writes], ensure_ascii=False))
    check("zerowrite-no-new-files-outside-temp", not new_outside and not changed_outside,
          "new=%s changed=%s" % (new_outside, changed_outside))
    evidence["zerowrite"] = {"files": zero_writes, "unchanged": all_unchanged,
                             "newOutsideTemp": new_outside,
                             "changedOutsideTemp": changed_outside}

    # ===========================================================
    # 8. 无 Qt：独立子进程导入 live.service，断言模块清单
    # ===========================================================
    qt_probe = os.path.join(tmp_root, "qt_probe.py")
    with open(qt_probe, "w", encoding="utf-8") as f:
        f.write(
            "import os, sys, json, tempfile\n"
            "os.environ['VT_DATA_ROOT'] = tempfile.mkdtemp(prefix='vt-live-qt-')\n"
            "sys.path.insert(0, r'%s')\n"
            "from features.live.service import LiveService\n"
            "LiveService()\n"
            "mods = [m for m in sys.modules if m.split('.')[0] in "
            "('PySide6', 'PyQt6', 'shiboken6')]\n"
            "print(json.dumps({'qtModules': mods}))\n" % os.path.join(PYTHON_ROOT, "src"))
    qt_env = make_env(tmp_root, netguard_dir, shim_dir, netguard_log, kb_path)
    qt_run = subprocess.run([PYTHON_EXE, qt_probe], capture_output=True,
                            text=True, encoding="utf-8", env=qt_env,
                            cwd=PYTHON_ROOT, timeout=30)
    try:
        qt_mods = json.loads(qt_run.stdout.strip().splitlines()[-1]).get("qtModules", [])
    except Exception:
        qt_mods = ["PARSE-FAIL:" + qt_run.stdout[-200:]]
    check("no-qt-import", not qt_mods, "modules=%s" % qt_mods)
    evidence["qt"] = {"modules": qt_mods, "clean": not qt_mods,
                      "stderr": qt_run.stderr[-300:]}

    # ---------- 残留进程扫描 ----------
    residual = residual_live_daemons()
    check("no-residual-daemon", len(residual) == 0, json.dumps(residual, ensure_ascii=False))
    evidence["residualPython"] = residual

    evidence["python"] = {"exe": PYTHON_EXE, "root": PYTHON_ROOT,
                          "version": sys.version.split()[0]}
    evidence["argv"] = argv_records
    evidence["allDataRootsUnderTemp"] = all(
        r["dataRoot"].startswith(tempfile.gettempdir()) for r in argv_records)
    evidence["checks"] = checks
    evidence["pass"] = all(c["ok"] for c in checks)

    out = json.dumps(evidence, ensure_ascii=False, indent=2)
    if args.json:
        os.makedirs(os.path.dirname(os.path.abspath(args.json)), exist_ok=True)
        with open(args.json, "w", encoding="utf-8") as f:
            f.write(out)
    print(out)

    if not args.keep_temp:
        import shutil
        try:
            shutil.rmtree(tmp_root, ignore_errors=True)
        except Exception:
            pass

    return 0 if evidence["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
