# -*- coding: utf-8 -*-
"""校准块进度：修订账本 head 优先、事件流兜底（2026-12-22 重构）。

为什么不再只扫 ``run.events.jsonl``
-----------------------------------
同一 lineage 的 ``run.events.jsonl`` 是追加写的：续跑 / 重启会不断往里追加新
run 的 PLAN、COMMIT 与 ``resume.replay``。当账本（revisions/ledger.jsonl）重建、
回滚或只恢复了一部分块时，历史事件里残留的旧 ``step.finished COMMIT`` 已经
不再有效，但按事件并集统计仍会把它们算进 done——实测 2026-12-22 一校：

* 账本 head 真实 committed = 13（chunk-001..013）；
* 事件并集把旧 run 已作废的 chunk-014..017 / 020 / 021 也算进来 → 18（任务卡）；
* tailer 在 chunk-009 提交时把 9 也加进去 → 19，且 chunk-010..013 因旧 COMMIT
  早已在 done 集合里，连续 5 行日志都打印「19/37 块，51%」。

统计口径（与 ``docs/calib-full-context-ai-plan-2026-12-22.md`` §4.6.2、
``docs/calib-rollback-longrun-final-plan-2026-12-22.md`` §2.5.6 对齐）：

* 轮次目录存在 ``revisions/``（v1.3 账本）时，**唯一权威**是
  ``revisions/plan.json``（块列表 + 每块 cueCount）+ ``revisions/ledger.jsonl``
  折叠出的 head：
    - ``chunkDone`` = 当前计划内 ``status == committed`` 的块数（去重）；
    - ``cueDone`` = 这些已提交块的 ``cueCount`` 之和（``cueTotal`` = 全部块之和）；
    - ``revision.rollback`` / ``rollback`` 事务让受影响块退出 done，被标记 stale
      的块也不再算 committed。
  历史事件流（含 ``resume.replay``、旧 run 的 COMMIT）不参与计数。
* 没有 ``revisions/`` 目录的旧任务回退解析 ``run.events.jsonl``：PLAN 定
  total/planIds，COMMIT 按当前计划过滤去重，rollback 回退。

daemon 的任务快照与 ``_CalibEventTailer`` 的流水线日志共用本模块，保证
「卡片上的 n/总数」与「日志里的 n/总数」永远同源、同一时刻一致。
"""
from __future__ import annotations

import json
import os
from typing import Any

#: 读 ``revisions`` 时顺序检查的文件（用于签名 / 失效判断）
_REVISION_FILES = ("plan.json", "ledger.jsonl", "session.json")

#: 单块事务类型：写入正文并让该块成为 committed（与 calib_ledger._fold_transactions 对齐）
_COMMIT_KINDS = ("commit", "replaceChunk", "repair")


def empty_progress(source: str = "none") -> dict[str, Any]:
    """空进度（没有血缘 / 目录不可读 / 尚未规划）。每次返回新 dict。"""
    return {
        "source": source,
        "chunkDone": 0,
        "chunkTotal": 0,
        "cueDone": 0,
        "cueTotal": 0,
        "chunkSkipped": 0,
        "revision": 0,
        "planHash": "",
        "doneIds": [],
        "planIds": [],
        "cueCounts": {},
    }


# ---------------------------------------------------------------------------
# 轮次目录定位
# ---------------------------------------------------------------------------
def _round_mtime(round_dir: str) -> float:
    """轮次目录最近活动时间：事件文件与账本/计划文件里最新的 mtime。"""
    best = -1.0
    candidates = (
        ("run.events.jsonl",),
        ("revisions", "ledger.jsonl"),
        ("revisions", "plan.json"),
        ("revisions", "session.json"),
    )
    for rel in candidates:
        try:
            mtime = os.path.getmtime(os.path.join(round_dir, *rel))
        except OSError:
            continue
        if mtime > best:
            best = mtime
    return best


def find_latest_round_dir(lineage_dir: str) -> str:
    """lineage 目录下取最近活动的 ``R*`` 轮次目录；不存在返回空串。"""
    if not lineage_dir:
        return ""
    try:
        names = os.listdir(lineage_dir)
    except OSError:
        return ""
    best_dir, best_mtime = "", -1.0
    for name in names:
        if not name.startswith("R"):
            continue
        path = os.path.join(lineage_dir, name)
        if not os.path.isdir(path):
            continue
        mtime = _round_mtime(path)
        if mtime > best_mtime:
            best_mtime, best_dir = mtime, path
    return best_dir


# ---------------------------------------------------------------------------
# 账本优先（v1.3）
# ---------------------------------------------------------------------------
def _has_revisions(work_dir: str) -> bool:
    rev_dir = os.path.join(work_dir, "revisions")
    if not os.path.isdir(rev_dir):
        return False
    for name in _REVISION_FILES:
        if os.path.exists(os.path.join(rev_dir, name)):
            return True
    return False


def _read_plan(plan_path: str) -> dict[str, Any] | None:
    """读 revisions/plan.json；缺失/损坏/无块返回 None。"""
    try:
        with open(plan_path, "r", encoding="utf-8", errors="replace") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    chunks = data.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        return None
    plan_ids: list[str] = []
    cue_counts: dict[str, int] = {}
    for chunk in chunks:
        if not isinstance(chunk, dict):
            continue
        cid = str(chunk.get("chunkId") or "")
        if not cid:
            continue
        plan_ids.append(cid)
        try:
            count = int(chunk.get("cueCount") or 0)
        except (TypeError, ValueError):
            count = 0
        if count <= 0:
            try:
                count = max(0, int(chunk.get("endIndex") or 0)
                            - int(chunk.get("startIndex") or 0) + 1)
            except (TypeError, ValueError):
                count = 0
        cue_counts[cid] = count
    if not plan_ids:
        return None
    return {
        "planIds": plan_ids,
        "chunkTotal": len(plan_ids),
        "cueCounts": cue_counts,
        "cueTotal": sum(cue_counts.values()),
        "planHash": str(data.get("planHash") or ""),
    }


def fold_ledger(ledger_path: str) -> tuple[dict[str, str], int]:
    """折叠 ``revisions/ledger.jsonl`` 的块状态。

    返回 ``({chunkId: committed|skipped|pending|rolledBack|stale}, head_rev)``。
    口径与 ``python/calib_ledger.py::_fold_transactions`` 一致；容忍崩溃残留的
    尾半行 / 坏行（跳过不抛异常），并发读取时最多滞后一条事务。
    """
    status: dict[str, str] = {}
    revision = 0
    try:
        fh = open(ledger_path, "r", encoding="utf-8", errors="replace")
    except OSError:
        return status, revision
    with fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                tx = json.loads(line)
            except ValueError:
                continue
            if not isinstance(tx, dict):
                continue
            try:
                revision = max(revision, int(tx.get("rev") or 0))
            except (TypeError, ValueError):
                pass
            kind = str(tx.get("kind") or "")
            cid = str(tx.get("chunkId") or "")
            if kind in _COMMIT_KINDS:
                if cid:
                    status[cid] = "committed"
            elif kind == "skip":
                if cid and status.get(cid) != "committed":
                    status[cid] = "skipped"
            elif kind == "rollback":
                resume_after = bool(tx.get("resumeAfter"))
                for item in tx.get("affectedChunks") or []:
                    key = str(item)
                    if key:
                        status[key] = "pending" if resume_after else "rolledBack"
                for item in tx.get("staleChunks") or []:
                    key = str(item)
                    if key and status.get(key) == "committed":
                        status[key] = "stale"
    return status, revision


def _ledger_progress(work_dir: str) -> dict[str, Any]:
    """以 revisions/plan.json + ledger.jsonl 为权威计算进度。"""
    rev_dir = os.path.join(work_dir, "revisions")
    prog = empty_progress("ledger")
    plan = _read_plan(os.path.join(rev_dir, "plan.json"))
    if plan is None:
        return prog
    statuses, revision = fold_ledger(os.path.join(rev_dir, "ledger.jsonl"))
    cue_counts: dict[str, int] = plan["cueCounts"]
    done_ids = [cid for cid in plan["planIds"] if statuses.get(cid) == "committed"]
    skipped = sum(1 for cid in plan["planIds"] if statuses.get(cid) == "skipped")
    prog.update({
        "chunkDone": len(done_ids),
        "chunkTotal": plan["chunkTotal"],
        "cueDone": sum(int(cue_counts.get(cid) or 0) for cid in done_ids),
        "cueTotal": plan["cueTotal"],
        "chunkSkipped": skipped,
        "revision": revision,
        "planHash": plan["planHash"],
        "doneIds": done_ids,
        "planIds": list(plan["planIds"]),
        "cueCounts": dict(cue_counts),
    })
    return prog


# ---------------------------------------------------------------------------
# 事件流兜底（没有账本的旧任务）
# ---------------------------------------------------------------------------
def _events_progress(events_path: str) -> dict[str, Any]:
    prog = empty_progress("events")
    try:
        fh = open(events_path, "r", encoding="utf-8", errors="replace")
    except OSError:
        return empty_progress("none")
    done: set[str] = set()
    skipped: set[str] = set()
    plan_ids: set[str] = set()
    cue_counts: dict[str, int] = {}
    total = 0
    current_gen = None
    with fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue                      # 损坏行跳过，与 runner 的读法一致
            if not isinstance(event, dict):
                continue
            etype = event.get("type")
            state = event.get("state")
            data = event.get("data") if isinstance(event.get("data"), dict) else {}
            if etype == "step.finished" and state == "PLAN":
                chunks = data.get("chunks")
                if not isinstance(chunks, list):
                    continue
                new_gen = data.get("generation")
                new_ids = {
                    str(c.get("chunkId"))
                    for c in chunks
                    if isinstance(c, dict) and c.get("chunkId")
                }
                if (new_gen is not None and current_gen is not None and new_gen != current_gen) or (
                    plan_ids and new_ids and new_ids != plan_ids
                ):
                    done = {cid for cid in done if cid in new_ids}
                    skipped = {cid for cid in skipped if cid in new_ids}
                current_gen = new_gen
                plan_ids = new_ids
                total = len(chunks)
                cue_counts = {}
                for chunk in chunks:
                    if isinstance(chunk, dict) and chunk.get("chunkId"):
                        try:
                            cue_counts[str(chunk["chunkId"])] = int(chunk.get("cueCount") or 0)
                        except (TypeError, ValueError):
                            cue_counts[str(chunk["chunkId"])] = 0
            elif etype == "step.finished" and state == "COMMIT":
                # chunkId 在事件顶层（runner 的 append 形状），不在 data 里。
                chunk_id = event.get("chunkId") or data.get("chunkId")
                if chunk_id:
                    cid = str(chunk_id)
                    if not plan_ids or cid in plan_ids:
                        done.add(cid)
            elif etype in ("rollback.finished", "revision.rollback"):
                affected = data.get("affectedChunks") or []
                if isinstance(affected, list):
                    for cid in affected:
                        done.discard(str(cid))
                cid_top = event.get("chunkId") or data.get("chunkId")
                if cid_top:
                    done.discard(str(cid_top))
            elif etype == "chunk.skipped":
                chunk_id = event.get("chunkId") or data.get("chunkId")
                if chunk_id and (not plan_ids or str(chunk_id) in plan_ids):
                    skipped.add(str(chunk_id))
    if plan_ids:
        done = {cid for cid in done if cid in plan_ids}
    skipped = {cid for cid in skipped if cid not in done}
    if total:
        done_ids = [cid for cid in plan_ids if cid in done] if plan_ids else sorted(done)
        chunk_done = len(done)
        cue_done = sum(int(cue_counts.get(cid) or 0) for cid in done)
        skipped_count = len(skipped)
    else:
        done_ids = []
        chunk_done = 0
        cue_done = 0
        skipped_count = 0
    prog.update({
        "chunkDone": chunk_done,
        "chunkTotal": total,
        "cueDone": cue_done,
        "cueTotal": sum(cue_counts.values()),
        "chunkSkipped": skipped_count,
        "revision": 0,
        "planHash": "",
        "doneIds": done_ids,
        "planIds": sorted(plan_ids),
        "cueCounts": cue_counts,
    })
    return prog


# ---------------------------------------------------------------------------
# 对外入口
# ---------------------------------------------------------------------------
def _state_signature(work_dir: str) -> tuple:
    """用于缓存失效判断的文件签名（mtime_ns + size，不读内容）。"""
    rev_dir = os.path.join(work_dir, "revisions")
    parts: list[tuple] = [("revdir", os.path.isdir(rev_dir))]
    for name in _REVISION_FILES:
        try:
            st = os.stat(os.path.join(rev_dir, name))
            parts.append((name, st.st_mtime_ns, st.st_size))
        except OSError:
            parts.append((name, 0, 0))
    try:
        st = os.stat(os.path.join(work_dir, "run.events.jsonl"))
        parts.append(("events", st.st_mtime_ns, st.st_size))
    except OSError:
        parts.append(("events", 0, 0))
    return tuple(parts)


def read_progress(work_dir: str, cache: dict | None = None) -> dict[str, Any]:
    """读取一个校准轮次目录（``.../lineage/<id>/<round>``）的块进度。

    ``cache`` 为可选的 ``{work_dir: (signature, progress)}`` 字典：文件签名
    （各候选文件的 mtime_ns/size）不变时直接命中，不重读文件。任何异常都退化
    为 ``empty_progress()``，绝不影响调用方。
    """
    if not work_dir:
        return empty_progress()
    try:
        signature = _state_signature(work_dir)
    except Exception:  # noqa: BLE001
        return empty_progress()
    if cache is not None:
        hit = cache.get(work_dir)
        if isinstance(hit, tuple) and len(hit) == 2 and hit[0] == signature and isinstance(hit[1], dict):
            return hit[1]
    try:
        if _has_revisions(work_dir):
            prog = _ledger_progress(work_dir)
        else:
            prog = _events_progress(os.path.join(work_dir, "run.events.jsonl"))
    except Exception:  # noqa: BLE001
        prog = empty_progress()
    if cache is not None:
        if len(cache) >= 32:
            cache.clear()
        cache[work_dir] = (signature, prog)
    return prog