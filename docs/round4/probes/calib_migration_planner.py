# -*- coding: utf-8 -*-
"""calib 设置一次性迁移的离线 planner + 负例断言（不写任何真实配置）。

只把 TS config.calib 快照、Python ai_config.json 的原始键存在性作为纯输入，
输出“应写哪些键 / 应跳过哪些键 / marker 是否可落”。不调用真实 settings 服务。
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
CASES = HERE / "calib-migration-cases.json"

SOURCE_TO_TARGET = {
    "blockSize": "calib_chunk_cues",
    "blockChars": "calib_max_chars",
    "style": "calib_style",
    "thinking": "calib_thinking",
    "webEnabled": "calib_web_enabled",
    "effort": "calib_reasoning_effort",
}
ALLOWED_SOURCE = set(SOURCE_TO_TARGET)
TARGET_KEYS = tuple(SOURCE_TO_TARGET.values())

STYLE_MAP = {
    "": "",
    "auto": "",
    "term": "term-locked",
    "term-locked": "term-locked",
    "rewrite": "rewrite",
}
EFFORT_MAP = {
    "低": "low", "中": "medium", "高": "high", "极高": "xhigh", "极致": "max",
    "low": "low", "medium": "medium", "high": "high", "xhigh": "xhigh", "max": "max",
}


class MigrationError(Exception):
    def __init__(self, code: str, field: str = ""):
        self.code = code
        self.field = field


def validate_source(source: dict) -> None:
    if not isinstance(source, dict):
        raise MigrationError("invalid-source")
    extra = set(source) - ALLOWED_SOURCE
    if extra:
        # 不把多余字段（尤其密钥）带入迁移；整批拒绝，便于审计与重试。
        raise MigrationError("invalid-source", sorted(extra)[0])
    if "blockSize" in source and not (isinstance(source["blockSize"], int) and 20 <= source["blockSize"] <= 1000):
        raise MigrationError("invalid-source", "blockSize")
    if "blockChars" in source and not (isinstance(source["blockChars"], int) and 1000 <= source["blockChars"] <= 200000):
        raise MigrationError("invalid-source", "blockChars")
    if "style" in source and source["style"] not in STYLE_MAP:
        raise MigrationError("invalid-source", "style")
    if "thinking" in source and not isinstance(source["thinking"], bool):
        raise MigrationError("invalid-source", "thinking")
    if "webEnabled" in source and not isinstance(source["webEnabled"], bool):
        raise MigrationError("invalid-source", "webEnabled")
    if "effort" in source and source["effort"] not in EFFORT_MAP:
        raise MigrationError("invalid-source", "effort")


def plan(source: dict, target: dict, write_ok: bool = True, marker_ok: bool = True) -> dict:
    """返回冻结的迁移计划；target 只代表 Python 原始键存在性快照。"""
    validate_source(source)
    writes = {}
    skipped_existing = []
    skipped_missing_source = []

    for source_key, target_key in SOURCE_TO_TARGET.items():
        if target_key in target and target[target_key] is not None:
            skipped_existing.append(target_key)
            continue
        if source_key not in source or source[source_key] is None:
            skipped_missing_source.append(source_key)
            continue
        value = source[source_key]
        if source_key == "style":
            value = STYLE_MAP[value]
        elif source_key == "effort":
            value = EFFORT_MAP[value]
        writes[target_key] = value

    if not write_ok:
        return {
            "ok": False,
            "error": "target-write-failed",
            "retryable": True,
            "writes": {},
            "skippedExisting": skipped_existing,
            "skippedMissingSource": skipped_missing_source,
            "marker": False,
            "sourceMutated": False,
            "secretsUntouched": True,
        }

    if not marker_ok:
        return {
            "ok": False,
            "error": "marker-write-failed",
            "retryable": True,
            "writes": writes,
            "skippedExisting": skipped_existing,
            "skippedMissingSource": skipped_missing_source,
            "marker": False,
            "sourceMutated": False,
            "secretsUntouched": True,
        }

    return {
        "ok": True,
        "error": None,
        "retryable": False,
        "writes": writes,
        "skippedExisting": skipped_existing,
        "skippedMissingSource": skipped_missing_source,
        "marker": True,
        "sourceMutated": False,
        "secretsUntouched": True,
    }


def main() -> int:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["cases"]
    failures = []
    results = []
    for case in cases:
        try:
            actual = plan(
                case["source"],
                case.get("target", {}),
                write_ok=case.get("writeOk", True),
                marker_ok=case.get("markerOk", True),
            )
        except MigrationError as exc:
            actual = {
                "ok": False,
                "error": exc.code,
                "field": exc.field,
                "retryable": True,
                "writes": {},
                "skippedExisting": [],
                "skippedMissingSource": [],
                "marker": False,
                "sourceMutated": False,
                "secretsUntouched": True,
            }
        expected = case["expect"]
        mismatches = []
        for key, value in expected.items():
            if actual.get(key) != value:
                mismatches.append({"field": key, "expected": value, "actual": actual.get(key)})
        record = {"name": case["name"], "expect": expected, "actual": actual, "ok": not mismatches}
        if mismatches:
            record["mismatches"] = mismatches
            failures.append(record)
        results.append(record)

    report = {
        "cases": len(cases),
        "failures": failures,
        "ok": not failures,
        "results": results,
    }
    out = HERE / "calib-migration-validation.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"cases": len(cases), "ok": not failures, "failures": len(failures)}, ensure_ascii=False))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
