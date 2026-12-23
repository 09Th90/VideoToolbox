#!/usr/bin/env python3
"""VT Calibration Ledger — append-only, cue-level revision ledger.

Implements the v1.3 rollback & long-run design:
- <workDir>/revisions/session.json   # immutable session identity + planHash
- <workDir>/revisions/plan.json      # persisted chunk plan (+ optional volumes)
- <workDir>/revisions/ledger.jsonl   # single source of truth (append-only JSONL)
- <workDir>/revisions/history/       # optional rotated output SRT snapshots

Design invariants:
- Single line JSON per transaction, flushed + fsynced on every write.
- On startup, a truncated trailing line is safely ignored.
- Rollback appends a reverse transaction; history is never deleted.
- State folding is pure and deterministic (<100ms for 10k cues).
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

LEDGER_SCHEMA = 1
DEFAULT_HISTORY_KEEP = 5
VALID_TX_KINDS = ("commit", "replaceChunk", "skip", "rollback", "repair")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def short_hash(text: str, length: int = 8) -> str:
    return sha256_text(text)[:length]


def compute_plan_hash(chunks: list[dict[str, Any]], base_sha256: str) -> str:
    compact = [
        {
            "chunkId": c.get("chunkId"),
            "startIndex": c.get("startIndex"),
            "endIndex": c.get("endIndex"),
            "cueCount": c.get("cueCount"),
            "textHash": c.get("textHash"),
            "volumeId": c.get("volumeId"),
        }
        for c in chunks
    ]
    payload = json.dumps({"baseSha256": base_sha256, "chunks": compact}, ensure_ascii=False, sort_keys=True)
    return f"sha256:{sha256_text(payload)}"


def compute_state_token(plan_hash: str, chunk_id: str, cue_texts: list[tuple[int, str]]) -> str:
    """Compute a concurrency token scoped strictly to a single chunk's current cue texts."""
    lines = [f"{plan_hash}|{chunk_id}"]
    for idx, text in cue_texts:
        lines.append(f"{idx}:{sha256_text(text)[:16]}")
    return sha256_text("\n".join(lines))[:32]


def atomic_write_text(target: Path, text: str, encoding: str = "utf-8") -> None:
    """Atomically write text via temp file + flush + fsync + os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding=encoding, newline="") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(str(tmp_path), str(target))
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def backup_history_output(
    out_path: Path,
    history_dir: Path,
    revision: int,
    keep: int = DEFAULT_HISTORY_KEEP,
) -> Path | None:
    """Copy an existing valid output file into revisions/history/ before overwriting."""
    if not out_path.exists() or not out_path.is_file():
        return None
    try:
        raw = out_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    digest = sha256_text(raw)[:8]
    history_dir.mkdir(parents=True, exist_ok=True)
    dest = history_dir / f"output-{revision:06d}-{digest}.srt"
    if not dest.exists():
        atomic_write_text(dest, raw)
    # Rotate older snapshots (never touch ledger.jsonl)
    if keep > 0:
        snaps = sorted(history_dir.glob("output-*.srt"), key=lambda p: p.name)
        for old in snaps[:-keep]:
            try:
                old.unlink(missing_ok=True)
            except OSError:
                pass
    return dest


@dataclass
class FoldedState:
    revision: int = 0
    # cue_index -> current overridden text (only cues that differ from or were written over base)
    cue_texts: dict[int, str] = field(default_factory=dict)
    # cue_index -> txId that last wrote this cue
    last_tx: dict[int, str] = field(default_factory=dict)
    # cue_index -> chunkId that last wrote this cue
    last_chunk: dict[int, str] = field(default_factory=dict)
    # cue_index -> rev that last wrote this cue
    last_rev: dict[int, int] = field(default_factory=dict)
    # cue_index -> write count
    cue_version: dict[int, int] = field(default_factory=dict)
    # chunkId -> status: 'pending' | 'committed' | 'skipped' | 'rolledBack' | 'stale'
    chunk_status: dict[str, str] = field(default_factory=dict)
    # chunkId -> latest rev touching this chunk
    chunk_rev: dict[str, int] = field(default_factory=dict)
    # chunkId -> content hash of the chunk's latest commit
    chunk_content_hash: dict[str, str] = field(default_factory=dict)
    # chunkId -> {cueIndex: text_before_first_commit_in_current_cycle}
    chunk_first_before: dict[str, dict[int, str]] = field(default_factory=dict)
    # idempotencyKey -> saved response payload
    idempotency: dict[str, dict[str, Any]] = field(default_factory=dict)
    # txId -> rev that superseded it (for force rollbacks)
    superseded_by: dict[str, int] = field(default_factory=dict)
    # txId -> tx dict
    tx_by_id: dict[str, dict[str, Any]] = field(default_factory=dict)


def _fold_transactions(
    base_cues: dict[int, str],
    txs: list[dict[str, Any]],
    up_to_rev: int | None = None,
) -> FoldedState:
    state = FoldedState()
    for tx in txs:
        rev = int(tx.get("rev") or 0)
        if up_to_rev is not None and rev > up_to_rev:
            break
        kind = str(tx.get("kind") or "")
        tx_id = str(tx.get("txId") or "")
        chunk_id = str(tx.get("chunkId") or "")
        state.revision = max(state.revision, rev)
        if tx_id:
            state.tx_by_id[tx_id] = tx

        idem = tx.get("idempotencyKey")
        if idem and isinstance(tx.get("resultPayload"), dict):
            state.idempotency[str(idem)] = tx["resultPayload"]

        if kind in ("commit", "replaceChunk", "repair"):
            before_pairs = tx.get("before") or []
            after_pairs = tx.get("after") or []
            if chunk_id and chunk_id not in state.chunk_first_before:
                state.chunk_first_before[chunk_id] = {}
            for pair in before_pairs:
                if len(pair) == 2 and chunk_id:
                    idx = int(pair[0])
                    if idx not in state.chunk_first_before[chunk_id]:
                        state.chunk_first_before[chunk_id][idx] = str(pair[1])
            for pair in after_pairs:
                if len(pair) == 2:
                    idx = int(pair[0])
                    text = str(pair[1])
                    state.cue_texts[idx] = text
                    state.last_tx[idx] = tx_id
                    state.last_chunk[idx] = chunk_id
                    state.last_rev[idx] = rev
                    state.cue_version[idx] = state.cue_version.get(idx, 0) + 1
            if chunk_id and kind in ("commit", "replaceChunk"):
                state.chunk_status[chunk_id] = "committed"
                state.chunk_rev[chunk_id] = rev
                if tx.get("contentHash"):
                    state.chunk_content_hash[chunk_id] = str(tx["contentHash"])
                # Clear stale flag when explicitly re-committed
            elif chunk_id and kind == "repair":
                # Repair writes cue text; does not downgrade a committed chunk
                if state.chunk_status.get(chunk_id) != "committed":
                    state.chunk_status[chunk_id] = "committed"
                state.chunk_rev[chunk_id] = rev

        elif kind == "skip":
            if chunk_id:
                if state.chunk_status.get(chunk_id) != "committed":
                    state.chunk_status[chunk_id] = "skipped"
                state.chunk_rev[chunk_id] = rev

        elif kind == "rollback":
            after_pairs = tx.get("after") or []
            for pair in after_pairs:
                if len(pair) == 2:
                    idx = int(pair[0])
                    text = str(pair[1])
                    base_val = base_cues.get(idx)
                    if base_val is not None and text == base_val:
                        state.cue_texts.pop(idx, None)
                    else:
                        state.cue_texts[idx] = text
                    state.last_tx[idx] = tx_id
                    state.last_chunk[idx] = chunk_id or "rollback"
                    state.last_rev[idx] = rev
                    state.cue_version[idx] = state.cue_version.get(idx, 0) + 1

            for sup_tx_id in tx.get("supersedes") or []:
                state.superseded_by[str(sup_tx_id)] = rev

            resume_after = bool(tx.get("resumeAfter"))
            for cid in tx.get("affectedChunks") or []:
                cid_str = str(cid)
                state.chunk_status[cid_str] = "pending" if resume_after else "rolledBack"
                state.chunk_rev[cid_str] = rev
                state.chunk_first_before.pop(cid_str, None)

            for cid in tx.get("staleChunks") or []:
                cid_str = str(cid)
                if state.chunk_status.get(cid_str) == "committed":
                    state.chunk_status[cid_str] = "stale"

    return state


class RevisionLedger:
    """Thread-safe, crash-safe append-only revision ledger for a calibration workDir."""

    def __init__(self, work_dir: Path, base_cues: dict[int, str]) -> None:
        self.work_dir = work_dir
        self.revisions_dir = work_dir / "revisions"
        self.session_file = self.revisions_dir / "session.json"
        self.plan_file = self.revisions_dir / "plan.json"
        self.ledger_file = self.revisions_dir / "ledger.jsonl"
        self.history_dir = self.revisions_dir / "history"
        self.base_cues = dict(base_cues)
        self._lock = threading.Lock()
        self.session_meta: dict[str, Any] = {}
        self.plan_data: dict[str, Any] | None = None
        self.transactions: list[dict[str, Any]] = []
        self.head: FoldedState = FoldedState()
        self.resumed: bool = False
        self.dropped_partial_lines: int = 0

    def _load_transactions_unlocked(self) -> list[dict[str, Any]]:
        txs: list[dict[str, Any]] = []
        self.dropped_partial_lines = 0
        if not self.ledger_file.exists():
            return txs
        raw = self.ledger_file.read_text(encoding="utf-8", errors="replace")
        lines = raw.splitlines()
        for i, line in enumerate(lines):
            stripped = line.strip()
            if not stripped:
                continue
            try:
                tx = json.loads(stripped)
            except json.JSONDecodeError:
                # Tolerate truncated trailing line after kill -9
                if i == len(lines) - 1:
                    self.dropped_partial_lines += 1
                    continue
                raise ValueError(f"账本第 {i + 1} 行 JSON 损坏")
            if isinstance(tx, dict):
                txs.append(tx)
        return txs

    def _append_tx_unlocked(self, tx: dict[str, Any]) -> None:
        self.revisions_dir.mkdir(parents=True, exist_ok=True)
        line = json.dumps(tx, ensure_ascii=False) + "\n"
        with self.ledger_file.open("a", encoding="utf-8", newline="\n") as fh:
            fh.write(line)
            fh.flush()
            os.fsync(fh.fileno())
        self.transactions.append(tx)
        self.head = _fold_transactions(self.base_cues, self.transactions)

    def _save_session_meta_unlocked(self) -> None:
        atomic_write_text(
            self.session_file,
            json.dumps(self.session_meta, ensure_ascii=False, indent=2) + "\n",
        )

    def open_or_init(
        self,
        *,
        source_sha256: str,
        base_path: str,
        base_sha256: str,
        mode: str,
        style: str,
        round_no: int,
        lineage_id: str = "",
    ) -> dict[str, Any]:
        """Open existing ledger (verifying identity) or initialize a new session.json."""
        with self._lock:
            self.revisions_dir.mkdir(parents=True, exist_ok=True)
            if self.session_file.exists():
                existing = json.loads(self.session_file.read_text(encoding="utf-8"))
                mismatches: list[str] = []
                for key, expected in (
                    ("sourceSha256", source_sha256),
                    ("baseSha256", base_sha256),
                    ("mode", mode),
                    ("style", style),
                    ("round", round_no),
                ):
                    if existing.get(key) != expected:
                        mismatches.append(f"{key}: ledger={existing.get(key)!r} != req={expected!r}")
                if mismatches:
                    return {
                        "ok": False,
                        "error": "SESSION_MISMATCH",
                        "mismatches": mismatches,
                    }
                self.session_meta = existing
                self.transactions = self._load_transactions_unlocked()
                self.head = _fold_transactions(self.base_cues, self.transactions)
                self.resumed = self.ledger_file.exists() and len(self.transactions) > 0
                if self.plan_file.exists():
                    try:
                        self.plan_data = json.loads(self.plan_file.read_text(encoding="utf-8"))
                    except json.JSONDecodeError:
                        self.plan_data = None
            else:
                self.session_meta = {
                    "schema": LEDGER_SCHEMA,
                    "lineageId": lineage_id,
                    "round": round_no,
                    "sourceSha256": source_sha256,
                    "basePath": base_path,
                    "baseSha256": base_sha256,
                    "mode": mode,
                    "style": style,
                    "planHash": "",
                    "createdAt": utc_now_iso(),
                }
                self._save_session_meta_unlocked()
                self.transactions = []
                self.head = FoldedState()
                self.resumed = False

            return {
                "ok": True,
                "resumed": self.resumed,
                "revision": self.head.revision,
                "planHash": self.session_meta.get("planHash") or "",
                "chunks": self.chunk_summary_unlocked(),
                "droppedPartialLines": self.dropped_partial_lines,
            }

    @property
    def plan_hash(self) -> str:
        return str(self.session_meta.get("planHash") or "")

    def chunk_summary_unlocked(self) -> dict[str, dict[str, Any]]:
        summary: dict[str, dict[str, Any]] = {}
        all_ids = set(self.head.chunk_status.keys())
        if self.plan_data and isinstance(self.plan_data.get("chunks"), list):
            for c in self.plan_data["chunks"]:
                all_ids.add(str(c.get("chunkId") or ""))
        for cid in sorted(all_ids):
            if not cid:
                continue
            summary[cid] = {
                "status": self.head.chunk_status.get(cid, "pending"),
                "rev": self.head.chunk_rev.get(cid, 0),
                "contentHash": self.head.chunk_content_hash.get(cid, ""),
            }
        return summary

    def get_chunk_summary(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return self.chunk_summary_unlocked()

    def load_reusable_plan(self, base_sha256: str) -> dict[str, Any] | None:
        with self._lock:
            if not self.plan_file.exists():
                return None
            try:
                data = json.loads(self.plan_file.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                return None
            if data.get("baseSha256") != base_sha256:
                return None
            if not isinstance(data.get("chunks"), list) or not data["chunks"]:
                return None
            self.plan_data = data
            return data

    def save_plan(
        self,
        chunks: list[dict[str, Any]],
        base_sha256: str,
        volumes: list[dict[str, Any]] | None = None,
    ) -> str:
        with self._lock:
            p_hash = compute_plan_hash(chunks, base_sha256)
            data: dict[str, Any] = {
                "schema": LEDGER_SCHEMA,
                "planHash": p_hash,
                "baseSha256": base_sha256,
                "chunks": chunks,
                "volumes": volumes or [],
                "savedAt": utc_now_iso(),
            }
            atomic_write_text(self.plan_file, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
            self.plan_data = data
            self.session_meta["planHash"] = p_hash
            self._save_session_meta_unlocked()
            return p_hash

    def current_cue_text(self, cue_index: int) -> str:
        return self.head.cue_texts.get(cue_index, self.base_cues.get(cue_index, ""))

    def current_cue_map(self) -> dict[int, str]:
        with self._lock:
            return dict(self.head.cue_texts)

    def cue_map_at_revision(self, target_rev: int | None) -> dict[int, str]:
        with self._lock:
            if target_rev is None or target_rev >= self.head.revision:
                return dict(self.head.cue_texts)
            if target_rev <= 0:
                return {}
            folded = _fold_transactions(self.base_cues, self.transactions, up_to_rev=target_rev)
            return dict(folded.cue_texts)

    def chunk_state_token(self, chunk_id: str, cue_indices: list[int]) -> tuple[int, str, str]:
        """Return (baseRevision, stateToken, chunkStatus) for a chunk."""
        with self._lock:
            pairs = [(idx, self.current_cue_text(idx)) for idx in cue_indices]
            token = compute_state_token(self.plan_hash, chunk_id, pairs)
            status = self.head.chunk_status.get(chunk_id, "pending")
            return self.head.revision, token, status

    def _chunk_cue_range(self, chunk_id: str) -> tuple[int, int] | None:
        if not self.plan_data:
            return None
        for c in self.plan_data.get("chunks") or []:
            if c.get("chunkId") == chunk_id:
                return int(c["startIndex"]), int(c["endIndex"])
        return None

    def _chunk_for_cue(self, cue_index: int) -> str | None:
        if not self.plan_data:
            return None
        for c in self.plan_data.get("chunks") or []:
            if int(c["startIndex"]) <= cue_index <= int(c["endIndex"]):
                return str(c["chunkId"])
        return None

    def record_commit(
        self,
        *,
        chunk_id: str,
        cue_indices: list[int],
        changes: list[dict[str, Any]],
        idempotency_key: str,
        mode: str = "merge",
        expected_state_token: str | None = None,
        accepted_overrides: list[dict[str, Any]] | None = None,
        reason: str | None = None,
        run_id: str = "",
        generation: int = 1,
        kind: str = "commit",
    ) -> dict[str, Any]:
        """Commit changes atomically to the ledger with idempotency, stateToken, and protection checks."""
        if mode not in ("merge", "replaceChunk", "patch"):
            return {"ok": False, "error": "INVALID_MODE", "message": f"未知提交模式：{mode}"}
        with self._lock:
            # 1. Persistent idempotency check
            if idempotency_key and idempotency_key in self.head.idempotency:
                return {**self.head.idempotency[idempotency_key], "idempotent": True}

            # 2. Compute current chunk stateToken
            pairs = [(idx, self.current_cue_text(idx)) for idx in cue_indices]
            cur_token = compute_state_token(self.plan_hash, chunk_id, pairs)
            cur_status = self.head.chunk_status.get(chunk_id, "pending")

            if expected_state_token and expected_state_token != cur_token:
                return {
                    "ok": False,
                    "error": "STALE_CONTEXT",
                    "errors": ["STALE_CONTEXT"],
                    "stateToken": cur_token,
                    "baseRevision": self.head.revision,
                    "currentCues": [{"cueIndex": idx, "text": txt} for idx, txt in pairs],
                }

            # 3. Protect already-committed chunks from accidental overwrite
            if kind == "commit" and mode == "merge" and cur_status == "committed" and changes:
                return {
                    "ok": False,
                    "error": "CHUNK_ALREADY_COMMITTED",
                    "errors": [f"块 {chunk_id} 已提交；如需重校请先 calib_rollback 或使用 mode=replaceChunk"],
                    "chunkStatus": cur_status,
                    "stateToken": cur_token,
                    "baseRevision": self.head.revision,
                }

            # 4. Compute before/after writeSet
            change_map: dict[int, str] = {int(c["cueIndex"]): str(c["text"]) for c in changes}
            before_list: list[list[Any]] = []
            after_list: list[list[Any]] = []
            write_set: list[int] = []

            if mode == "replaceChunk":
                # Cues omitted in changes revert to the text before this chunk was first committed (or base)
                first_before = self.head.chunk_first_before.get(chunk_id, {})
                for idx in cue_indices:
                    cur_txt = self.current_cue_text(idx)
                    if idx in change_map:
                        new_txt = change_map[idx]
                    else:
                        new_txt = first_before.get(idx, self.base_cues.get(idx, cur_txt))
                    if new_txt != cur_txt:
                        before_list.append([idx, cur_txt])
                        after_list.append([idx, new_txt])
                        write_set.append(idx)
            elif mode == "patch":
                # Targeted repair on an already-committed chunk: only update specified cues,
                # never reverting untouched cues in the chunk.
                for idx in sorted(change_map.keys()):
                    cur_txt = self.current_cue_text(idx)
                    new_txt = change_map[idx]
                    if new_txt != cur_txt:
                        before_list.append([idx, cur_txt])
                        after_list.append([idx, new_txt])
                        write_set.append(idx)
            else:
                # merge: empty changes is strictly a no-op (never wipes existing edits)
                for idx in sorted(change_map.keys()):
                    cur_txt = self.current_cue_text(idx)
                    new_txt = change_map[idx]
                    before_list.append([idx, cur_txt])
                    after_list.append([idx, new_txt])
                    write_set.append(idx)

            next_rev = self.head.revision + 1
            c_hash = short_hash(json.dumps(after_list, ensure_ascii=False))
            tx_id = f"tx-{next_rev:06d}-{short_hash(f'{chunk_id}:{next_rev}:{c_hash}')}"
            tx_kind = "replaceChunk" if mode == "replaceChunk" and kind == "commit" else kind
            if kind == "commit" and mode == "merge" and not changes:
                # Record audit no-op without changing committed cues
                tx_kind = "commit"

            # Predict new state token after applying after_list
            after_lookup = {int(p[0]): str(p[1]) for p in after_list}
            new_pairs = [(idx, after_lookup.get(idx, txt)) for idx, txt in pairs]
            new_token = compute_state_token(self.plan_hash, chunk_id, new_pairs)

            result_payload: dict[str, Any] = {
                "ok": True,
                "chunkId": chunk_id,
                "committed": len(write_set),
                "revision": next_rev,
                "chunkStatus": "committed" if cur_status != "committed" or tx_kind != "commit" or changes else cur_status,
                "stateToken": new_token,
                "txId": tx_id,
                "mode": mode,
                "noop": mode == "merge" and len(changes) == 0,
            }

            tx: dict[str, Any] = {
                "schema": LEDGER_SCHEMA,
                "rev": next_rev,
                "txId": tx_id,
                "kind": tx_kind,
                "at": utc_now_iso(),
                "runId": run_id,
                "generation": generation,
                "chunkId": chunk_id,
                "baseRev": self.head.revision,
                "stateToken": cur_token,
                "idempotencyKey": idempotency_key,
                "mode": mode,
                "writeSet": write_set,
                "before": before_list,
                "after": after_list,
                "contentHash": c_hash,
                "acceptedOverrides": accepted_overrides or [],
                "reason": reason,
                "targetRev": None,
                "resultPayload": result_payload,
            }
            self._append_tx_unlocked(tx)
            return result_payload

    def record_skip(self, *, chunk_id: str, reason: str = "", run_id: str = "") -> dict[str, Any]:
        with self._lock:
            next_rev = self.head.revision + 1
            tx_id = f"tx-{next_rev:06d}-{short_hash(f'skip:{chunk_id}:{next_rev}')}"
            tx = {
                "schema": LEDGER_SCHEMA,
                "rev": next_rev,
                "txId": tx_id,
                "kind": "skip",
                "at": utc_now_iso(),
                "runId": run_id,
                "chunkId": chunk_id,
                "baseRev": self.head.revision,
                "writeSet": [],
                "before": [],
                "after": [],
                "reason": reason,
            }
            self._append_tx_unlocked(tx)
            return {"ok": True, "revision": next_rev, "txId": tx_id, "chunkId": chunk_id, "chunkStatus": "skipped"}

    def _compute_rollback_plan_unlocked(
        self,
        *,
        scope: dict[str, Any],
        strategy: str = "safe",
    ) -> dict[str, Any]:
        kind = str(scope.get("kind") or "")
        if strategy not in ("safe", "force"):
            raise ValueError(f"未知回滚策略：{strategy}")

        affected_chunks: list[str] = []
        stale_chunks: set[str] = set()
        conflicts: list[dict[str, Any]] = []
        supersedes: set[str] = set()
        before_list: list[list[Any]] = []
        after_list: list[list[Any]] = []

        if kind == "source":
            target_map: dict[int, str] = {}
            target_indices = sorted(set(self.head.cue_texts.keys()))
            target_rev: int | None = 0
            affected_chunks = sorted(
                cid for cid, st in self.head.chunk_status.items() if st in ("committed", "stale")
            )
            for idx in target_indices:
                cur = self.current_cue_text(idx)
                tgt = self.base_cues.get(idx, cur)
                if cur != tgt:
                    before_list.append([idx, cur])
                    after_list.append([idx, tgt])
                    if self.head.last_tx.get(idx):
                        supersedes.add(self.head.last_tx[idx])

        elif kind == "revision":
            target_rev = int(scope["targetRev"])
            if target_rev < 0 or target_rev > self.head.revision:
                raise ValueError(f"无效 targetRev：{target_rev}（当前 rev={self.head.revision}）")
            folded_target = _fold_transactions(self.base_cues, self.transactions, up_to_rev=target_rev)
            all_indices = sorted(set(self.head.cue_texts.keys()) | set(folded_target.cue_texts.keys()))
            for idx in all_indices:
                cur = self.current_cue_text(idx)
                tgt = folded_target.cue_texts.get(idx, self.base_cues.get(idx, cur))
                if cur == tgt:
                    continue
                if strategy == "safe" and self.head.last_rev.get(idx, 0) > target_rev:
                    # For revision rollback in safe mode, still check if a newer tx touched it
                    conflicts.append({
                        "cueIndex": idx,
                        "currentText": cur,
                        "targetText": tgt,
                        "latestTxId": self.head.last_tx.get(idx, ""),
                        "latestChunkId": self.head.last_chunk.get(idx, ""),
                    })
                    lc = self.head.last_chunk.get(idx)
                    if lc:
                        stale_chunks.add(lc)
                    continue
                before_list.append([idx, cur])
                after_list.append([idx, tgt])
                if self.head.last_tx.get(idx):
                    supersedes.add(self.head.last_tx[idx])
            # Determine affected chunks whose status changed since target_rev
            for cid, st in self.head.chunk_status.items():
                if self.head.chunk_rev.get(cid, 0) > target_rev and st in ("committed", "stale"):
                    affected_chunks.append(cid)
            affected_chunks.sort()

        elif kind == "chunk":
            chunk_id = str(scope["chunkId"])
            rng = self._chunk_cue_range(chunk_id)
            target_rev = None
            affected_chunks = [chunk_id]
            # Collect cues written by this chunk from ledger history
            chunk_target: dict[int, str] = {}
            chunk_tx_ids: set[str] = set()
            for tx in self.transactions:
                if tx.get("chunkId") == chunk_id and tx.get("kind") in ("commit", "replaceChunk", "repair"):
                    tx_id = str(tx.get("txId") or "")
                    if tx_id:
                        chunk_tx_ids.add(tx_id)
                    for pair in tx.get("before") or []:
                        if len(pair) == 2:
                            idx = int(pair[0])
                            if idx not in chunk_target:
                                chunk_target[idx] = str(pair[1])
            if rng is not None:
                start_i, end_i = rng
                for idx in sorted(self.head.cue_texts.keys()):
                    if start_i <= idx <= end_i and idx not in chunk_target:
                        chunk_target[idx] = self.base_cues.get(idx, "")
            for idx in sorted(chunk_target.keys()):
                cur = self.current_cue_text(idx)
                tgt = chunk_target[idx]
                if cur == tgt:
                    continue
                latest_tx = self.head.last_tx.get(idx, "")
                latest_chunk = self.head.last_chunk.get(idx, "")
                is_owned = latest_tx in chunk_tx_ids or latest_chunk == chunk_id
                if not is_owned and strategy == "safe":
                    conflicts.append({
                        "cueIndex": idx,
                        "currentText": cur,
                        "targetText": tgt,
                        "latestTxId": latest_tx,
                        "latestChunkId": latest_chunk,
                    })
                    if latest_chunk and latest_chunk != chunk_id:
                        stale_chunks.add(latest_chunk)
                    continue
                before_list.append([idx, cur])
                after_list.append([idx, tgt])
                if latest_tx:
                    supersedes.add(latest_tx)

        elif kind == "range":
            start_cue = int(scope["startCue"])
            end_cue = int(scope["endCue"])
            target_rev = 0
            affected_set: set[str] = set()
            for idx in sorted(self.head.cue_texts.keys()):
                if not (start_cue <= idx <= end_cue):
                    continue
                cur = self.current_cue_text(idx)
                tgt = self.base_cues.get(idx, cur)
                if cur == tgt:
                    continue
                owner = self._chunk_for_cue(idx)
                latest_chunk = self.head.last_chunk.get(idx, "")
                if strategy == "safe" and owner and latest_chunk and latest_chunk != owner:
                    conflicts.append({
                        "cueIndex": idx,
                        "currentText": cur,
                        "targetText": tgt,
                        "latestTxId": self.head.last_tx.get(idx, ""),
                        "latestChunkId": latest_chunk,
                    })
                    stale_chunks.add(latest_chunk)
                    continue
                before_list.append([idx, cur])
                after_list.append([idx, tgt])
                if owner:
                    affected_set.add(owner)
                if self.head.last_tx.get(idx):
                    supersedes.add(self.head.last_tx[idx])
            affected_chunks = sorted(affected_set)
        else:
            raise ValueError(f"未知回滚范围类型：{kind}")

        preview_payload = {
            "rev": self.head.revision,
            "scope": scope,
            "strategy": strategy,
            "before": before_list,
            "after": after_list,
            "conflicts": conflicts,
        }
        preview_hash = sha256_text(json.dumps(preview_payload, ensure_ascii=False, sort_keys=True))[:16]
        return {
            "targetRev": target_rev,
            "before": before_list,
            "after": after_list,
            "conflicts": conflicts,
            "affectedChunks": affected_chunks,
            "staleChunks": sorted(stale_chunks),
            "supersedes": sorted(supersedes),
            "previewHash": preview_hash,
        }

    def rollback(
        self,
        *,
        scope: dict[str, Any],
        strategy: str = "safe",
        resume_after: bool = False,
        dry_run: bool = True,
        reason: str = "",
        expected_preview_hash: str | None = None,
        run_id: str = "",
    ) -> dict[str, Any]:
        with self._lock:
            plan = self._compute_rollback_plan_unlocked(scope=scope, strategy=strategy)
            if expected_preview_hash and expected_preview_hash != plan["previewHash"]:
                return {
                    "ok": False,
                    "error": "PREVIEW_STALE",
                    "errors": ["预览后账本已变化，请重新 dryRun 预览"],
                    "previewHash": plan["previewHash"],
                    "revision": self.head.revision,
                }
            if dry_run:
                return {
                    "ok": True,
                    "dryRun": True,
                    "revertedCues": len(plan["after"]),
                    "conflicts": plan["conflicts"],
                    "affectedChunks": plan["affectedChunks"],
                    "staleChunks": plan["staleChunks"],
                    "previewHash": plan["previewHash"],
                    "revision": self.head.revision,
                }

            next_rev = self.head.revision + 1
            preview_hash = plan["previewHash"]
            tx_id = f"tx-{next_rev:06d}-{short_hash(f'rb:{next_rev}:{preview_hash}')}"
            tx = {
                "schema": LEDGER_SCHEMA,
                "rev": next_rev,
                "txId": tx_id,
                "kind": "rollback",
                "at": utc_now_iso(),
                "runId": run_id,
                "chunkId": str(scope.get("chunkId") or ""),
                "scope": scope,
                "strategy": strategy,
                "targetRev": plan["targetRev"],
                "resumeAfter": resume_after,
                "writeSet": [int(p[0]) for p in plan["after"]],
                "before": plan["before"],
                "after": plan["after"],
                "affectedChunks": plan["affectedChunks"],
                "staleChunks": plan["staleChunks"],
                "supersedes": plan["supersedes"],
                "conflicts": plan["conflicts"],
                "reason": reason,
            }
            self._append_tx_unlocked(tx)
            return {
                "ok": True,
                "dryRun": False,
                "txId": tx_id,
                "revertedCues": len(plan["after"]),
                "conflicts": plan["conflicts"],
                "affectedChunks": plan["affectedChunks"],
                "staleChunks": plan["staleChunks"],
                "previewHash": plan["previewHash"],
                "revision": next_rev,
            }

    def revision_log(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            items = self.transactions[-limit:] if limit > 0 else self.transactions
            entries: list[dict[str, Any]] = []
            for tx in items:
                tx_id = str(tx.get("txId") or "")
                entries.append({
                    "rev": int(tx.get("rev") or 0),
                    "txId": tx_id,
                    "kind": str(tx.get("kind") or ""),
                    "chunkId": str(tx.get("chunkId") or ""),
                    "writeCount": len(tx.get("writeSet") or []),
                    "reason": tx.get("reason"),
                    "at": tx.get("at"),
                    "runId": tx.get("runId") or "",
                    "mode": tx.get("mode"),
                    "strategy": tx.get("strategy"),
                    "supersededBy": self.head.superseded_by.get(tx_id),
                })
            return entries
