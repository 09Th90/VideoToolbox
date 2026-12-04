#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""TS 侧同步桥（唯一入口，被 Electron 主进程以子进程方式调用）。

职责：把两条独立通道包成五个子命令，统一输出一个 JSON 信封，过程日志全部走 stderr。
**不复制任何同步逻辑**：校准知识一律调 ``calib_core.sync``，声纹一律调
``features/voiceprint/voiceprint_sync.py``（按文件路径加载，兼容打包位）。

用法：
    python sync_bridge.py status
    python sync_bridge.py calib-pull     # 拉取 + 合并 + 落地（内部会补传本机留档）
    python sync_bridge.py calib-push     # 把学习库 confirmed 候选导出并上传
    python sync_bridge.py vp-pull        # 声纹：推待传 + 拉取 + 合并落地
    python sync_bridge.py vp-push        # 声纹：只推待传队列

环境变量：
    VT_CALIB_ENGINE_ROOT  引擎根（优先）
    VT_PYTHON_ROOT        引擎根（次选）
    VT_APP_BASE           打包基线目录（其下有 python-engine/）
    VT_DATA_ROOT          数据根（缺省读 <引擎根>/data_dir.txt，再缺省引擎根）
    VT_NO_CALIB_SYNC=1    关闭校准通道（引擎自身门禁，原样透传）
    VT_NO_VP_SYNC=1       关闭声纹通道（同上）

退出码恒为 0：成功/失败都靠信封里的 ok 字段判定，避免 Windows 下异常码被上层误判。
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path

COMMANDS = ("status", "calib-pull", "calib-push", "vp-pull", "vp-push")


class SyncError(Exception):
    """带错误码的可读失败（不打印堆栈给上层）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class _StdoutGuard:
    """把 stdout 临时改道到 stderr：引擎的 print 不得污染 JSON 信封。"""

    def __enter__(self):
        self._saved = sys.stdout
        sys.stdout = sys.stderr
        return self

    def __exit__(self, *_exc):
        sys.stdout = self._saved
        return False


def _text(name: str) -> str:
    return (os.environ.get(name) or "").strip().strip('"')


def _engine_candidates():
    """引擎根候选：环境变量 > 仓同级旧工程 > 打包 python-engine。"""
    out = []
    for key in ("VT_CALIB_ENGINE_ROOT", "VT_PYTHON_ROOT"):
        value = _text(key)
        if value:
            out.append(("env:" + key, Path(value)))
    # 本文件在 <TS 仓>/python/ 下：parents[2] = 软件开发目录，旧工程与其同级
    here = Path(__file__).resolve()
    out.append(("sibling", here.parents[2] / "视频工具箱"))
    base = _text("VT_APP_BASE")
    if base:
        out.append(("packaged", Path(base) / "python-engine"))
    return out


def _resolve_engine():
    """返回 (引擎根, 可 import 的 sys.path 目录)。"""
    for label, root in _engine_candidates():
        if (root / "src" / "calib_core" / "__init__.py").is_file():
            return root, root / "src", label
        if (root / "calib_core" / "__init__.py").is_file():
            return root, root, label
    raise SyncError(
        "engine-not-found",
        "未找到 calib_core：请设置 VT_PYTHON_ROOT，或确保相邻目录/打包 python-engine 可用。",
    )


def _resolve_data_root(engine_root: Path) -> Path:
    """数据根口径与 calib_core.sync._kb_data_root 一致。"""
    explicit = _text("VT_DATA_ROOT")
    if explicit:
        return Path(explicit).resolve()
    pointer = engine_root / "data_dir.txt"
    try:
        if pointer.is_file():
            value = pointer.read_text(encoding="utf-8-sig").strip().strip('"')
            if value:
                path = Path(value)
                return (path if path.is_absolute() else engine_root / path).resolve()
    except OSError:
        pass
    return engine_root.resolve()


def _pre_remote_state(data_root: Path) -> dict:
    """**导入引擎之前**记录远端是否真的存在。

    原因（2026-12-03 实测）：旧引擎的 `voiceprint_sync.status()` 会顺手
    `_ensure_dirs()`，把 `<数据根>/data/calib_sync_remote` 建成空目录。
    若先调 status 再判断，就会把"远端未挂载"误判成"远端为空"，拉取假装成功。
    这里在进程刚启动、任何引擎模块未导入时取真值，后续一律以它为准。
    """
    sync_root = _text("VT_SYNC_ROOT")
    calib_root = Path(sync_root).resolve() if sync_root else data_root / "data" / "calib_sync_remote"
    vp_root = _text("VT_VP_SYNC_ROOT")
    vp_base = Path(vp_root).resolve() if vp_root else calib_root
    return {
        "calibRoot": str(calib_root),
        "calibExists": calib_root.is_dir(),
        "vpRoot": str(vp_base),
        "vpInboxExists": (vp_base / "vp_inbox").is_dir(),
    }


def _count_applied(local_dir: Path) -> dict:
    """applied.json / conflict.json 的条目数（只读，不存在记 0）。"""
    out = {"applied": 0, "conflicts": 0}
    for key, name in (("applied", "applied.json"), ("conflicts", "conflict.json")):
        path = local_dir / name
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict):
            entries = data.get("entries")
            if key == "applied" and isinstance(entries, dict):
                out[key] = len(entries)
            conflicts = data.get("conflicts")
            if key == "conflicts" and isinstance(conflicts, dict):
                out[key] = len(conflicts)
    return out


def _load_calib_sync(src_dir: Path):
    if str(src_dir) not in sys.path:
        sys.path.insert(0, str(src_dir))
    from calib_core import sync as calib_sync  # noqa: PLC0415 - 懒导入

    return calib_sync


def _load_vp_sync(engine_root: Path, src_dir: Path):
    """按文件路径加载 voiceprint_sync（开发位 src/features/... 与打包位 voiceprint/ 都认）。"""
    candidates = [
        src_dir / "features" / "voiceprint" / "voiceprint_sync.py",
        engine_root / "voiceprint" / "voiceprint_sync.py",
    ]
    for path in candidates:
        if not path.is_file():
            continue
        spec = importlib.util.spec_from_file_location("vt_voiceprint_sync", str(path))
        if spec is None or spec.loader is None:
            continue
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module, path
    raise SyncError(
        "vp-module-missing",
        "引擎缺少声纹同步模块（voiceprint_sync.py）；安装包请确认 python-engine/voiceprint 已随包。",
    )


def _calib_status(calib_sync, data_root: Path, pre: dict | None = None) -> dict:
    cfg = calib_sync._sync_cfg()
    local_dir = Path(calib_sync._sync_local_dir())
    root = Path(calib_sync._sync_root(cfg))
    remote_ok = root.is_dir()
    # 默认远端位以导入前的真值为准，别被引擎顺手建的空目录骗过去。
    if pre and str(root) == pre.get("calibRoot"):
        remote_ok = bool(pre.get("calibExists"))
    files = calib_sync._sync_inbox_files(root) if remote_ok else []
    meta: dict = {}
    baseline: dict = {}
    if remote_ok:
        meta, baseline = calib_sync._sync_read_baseline(root)
    counts = _count_applied(local_dir)
    kb_path = Path(calib_sync._learned_kb_path())
    kb_confirmed = 0
    if kb_path.is_file():
        try:
            kb = json.loads(kb_path.read_text(encoding="utf-8"))
            candidates = kb.get("candidates") if isinstance(kb, dict) else None
            if isinstance(candidates, dict):
                kb_confirmed = sum(
                    1 for c in candidates.values()
                    if isinstance(c, dict) and c.get("status") == "confirmed"
                )
        except (OSError, ValueError):
            kb_confirmed = 0
    ledger = 0
    ledger_path = local_dir / "pushed_ids.json"
    if ledger_path.is_file():
        try:
            pushed = json.loads(ledger_path.read_text(encoding="utf-8"))
            ledger = len(pushed) if isinstance(pushed, list) else 0
        except (OSError, ValueError):
            ledger = 0
    return {
        "available": True,
        "enabled": bool(calib_sync._sync_enabled()),
        "mode": calib_sync._sync_env_mode(),
        "disabledByEnv": bool(_text("VT_NO_CALIB_SYNC") or _text("VT_NO_SYNC")),
        "clientId": str(cfg.get("client_id") or ""),
        "lastSeq": str(cfg.get("last_seq") or ""),
        "syncRoot": str(root),
        "remoteOk": remote_ok,
        "inboxFiles": len(files),
        "baselineSeq": int(meta.get("seq") or 0),
        "baselineEntries": len(baseline or {}),
        "appliedEntries": counts["applied"],
        "conflicts": counts["conflicts"],
        "kbPath": str(kb_path),
        "kbConfirmed": kb_confirmed,
        "pushedLedger": ledger,
        "dataRoot": str(data_root),
    }


def _vp_status(engine_root: Path, src_dir: Path) -> dict:
    try:
        module, path = _load_vp_sync(engine_root, src_dir)
    except SyncError as exc:
        return {"available": False, "reason": exc.message, "code": exc.code}
    try:
        detail = module.status()
    except Exception as exc:  # noqa: BLE001 - 状态读取失败也要给出可读原因
        return {"available": False, "reason": "%s: %s" % (type(exc).__name__, exc), "code": "vp-status-failed"}
    detail = dict(detail or {})
    detail["available"] = True
    detail["modulePath"] = str(path)
    detail["disabledByEnv"] = bool(_text("VT_NO_VP_SYNC"))
    return detail


def _cleanup_phantom_remote(pre: dict) -> None:
    """status 只读语义：引擎读取时建出来的空远端目录要清掉，否则下一次
    pull 会把它当成"远端已挂载"而假装成功。只删空目录，绝不递归删内容。"""
    if pre.get("calibExists"):
        return
    root = Path(pre.get("calibRoot") or "")
    if not root.is_dir():
        return
    for sub in (root / "inbox", root / "vp_inbox"):
        try:
            if sub.is_dir() and not any(sub.iterdir()):
                sub.rmdir()
        except OSError:
            pass
    try:
        if not any(root.iterdir()):
            root.rmdir()
    except OSError:
        pass


def _cmd_status(engine_root, src_dir, data_root, pre) -> dict:
    payload: dict = {"engineRoot": str(engine_root), "dataRoot": str(data_root)}
    try:
        calib_sync = _load_calib_sync(src_dir)
        payload["calib"] = _calib_status(calib_sync, data_root, pre)
    except Exception as exc:  # noqa: BLE001
        payload["calib"] = {
            "available": False,
            "reason": "%s: %s" % (type(exc).__name__, exc),
            "code": "calib-status-failed",
        }
    payload["voiceprint"] = _vp_status(engine_root, src_dir)
    return payload


def _cmd_calib_pull(engine_root, src_dir, data_root, pre) -> dict:
    calib_sync = _load_calib_sync(src_dir)
    if _text("VT_NO_CALIB_SYNC") or _text("VT_NO_SYNC"):
        raise SyncError("disabled", "校准同步已被 VT_NO_CALIB_SYNC / VT_NO_SYNC 关闭。")
    root = Path(calib_sync._sync_root(calib_sync._sync_cfg()))
    if str(root) == pre.get("calibRoot") and not pre.get("calibExists"):
        raise SyncError("remote-unavailable", "远端不可用：%s 不存在（离线时请保持静默跳过）。" % root)
    if not root.is_dir():
        raise SyncError("remote-unavailable", "远端不可用：%s 不存在（离线时请保持静默跳过）。" % root)
    ok = bool(calib_sync._cmd_kb_sync(quiet=True))
    if not ok:
        raise SyncError("gate-rejected", "拉取未完成：三道门拒绝或远端读取失败，详见 calib_sync.log。")
    data = _cmd_status(engine_root, src_dir, data_root, pre)
    data["calib"]["pulled"] = True
    return data


def _cmd_calib_push(engine_root, src_dir, data_root, pre) -> dict:
    calib_sync = _load_calib_sync(src_dir)
    if _text("VT_NO_CALIB_SYNC") or _text("VT_NO_SYNC"):
        raise SyncError("disabled", "上传已被 VT_NO_CALIB_SYNC / VT_NO_SYNC 关闭。")
    kb_path = Path(calib_sync._learned_kb_path())
    if not kb_path.is_file():
        raise SyncError("kb-missing", "学习库不存在：%s" % kb_path)
    ok = bool(calib_sync._cmd_kb_push(learned=str(kb_path)))
    data = _cmd_status(engine_root, src_dir, data_root, pre)
    data["calib"]["uploaded"] = ok
    return data


def _cmd_vp_pull(engine_root, src_dir, data_root, pre) -> dict:
    if _text("VT_NO_VP_SYNC"):
        raise SyncError("disabled", "声纹同步已被 VT_NO_VP_SYNC 关闭。")
    module, path = _load_vp_sync(engine_root, src_dir)
    ok = bool(module.sync(quiet=True))
    data = _cmd_status(engine_root, src_dir, data_root, pre)
    data["voiceprint"]["synced"] = ok
    if not pre.get("vpInboxExists") and data["voiceprint"].get("remote_files", 0) == 0:
        raise SyncError(
            "remote-unavailable",
            "声纹远端不可用：%s\\vp_inbox 不存在（引擎会在读取时建空目录，已按导入前真值判定）。"
            % pre.get("vpRoot", ""),
        )
    return data


def _cmd_vp_push(engine_root, src_dir, data_root, pre) -> dict:
    if _text("VT_NO_VP_SYNC"):
        raise SyncError("disabled", "声纹上传已被 VT_NO_VP_SYNC 关闭。")
    module, path = _load_vp_sync(engine_root, src_dir)
    module.push(quiet=True)
    data = _cmd_status(engine_root, src_dir, data_root, pre)
    data["voiceprint"]["pushed"] = True
    return data


def main(argv) -> int:
    command = (argv[0] if argv else "status").strip().lower()
    envelope: dict = {"ok": False, "command": command}
    if command not in COMMANDS:
        envelope.update({"code": "bad-command", "error": "未知子命令：%s（可选 %s）" % (command, " / ".join(COMMANDS))})
        sys.stdout.write(json.dumps(envelope, ensure_ascii=False))
        return 0

    try:
        with _StdoutGuard() as guard:
            engine_root, src_dir, source = _resolve_engine()
            data_root = _resolve_data_root(engine_root)
            # 必须在任何引擎模块导入前取远端真值（引擎读取时会建空目录）。
            pre = _pre_remote_state(data_root)
            if command == "status":
                data = _cmd_status(engine_root, src_dir, data_root, pre)
                _cleanup_phantom_remote(pre)
            elif command == "calib-pull":
                data = _cmd_calib_pull(engine_root, src_dir, data_root, pre)
            elif command == "calib-push":
                data = _cmd_calib_push(engine_root, src_dir, data_root, pre)
            elif command == "vp-pull":
                data = _cmd_vp_pull(engine_root, src_dir, data_root, pre)
            else:
                data = _cmd_vp_push(engine_root, src_dir, data_root, pre)
            envelope.update({"ok": True, "engineSource": source, "data": data})
    except SyncError as exc:
        envelope.update({"code": exc.code, "error": exc.message})
    except Exception as exc:  # noqa: BLE001 - 任何异常都转成可读信封
        envelope.update({"code": "unexpected", "error": "%s: %s" % (type(exc).__name__, exc)})

    # 此时 _StdoutGuard 已退出，sys.stdout 恢复为真实 stdout。
    sys.stdout.write(json.dumps(envelope, ensure_ascii=False))
    sys.stdout.write("\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    # 信封固定 UTF-8：中文路径不得跟随系统 ANSI 码页，落单代理字符按替换字符输出。
    for _stream in (sys.stdout, sys.stderr):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            pass
    raise SystemExit(main(sys.argv[1:]))
