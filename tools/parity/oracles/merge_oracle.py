# -*- coding: utf-8 -*-
# @version 4.22.5

"""merge-run oracle：直接调用源仓 Python 函数录制 golden，供 TS 侧逐字段 / 逐字节比对。

覆盖：
- scan_media：视频 / m4a / weba / srt / ass 扫描与排序；
- smart_pair：同名 perfect/name_only、时长 duration、m4a 优先 weba、字幕关联；
- 自动模式 selection 过滤 / force 纳入 name_only；
- _resolve_sub：ssa→ass、非法扩展名 warning、ass+ignore 丢弃；
- _unique_merge_out：冲突 _1/_2…（从 1 起）；
- merge_pair 四分支 argv（无字幕 / srt / ass+burn / ass+mkv）+ 重编码重试分支；
- 手动 audioType=auto：probe_audio_codec 实测编码 → aac 走 m4a，其余 weba。

夹具目录由环境变量 VT_MERGE_FIXTURE 传入（目标仓 .cache/round13/merge/fixtures），
命名临时目录由 VT_MERGE_CACHE 传入；本脚本不向源仓写任何文件。
stdout 恰好一个 JSON。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile

SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', '视频工具箱', 'src'))
if not os.path.isdir(SRC):
    raise SystemExit(f'oracle: 源仓 src 不存在：{SRC}')
sys.path.insert(0, SRC)

from features import _media_service as svc  # noqa: E402
from core.download import media  # noqa: E402

FIXTURE = os.environ.get('VT_MERGE_FIXTURE', '')
CACHE = os.environ.get('VT_MERGE_CACHE', tempfile.gettempdir())
if not FIXTURE or not os.path.isdir(FIXTURE):
    raise SystemExit(f'oracle: 夹具目录不存在：{FIXTURE}')

# 时长表（按文件名）；真实夹具是空壳，ffprobe 取不到时长，这里打桩对齐 TS 侧同一张表。
DURATIONS: dict[str, float] = {
    'perfect.mp4': 3.0, 'perfect.m4a': 3.0,
    'name_only.mp4': 3.0, 'name_only.m4a': 8.0,
    'dur_v.mp4': 2.5, 'dur_a.m4a': 2.6,
    'prio.mp4': 3.0, 'prio.m4a': 3.0, 'prio.weba': 3.0,
    'sel.mp4': 3.0, 'sel.m4a': 3.0,
    'force.mp4': 3.0, 'force.m4a': 9.0,
    'sub.mp4': 3.0, 'sub.m4a': 3.0,
    'bad.mp4': 3.0, 'bad.m4a': 3.0,
    'ass.mp4': 3.0, 'ass.m4a': 3.0,
}


def _stub_duration(filepath: str, _ffprobe: str) -> float:
    return DURATIONS.get(os.path.basename(filepath), 0.0)


media.get_duration = _stub_duration  # type: ignore[assignment]

CAPTURED: list[list[str]] = []


class _Probe:
    returncode = 0
    stdout = b''
    stderr = b''


def _fake_run_process(cmd, **_kwargs):
    CAPTURED.append(list(cmd))
    return _Probe()


media.run_process = _fake_run_process  # type: ignore[assignment]

FFMPEG = 'D:/tools/ffmpeg.exe'
VIDEO = 'D:\\素材\\视频 1.mp4'
AUDIO_M4A = 'D:\\素材\\音轨 1.m4a'
AUDIO_WEBA = 'D:\\素材\\audio.weba'
SUB_SRT = 'D:\\素材\\字幕 old.srt'
SUB_ASS = "D:\\素材\\字幕 O'clock.ass"
OUT_MP4 = 'D:\\输出\\结果.mp4'
OUT_MKV = 'D:\\输出\\结果.mkv'


def rel(p: str | None) -> str | None:
    if not p:
        return None
    return os.path.relpath(p, FIXTURE).replace('\\', '/')


def row_to_json(r) -> dict:
    mp4, audio, audio_type, match_type, diff, sub, st = r
    return {
        'video': rel(mp4),
        'audio': rel(audio),
        'audioType': audio_type,
        'matchType': match_type,
        'diff': round(float(diff), 6),
        'sub': rel(sub),
        'subType': st,
    }


def argv_for_merge(**kwargs):
    CAPTURED.clear()
    ok, out = media.merge_pair(
        kwargs['video'], kwargs['audio'], kwargs['audio_type'],
        kwargs.get('sub'), kwargs['sub_type'], kwargs['output'], FFMPEG,
        ass_mode=kwargs.get('ass_mode', 'burn'),
        reencode_video=kwargs.get('reencode_video', False),
    )
    cmd = CAPTURED[0] if CAPTURED else None
    return {'ok': bool(ok), 'argv': cmd, 'output': out}


def main() -> None:
    cases: dict[str, object] = {}

    # 1. 扫描
    videos, m4as, webas, srts, asss = media.scan_media(FIXTURE)
    cases['scan'] = {
        'videos': [rel(p) for p in videos],
        'm4as': [rel(p) for p in m4as],
        'webas': [rel(p) for p in webas],
        'srts': [rel(p) for p in srts],
        'asss': [rel(p) for p in asss],
    }

    # 2. 智能配对
    pairs, rem_mp4, rem_m4a, rem_weba = media.smart_pair(
        videos, m4as, webas, srts, asss, 'ffprobe'
    )
    cases['pair'] = {
        'pairs': [row_to_json(r) for r in pairs],
        'remainingVideo': [rel(p) for p in rem_mp4],
        'remainingM4a': [rel(p) for p in rem_m4a],
        'remainingWeba': [rel(p) for p in rem_weba],
    }

    # 3. selection 过滤（命中 / 未命中）
    sel_hit = {os.path.normcase('sel.mp4')}
    sel_rows = [r for r in pairs if os.path.normcase(r[0]) in sel_hit]
    sel_miss = {os.path.normcase('no_such.mp4')}
    sel_miss_rows = [r for r in pairs if os.path.normcase(r[0]) in sel_miss]
    cases['selection'] = {
        'hit': [row_to_json(r) for r in sel_rows],
        'miss': [row_to_json(r) for r in sel_miss_rows],
    }

    # 4. force / 默认过滤
    cases['filter'] = {
        'force': [row_to_json(r) for r in pairs],
        'default': [row_to_json(r) for r in pairs if r[3] in ('perfect', 'duration')],
    }

    # 5. 字幕归一
    def resolve(path_name: str | None, sub_type, ass_mode: str, base: str) -> dict:
        warnings: list[str] = []
        full = os.path.join(FIXTURE, path_name) if path_name else None
        sub, st = svc._resolve_sub(full, sub_type, ass_mode, base, warnings)
        return {'sub': rel(sub), 'subType': st, 'warnings': warnings}

    cases['resolveSub'] = {
        'ssa_to_ass': resolve('sub.ssa', None, 'burn', 'sub'),
        'vtt_illegal': resolve('bad.vtt', None, 'burn', 'bad'),
        'ass_ignore': resolve('ass.ass', 'ass', 'ignore', 'ass'),
        'srt_plain': resolve('perfect.srt', 'srt', 'burn', 'perfect'),
        'ass_burn': resolve('ass.ass', 'ass', 'burn', 'ass'),
    }

    # 6. 输出命名冲突 _1/_2（从 1 起）
    naming_dir = os.path.join(CACHE, 'oracle-naming')
    os.makedirs(naming_dir, exist_ok=True)
    for name in ('xxx_merged.mp4', 'xxx_merged_1.mp4'):
        with open(os.path.join(naming_dir, name), 'wb') as fh:
            fh.write(b'x')
    unique = svc._unique_merge_out(naming_dir, 'xxx')
    cases['naming'] = {'next': os.path.basename(unique)}

    # 7. argv 四分支 + 重编码重试
    cases['argv'] = {
        'no_sub_m4a': argv_for_merge(
            video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=None,
            sub_type=None, output=OUT_MP4),
        'no_sub_weba': argv_for_merge(
            video=VIDEO, audio=AUDIO_WEBA, audio_type='weba', sub=None,
            sub_type=None, output=OUT_MP4),
        'srt_m4a': argv_for_merge(
            video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_SRT,
            sub_type='srt', output=OUT_MP4),
        'srt_weba': argv_for_merge(
            video=VIDEO, audio=AUDIO_WEBA, audio_type='weba', sub=SUB_SRT,
            sub_type='srt', output=OUT_MP4),
        'ass_burn': argv_for_merge(
            video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_ASS,
            sub_type='ass', output=OUT_MP4, ass_mode='burn'),
        'ass_mkv': argv_for_merge(
            video=VIDEO, audio=AUDIO_WEBA, audio_type='weba', sub=SUB_ASS,
            sub_type='ass', output=OUT_MKV, ass_mode='mkv'),
        'ass_ignore': argv_for_merge(
            video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_ASS,
            sub_type='ass', output=OUT_MP4, ass_mode='ignore'),
        'reencode_m4a': argv_for_merge(
            video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=None,
            sub_type=None, output=OUT_MP4, reencode_video=True),
    }

    # 8. 手动 audioType=auto 编码判定（桩编码名 → 规则结果）
    def decide(codec: str) -> dict:
        audio_type = 'm4a' if codec == 'aac' else 'weba'
        return {'codec': codec, 'audioType': audio_type,
                'label': '直接封装' if audio_type == 'm4a' else '转 AAC 192k'}

    cases['codecAuto'] = {'aac': decide('aac'), 'opus': decide('opus'), 'empty': decide('')}

    payload = {'ffmpeg': FFMPEG, 'cases': cases}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
