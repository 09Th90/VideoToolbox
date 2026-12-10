# -*- coding: utf-8 -*-
# @version 4.22.5

"""split 纯函数 oracle：直接调用源仓 `features/split/video_split.py`。

覆盖：
- plan_split：points 正常 / 重复 / 反序 / 含 00:00:00 / 越界 / 超近切点 / 只剩 0；
  durations 正常 / 超片长 / 超短片 / 片尾追加 / 片尾余量过小 / 单段；混用语法报错；
- parse_hms / parse_duration / tokenize / classify 单 token 口径；
- _target_ext 白名单各分支；_copy_cmd / _encode_cmd argv 逐字节；
- _unique 从 _2 起；hms / stamp 边界。

输出 stdout JSON，供 compare.mjs 与 TS 侧 split-actual.mts 逐键比对。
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

import features.split.video_split as vsp  # noqa: E402

FFMPEG = 'ffmpeg'
SRC_FILE = 'D:\\src\\v.mp4'
OUT_FILE = 'D:\\out\\x.mp4'


def plan(dur: float, text: str, kind: str = 'auto') -> dict:
    try:
        return {'ok': True, 'plan': vsp.plan_split(dur, text, kind)}
    except vsp.SplitError as e:
        return {'ok': False, 'error': str(e)}


def hms_case(token: str) -> dict:
    try:
        return {'ok': True, 'value': vsp.parse_hms(token)}
    except vsp.SplitError as e:
        return {'ok': False, 'error': str(e)}


def dur_case(token: str) -> dict:
    try:
        return {'ok': True, 'value': vsp.parse_duration(token)}
    except vsp.SplitError as e:
        return {'ok': False, 'error': str(e)}


def classify_case(tokens: list[str]) -> dict:
    try:
        return {'ok': True, 'value': vsp.classify(tokens)}
    except vsp.SplitError as e:
        return {'ok': False, 'error': str(e)}


def ext_case(vcodec: str, acodec: str, has_audio: bool, prefer_mp4: bool = True) -> str:
    info = {'vcodec': vcodec, 'acodec': acodec, 'has_audio': has_audio}
    return vsp._target_ext(info, prefer_mp4)


def main() -> None:
    cases: dict[str, object] = {}

    # ---- points ----
    cases['points_normal'] = plan(10, '00:00:02, 00:00:05')
    cases['points_duplicate'] = plan(10, '00:00:02, 00:00:02, 00:00:07')
    cases['points_reversed'] = plan(10, '00:00:07, 00:00:02')
    cases['points_with_zero'] = plan(10, '00:00:00, 00:00:03, 00:00:07')
    cases['points_oob'] = plan(10, '00:00:09')
    cases['points_too_close'] = plan(10, '00:00:02, 00:00:02.5')
    cases['points_only_zero'] = plan(10, '00:00:00')

    # ---- durations ----
    cases['dur_normal'] = plan(10, '3s, 3s')
    cases['dur_exceed'] = plan(10, '8s, 8s')
    cases['dur_too_short'] = plan(10, '0.5s, 3s')
    cases['dur_tail_appended'] = plan(10, '4s, 4s')
    cases['dur_tail_small'] = plan(10, '4s, 5.7s')
    cases['dur_single_segment'] = plan(10, '9.7s')

    # ---- 混用语法 ----
    cases['mixed_syntax'] = plan(10, '00:00:02, 3s')

    # ---- 单 token 解析 ----
    cases['parse_hms'] = {
        'hhmmss': hms_case('01:02:03'),
        'mmss': hms_case('02:03'),
        'ss': hms_case('45'),
        'fullwidth_colon': hms_case('01：02：03'),
        'float': hms_case('00:00:02.5'),
        'negative': hms_case('-00:01:00'),
        'sec_ge60': hms_case('00:00:60'),
        'bad': hms_case('abc'),
        'three_parts_bad': hms_case('01:02:03:04'),
    }
    cases['parse_duration'] = {
        'hms': dur_case('1h30m20s'),
        'm_only': dur_case('90m'),
        's_only': dur_case('45s'),
        'chinese': dur_case('1时30分20秒'),
        'plain_number': dur_case('120'),
        'zero': dur_case('0s'),
        'bad': dur_case('xyz'),
    }
    cases['tokenize'] = vsp.tokenize('00:00:02，01:00:00；02:00:00、03:00:00 04:00:00\n05:00:00')
    cases['classify'] = {
        'points': classify_case(['00:00:02', '01:00:00']),
        'durations': classify_case(['3s', '90m']),
        'empty': classify_case([]),
        'mixed': classify_case(['00:00:02', '3s']),
    }

    # ---- 容器后缀白名单 ----
    cases['target_ext'] = {
        'h264_aac': ext_case('h264', 'aac', True),
        'h264_mp3': ext_case('h264', 'mp3', True),
        'hevc_eac3': ext_case('hevc', 'eac3', True),
        'h264_no_audio': ext_case('h264', '', False),
        'vp9_opus': ext_case('vp9', 'opus', True),
        'vp8_vorbis': ext_case('vp8', 'vorbis', True),
        'force_mkv': ext_case('h264', 'aac', True, prefer_mp4=False),
    }

    # ---- argv 逐字节 ----
    cases['argv_copy'] = vsp._copy_cmd(FFMPEG, SRC_FILE, OUT_FILE, 1.2, 2)
    cases['argv_encode'] = vsp._encode_cmd(FFMPEG, SRC_FILE, OUT_FILE, 0, 2.25)

    # ---- _unique：冲突后缀从 _2 起 ----
    name_dir = tempfile.mkdtemp(prefix='vt_split_name_')
    target = os.path.join(name_dir, 'r.mp4')
    with open(target, 'wb') as fh:
        fh.write(b'x')
    with open(os.path.join(name_dir, 'r_2.mp4'), 'wb') as fh:
        fh.write(b'x')
    unique = vsp._unique(target)
    cases['unique'] = {
        'taken': [os.path.basename(target), 'r_2.mp4'],
        'resolved': os.path.basename(unique),
    }

    # ---- hms / stamp 边界 ----
    cases['hms'] = {
        'zero': vsp.hms(0),
        'plain': vsp.hms(3661),
        'round_sec': vsp.hms(59.6),
        'frac': vsp.hms(3661.4, True),
        'negative_clamped': vsp.hms(-5),
    }
    cases['stamp'] = {
        'plain': vsp.stamp(3661),
        'zero': vsp.stamp(0),
    }

    payload = {'ffmpeg': FFMPEG, 'src': SRC_FILE, 'out': OUT_FILE, 'cases': cases}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
