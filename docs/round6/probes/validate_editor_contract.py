# -*- coding: utf-8 -*-
"""校验 editor-service.schema.json 与契约样例（只读，不触网）。

手法照 docs/round4/probes/validate_contract.py（media/subtitle 同款）：
1. Draft202012Validator.check_schema 校验 schema 本体；
2. 遍历 schema 内全部 examples，按所属 $def 定向 $ref 校验，全部正例必须通过；
3. 负例矩阵：未知字段 / cue 结构非法（缺字段/类型错）/ 非法 action type / 缺必填 /
   非法 newline / scope 非 edit / 非法 requestId / 已裁决移除的错误码
   （nothing-to-do、no-audio、engine-error）等，必须被拒。

裁决修正（ADR-0003 §4/§6 更新）：
- EditorCue 放宽：endMs:int>=0，零长/倒挂合法（引擎 duration=max(0,end-start)，
  clamp_zero_length 专修）——不再有 endMs>startMs 跨字段强约束与 invariant walker；
  speaker:string（空串=无归属，不再 string|null）。
- nothing-to-do 移出 ServiceError 错误码枚举：冻结为 transform 成功 changed:false+label；
  负例矩阵含「nothing-to-do 作为错误码必须被拒」。
- AssStyle 21 键=引擎 ASS_DEFAULT_STYLE 逐字（outline_color/strikeout/pos 可空）。

只新增校验脚本，不改任何生产 src/ 代码。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

HERE = Path(__file__).resolve().parent
SCHEMA = HERE.parents[2] / "contracts" / "editor-service.schema.json"

# ADR-0003 §5.3：12 种 action，examples 必须全覆盖
EXPECTED_ACTION_TYPES = [
    "shift", "shift-all", "set-boundary", "split", "merge", "delete",
    "insert", "fix-overlaps", "clamp-zero", "renumber", "stats", "render-ass",
]
# ADR-0003 §4：典型失败码必须出现在 ErrorEnvelope examples
# （nothing-to-do 已裁决移出错误码：空选中/无重叠 = 成功 changed:false+label）
EXPECTED_ERROR_CODES = [
    "load-failed", "save-failed", "boundary-too-short", "waveform-failed",
]


def targeted_validator(defs: dict, def_name: str) -> Draft202012Validator:
    """按 $def 定向 $ref 校验（照 media 校验手法）。"""
    return Draft202012Validator(
        {"$ref": f"#/$defs/{def_name}", "$defs": defs},
        format_checker=FormatChecker(),
    )


def main() -> int:
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    defs = schema["$defs"]

    failures: list[dict] = []
    positives = 0
    example_count = 0
    action_types_seen: set[str] = set()
    error_codes_seen: set[str] = set()

    # ---- 正例：每个带 examples 的 $def，逐条定向校验 ----
    for def_name, def_schema in defs.items():
        for example in def_schema.get("examples", []):
            example_count += 1
            positives += 1
            errors = sorted(
                targeted_validator(defs, def_name).iter_errors(example),
                key=lambda e: list(e.path),
            )
            if errors:
                failures.append({
                    "case": f"positive:{def_name}#{positives}",
                    "expected": "valid",
                    "errors": [
                        {"path": list(e.path), "message": e.message} for e in errors[:8]
                    ],
                })
                continue
            if def_name in ("Action", "EditorTransformRequest"):
                action = (
                    example.get("action")
                    or (example.get("params") or {}).get("action")
                    or example
                )
                if isinstance(action, dict) and "type" in action:
                    action_types_seen.add(action["type"])
            if def_name == "ErrorEnvelope":
                code = (example.get("error") or {}).get("code")
                if code:
                    error_codes_seen.add(code)

    # ---- 覆盖率断言：12 action 请求例 + 4 个典型失败码 ----
    missing_actions = [t for t in EXPECTED_ACTION_TYPES if t not in action_types_seen]
    if missing_actions:
        failures.append({
            "case": "coverage:action-types",
            "expected": EXPECTED_ACTION_TYPES,
            "errors": [{"message": f"缺 action 请求例: {missing_actions}"}],
        })
    missing_codes = [c for c in EXPECTED_ERROR_CODES if c not in error_codes_seen]
    if missing_codes:
        failures.append({
            "case": "coverage:error-codes",
            "expected": EXPECTED_ERROR_CODES,
            "errors": [{"message": f"ErrorEnvelope examples 缺典型失败码: {missing_codes}"}],
        })

    # ---- 负例矩阵（21 条，必须全部被拒）----
    style = {
        "font": "Microsoft YaHei", "size": 46, "color": "#FFFFFF",
        "outline_color": "#000000", "outline": 2, "shadow": 0,
        "bold": False, "italic": False, "underline": False, "strikeout": False,
        "alignment": 2, "margin_v": 40, "margin_l": 10, "margin_r": 10,
        "scale_x": 100, "scale_y": 100, "spacing": 0, "border_style": 1,
        "back_color": "#000000", "pos_x": None, "pos_y": None,
    }

    def load_req(params: dict) -> dict:
        return {
            "version": "1.0.0", "requestId": "neg-load-1", "op": "editor.load",
            "params": params,
        }

    def save_req(params: dict) -> dict:
        return {
            "version": "1.0.0", "requestId": "neg-save-1", "op": "editor.save",
            "params": params,
        }

    def tf_req(params: dict) -> dict:
        return {
            "version": "1.0.0", "requestId": "neg-tf-1", "op": "editor.transform",
            "params": params,
        }

    def err_env(op: str, status: str, error: dict) -> dict:
        return {
            "version": "1.0.0", "requestId": "neg-err-1", "op": op,
            "ok": False, "status": status, "error": error, "result": None,
        }

    def load_ok(cues: list, style_obj: dict) -> dict:
        return {
            "version": "1.0.0", "requestId": "neg-load-2", "op": "editor.load",
            "ok": True, "status": "ok", "error": None,
            "result": {
                "cues": cues,
                "meta": {
                    "encoding": "utf-8", "newline": "\r\n", "hasBom": False,
                    "path": "D:\\素材\\ep01.srt", "skippedLines": 0,
                },
                "style": style_obj,
                "stats": {"nCues": 1, "totalChars": 3, "overlaps": 0, "tooShort": 0},
            },
        }

    cue_ok = {"startMs": 1000, "endMs": 4000, "text": "第一句"}
    negatives = [
        {
            "name": "params-unknown-field",
            "target": "EditorLoadRequest",
            "reason": "load params 多出未知字段（additionalProperties:false）",
            "value": load_req({"file": "D:\\素材\\ep01.srt", "encoding": "utf-8"}),
        },
        {
            "name": "cue-missing-text",
            "target": "EditorTransformRequest",
            "reason": "invalid-cues：cue 缺必填 text",
            "value": tf_req({
                "cues": [{"startMs": 1000, "endMs": 4000}],
                "action": {"type": "stats"},
            }),
        },
        {
            "name": "cue-endms-wrong-type",
            "target": "EditorTransformRequest",
            "reason": "invalid-cues：endMs 类型错（字符串非 int 毫秒）",
            "value": tf_req({
                "cues": [{"startMs": 1000, "endMs": "4000", "text": "第一句"}],
                "action": {"type": "stats"},
            }),
        },
        {
            "name": "cue-startms-negative",
            "target": "EditorTransformRequest",
            "reason": "invalid-cues：startMs<0",
            "value": tf_req({
                "cues": [{"startMs": -1, "endMs": 4000, "text": "第一句"}],
                "action": {"type": "clamp-zero"},
            }),
        },
        {
            "name": "cue-speaker-number",
            "target": "LoadSuccess",
            "reason": "speaker 类型非法（裁决后只允许 string，空串=无归属）",
            "value": load_ok([{**cue_ok, "speaker": 123}], style),
        },
        {
            "name": "unknown-action-type",
            "target": "EditorTransformRequest",
            "reason": "action type 不在 12 种联合内（rescale 为 U-03 Frozen 裁剪项）",
            "value": tf_req({"cues": [cue_ok], "action": {"type": "rescale", "index": 0}}),
        },
        {
            "name": "action-unknown-field",
            "target": "EditorTransformRequest",
            "kind": "schema",
            "reason": "action 分支多出未知字段",
            "value": tf_req({
                "cues": [cue_ok],
                "action": {"type": "shift", "indices": [0], "deltaMs": 100, "why": "x"},
            }),
        },
        {
            "name": "save-missing-required-mode",
            "target": "EditorSaveRequest",
            "reason": "save params 缺必填 mode",
            "value": save_req({
                "file": "D:\\素材\\ep01.srt", "cues": [cue_ok],
                "meta": {"newline": "\r\n", "hasBom": False},
            }),
        },
        {
            "name": "illegal-newline",
            "target": "EditorSaveRequest",
            "reason": "newline 只允许 CRLF/LF 字面量",
            "value": save_req({
                "file": "D:\\素材\\ep01.srt", "cues": [cue_ok],
                "meta": {"newline": "crlf", "hasBom": False}, "mode": "save",
            }),
        },
        {
            "name": "progress-scope-not-edit",
            "target": "ProgressEvent",
            "reason": "scope 非 edit（LogScope 只新增 'edit'，D11）",
            "value": {
                "type": "progress", "requestId": "neg-wave-1", "seq": 1,
                "ts": "2026-11-28T02:15:10.500Z", "scope": "download",
                "label": "波形提取 40%", "current": 40, "total": 100, "pct": 40,
            },
        },
        {
            "name": "bad-request-id",
            "target": "EditorLoadRequest",
            "reason": "requestId 含空格与非法字符（正则同 media）",
            "value": {
                "version": "1.0.0", "requestId": "bad id!", "op": "editor.load",
                "params": {"file": "D:\\素材\\ep01.srt"},
            },
        },
        {
            "name": "log-missing-seq",
            "target": "LogEvent",
            "reason": "log 事件缺必填 seq",
            "value": {
                "type": "log", "requestId": "neg-log-1",
                "ts": "2026-11-28T02:15:04.120Z", "level": "info",
                "scope": "edit", "message": "开始加载",
            },
        },
        {
            "name": "error-status-partial",
            "target": "ErrorEnvelope",
            "reason": "编辑 op 无 partial（status 仅 failed|timeout，ADR §4）",
            "value": err_env("editor.transform", "partial", {
                "code": "internal", "message": "一半条目已变换。", "detail": None,
                "retryable": False, "partialOutput": True,
            }),
        },
        {
            "name": "error-code-engine-error-not-in-editor-enum",
            "target": "ErrorEnvelope",
            "kind": "schema",
            "reason": "media 专属错误码不在 editor 枚举内",
            "value": err_env("editor.load", "failed", {
                "code": "engine-error", "message": "引擎错误。", "detail": None,
                "retryable": False, "partialOutput": False,
            }),
        },
        {
            "name": "error-code-nothing-to-do-removed",
            "target": "ErrorEnvelope",
            "kind": "schema",
            "reason": "裁决修正：nothing-to-do 已移出错误码枚举（空选中/无重叠=成功 changed:false+label）",
            "value": err_env("editor.transform", "failed", {
                "code": "nothing-to-do", "message": "没有需要修复的重叠。", "detail": None,
                "retryable": False, "partialOutput": False,
            }),
        },
        {
            "name": "error-code-no-audio-not-in-enum",
            "target": "ErrorEnvelope",
            "kind": "schema",
            "reason": "no-audio 不是错误码（波形成功 hasAudio:false 口径确认）",
            "value": err_env("editor.waveform", "failed", {
                "code": "no-audio", "message": "该媒体没有音频轨。", "detail": None,
                "retryable": False, "partialOutput": False,
            }),
        },
        {
            "name": "waveform-peaks-per-sec-zero",
            "target": "EditorWaveformRequest",
            "reason": "peaksPerSec 最小 1",
            "value": {
                "version": "1.0.0", "requestId": "neg-wave-2", "op": "editor.waveform",
                "params": {"file": "D:\\素材\\ep01.mp4", "peaksPerSec": 0},
            },
        },
        {
            "name": "waveform-noaudio-with-peaks",
            "target": "WaveformSuccess",
            "reason": "hasAudio:false 必须 peaks:[]（ADR §5.4 条件分支）",
            "value": {
                "version": "1.0.0", "requestId": "neg-wave-3", "op": "editor.waveform",
                "ok": True, "status": "ok", "error": None,
                "result": {
                    "peaks": [0.1, 0.2], "durationSec": 12.5,
                    "hasAudio": False, "sampleCount": 0,
                },
            },
        },
        {
            "name": "save-file-negative-bytes",
            "target": "SaveSuccess",
            "reason": "files[].bytes 最小 0",
            "value": {
                "version": "1.0.0", "requestId": "neg-save-2", "op": "editor.save",
                "ok": True, "status": "ok", "error": None,
                "result": {
                    "files": [{"path": "D:\\素材\\ep01.srt", "bytes": -1, "nCues": 1}],
                    "bakCreated": False,
                },
            },
        },
        {
            "name": "ass-style-legacy-key-strike",
            "target": "LoadSuccess",
            "reason": "裁决修正：引擎键名为 strikeout，旧名 strike 不在 21 键集内",
            "value": load_ok([cue_ok], {**style, "strike": False}),
        },
        {
            "name": "ass-style-border-style-invalid",
            "target": "LoadSuccess",
            "reason": "border_style 只允许 1|3（ASS BorderStyle）",
            "value": load_ok([cue_ok], {**style, "border_style": 2}),
        },
    ]

    rejected = 0
    for case in negatives:
        errors = sorted(
            targeted_validator(defs, case["target"]).iter_errors(case["value"]),
            key=lambda e: list(e.path),
        )
        if not errors:
            failures.append({
                "case": f"negative:{case['name']}",
                "expected": "rejected",
                "errors": [],
                "reason": case["reason"],
            })
        else:
            rejected += 1

    report = {
        "schema": str(SCHEMA),
        "schemaDefs": len(defs),
        "examples": example_count,
        "positiveCases": positives,
        "negativeCases": len(negatives),
        "negativesRejected": rejected,
        "actionCoverage": sorted(action_types_seen),
        "errorCodesCovered": sorted(error_codes_seen),
        "failures": failures,
        "ok": not failures,
    }
    out = HERE / "editor-contract-validation.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    summary = {
        "schema_ok": True,
        "schemaDefs": report["schemaDefs"],
        "examples": report["examples"],
        "positiveCases": report["positiveCases"],
        "negativeCases": report["negativeCases"],
        "negativesRejected": report["negativesRejected"],
        "actionsCovered": f"{len(action_types_seen)}/12",
        "failures": len(failures),
        "ok": report["ok"],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if failures:
        print(json.dumps(failures, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
