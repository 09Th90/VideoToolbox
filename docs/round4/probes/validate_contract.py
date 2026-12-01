# -*- coding: utf-8 -*-
"""校验 subtitle-service.schema.json 与契约样例（只读，不触网）。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

HERE = Path(__file__).resolve().parent
SCHEMA = HERE.parents[2] / "contracts" / "subtitle-service.schema.json"
CASES = HERE / "contract-cases.json"


def main() -> int:
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    cases = json.loads(CASES.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, format_checker=FormatChecker())

    failures = []
    for case in cases["valid"]:
        errors = sorted(validator.iter_errors(case["value"]), key=lambda e: e.path)
        if errors:
            failures.append({
                "case": case["name"],
                "expected": "valid",
                "errors": [
                    {"path": list(e.path), "message": e.message}
                    for e in errors[:8]
                ],
            })

    for case in cases["invalid"]:
        errors = sorted(validator.iter_errors(case["value"]), key=lambda e: e.path)
        if not errors:
            failures.append({
                "case": case["name"],
                "expected": "invalid",
                "errors": [],
                "reason": case.get("reason"),
            })

    report = {
        "schema": str(SCHEMA),
        "schemaDefs": len(schema.get("$defs", {})),
        "valid": len(cases["valid"]),
        "invalid": len(cases["invalid"]),
        "failures": failures,
        "ok": not failures,
    }
    out = HERE / "contract-validation.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
