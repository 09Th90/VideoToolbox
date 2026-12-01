# -*- coding: utf-8 -*-
"""校验 settings-service.schema.json 的 calib 分区与样例（只读，不触网）。"""
from __future__ import annotations

import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

HERE = Path(__file__).resolve().parent
SCHEMA = HERE.parents[2] / "contracts" / "settings-service.schema.json"
CASES = HERE / "settings-calib-cases.json"


def sub_validator(schema: dict, target: str) -> Draft202012Validator:
    """用完整 $defs 包装一个子 schema，允许样例只验 CalibSettings / CalibPatch。"""
    wrapper = {
        "$schema": schema["$schema"],
        "$id": schema["$id"] + "-" + target.replace("/", "_").replace("#", ""),
        "$defs": schema["$defs"],
        "$ref": target,
    }
    Draft202012Validator.check_schema(wrapper)
    return Draft202012Validator(wrapper, format_checker=FormatChecker())


def main() -> int:
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    cache = {}
    failures = []

    for case in cases["valid"]:
        target = case["target"]
        if target not in cache:
            cache[target] = sub_validator(schema, target)
        errors = sorted(cache[target].iter_errors(case["value"]), key=lambda e: list(e.path))
        if errors:
            failures.append({
                "case": case["name"],
                "target": target,
                "expected": "valid",
                "errors": [{"path": list(e.path), "message": e.message} for e in errors[:8]],
            })

    for case in cases["invalid"]:
        target = case["target"]
        if target not in cache:
            cache[target] = sub_validator(schema, target)
        errors = sorted(cache[target].iter_errors(case["value"]), key=lambda e: list(e.path))
        if not errors:
            failures.append({
                "case": case["name"],
                "target": target,
                "expected": "invalid",
                "errors": [],
                "reason": case.get("reason"),
            })

    # 派生检查：用 get 样例的 settings/capabilities 组一个 patch 响应，验证
    # changed 允许 calib.*，且 Settings.calib 必填不会破坏 patch 响应。
    get_case = next(c for c in cases["valid"] if c["name"] == "get-response-calib-defaults")
    get_value = get_case["value"]
    patch_response = {
        "ok": True,
        "command": "patch",
        "changed": ["calib.chunkCues"],
        "restartRequired": False,
        "settings": get_value["settings"],
        "capabilities": get_value["capabilities"],
    }
    target = "#/$defs/PatchResponse"
    if target not in cache:
        cache[target] = sub_validator(schema, target)
    derived_errors = sorted(cache[target].iter_errors(patch_response), key=lambda e: list(e.path))
    if derived_errors:
        failures.append({
            "case": "derived-patch-response-calib-changed",
            "target": target,
            "expected": "valid",
            "errors": [{"path": list(e.path), "message": e.message} for e in derived_errors[:8]],
        })
    derived = {"patchResponseCalibChanged": "ok" if not derived_errors else "fail"}

    report = {
        "schema": str(SCHEMA),
        "schemaDefs": len(schema.get("$defs", {})),
        "valid": len(cases["valid"]),
        "invalid": len(cases["invalid"]),
        "derived": derived,
        "failures": failures,
        "ok": not failures,
    }
    out = HERE / "settings-calib-validation.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
