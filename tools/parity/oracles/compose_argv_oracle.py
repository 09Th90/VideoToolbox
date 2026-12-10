# -*- coding: utf-8 -*-
# @version 4.22.5

"""compose argv oracle：直接调用源仓的 argv 构造函数与进度/命名纯函数。

- soft：`features.compose.subtitle_compose_core.build_command`（真实文件校验，故建临时真文件）
- burn：`features._api.commands.compose._burn_argv`（会把字幕复制进 workdir；argv 里不含 workdir）
- 带音轨：`core.download.media.merge_pair`，把模块级 `run_process` 换成立即成功的探针，
  只抓 argv，不真的跑 ffmpeg；返回的 output_path 也一并记录（ASS+mkv 会被改写扩展名）
- 进度：`parse_progress`
- 命名：`_subtitle_service._resolve_output`

输出 stdout JSON，供 compare.mjs 与 TS 侧 actual 逐键比对。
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

import features.compose.subtitle_compose_core as core  # noqa: E402
import features._api.commands.compose as compose_cmd  # noqa: E402
import features._subtitle_service as service  # noqa: E402
from core.download import media  # noqa: E402

FFMPEG = 'D:/tools/ffmpeg.exe'
VIDEO = 'D:\\素材\\视频 1.mp4'
SUB_SRT = 'D:\\素材\\字幕 old.srt'
SUB_ASS = "D:\\素材\\字幕 O'clock.ass"
AUDIO_M4A = 'D:\\素材\\音轨 1.m4a'
AUDIO_WEBA = 'D:\\素材\\audio.weba'
OUT_MP4 = 'D:\\输出\\结果.mp4'
OUT_MKV = 'D:\\输出\\结果.mkv'

CAPTURED: list[list[str]] = []


class _Probe:
    returncode = 0
    stdout = b''
    stderr = b''


def _fake_run_process(cmd, **_kwargs):
    CAPTURED.append(list(cmd))
    return _Probe()


media.run_process = _fake_run_process


def argv_for_merge(**kwargs):
    CAPTURED.clear()
    ok, out = media.merge_pair(
        kwargs['video'], kwargs['audio'], kwargs['audio_type'],
        kwargs.get('sub'), kwargs['sub_type'], kwargs['output'], FFMPEG,
        ass_mode=kwargs.get('ass_mode', 'burn')
    )
    cmd = CAPTURED[0] if CAPTURED else None
    return {'ok': bool(ok), 'argv': cmd, 'output': out}


def main() -> None:
    tmp = tempfile.mkdtemp(prefix='vt_oracle_compose_')
    real_video = os.path.join(tmp, 'v.mp4')
    real_srt = os.path.join(tmp, 's.srt')
    real_ass = os.path.join(tmp, 's.ass')
    for target in (real_video, real_srt, real_ass):
        with open(target, 'wb') as fh:
            fh.write(b'x')

    cases = {}

    # soft：真实文件（build_command 会 isfile 校验），argv 里的临时路径归一成占位路径，
    # 与 TS 侧保持同一组「输入」。
    def normalize(argv, real_out, placeholder):
        return None if argv is None else [
            VIDEO if item == real_video else
            SUB_SRT if item == real_srt else
            placeholder if item == real_out else item
            for item in argv
        ]

    for name, out, placeholder in (
        ('soft_mp4', os.path.join(tmp, 'o.mp4'), OUT_MP4),
        ('soft_mkv', os.path.join(tmp, 'o.mkv'), OUT_MKV),
    ):
        argv, err = core.build_command(FFMPEG, real_video, real_srt, out)
        cases[name] = {'err': err, 'argv': normalize(argv, out, placeholder)}

    # 不支持的容器
    argv, err = core.build_command(FFMPEG, real_video, real_srt, os.path.join(tmp, 'o.avi'))
    cases['soft_avi'] = {'err': err, 'argv': argv}

    # burn：只影响 argv 里的安全相对名；workdir 里必须有字幕文件
    for name, sub in (('burn_srt', real_srt), ('burn_ass', real_ass)):
        workdir = tempfile.mkdtemp(prefix='vt_burn_')
        argv = compose_cmd._burn_argv(FFMPEG, VIDEO, sub, OUT_MP4, workdir)
        cases[name] = {'err': '', 'argv': argv, 'copied': os.path.isfile(
            os.path.join(workdir, 'sub' + os.path.splitext(sub)[1]))}

    # 带音轨四条分支（argv 不依赖文件存在）
    cases['merge_srt_m4a'] = argv_for_merge(
        video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_SRT,
        sub_type='srt', output=OUT_MP4)
    cases['merge_srt_weba'] = argv_for_merge(
        video=VIDEO, audio=AUDIO_WEBA, audio_type='weba', sub=SUB_SRT,
        sub_type='srt', output=OUT_MP4)
    cases['merge_ass_burn'] = argv_for_merge(
        video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_ASS,
        sub_type='ass', output=OUT_MP4, ass_mode='burn')
    cases['merge_ass_mkv'] = argv_for_merge(
        video=VIDEO, audio=AUDIO_WEBA, audio_type='weba', sub=SUB_ASS,
        sub_type='ass', output=OUT_MP4, ass_mode='mkv')
    cases['merge_ass_ignore'] = argv_for_merge(
        video=VIDEO, audio=AUDIO_M4A, audio_type='m4a', sub=SUB_ASS,
        sub_type='ass', output=OUT_MP4, ass_mode='ignore')

    # 进度：单位是微秒的坑要露出来
    progress_lines = [
        'out_time_us=0',
        'out_time_us=1250000',
        'out_time_ms=999999999',
        'out_time_us=-500',
        'progress=continue',
        'progress=end',
        'out_time_us=abc',
        'frame=12',
        '',
    ]
    cases['progress'] = {line: core.parse_progress(line, 10000) for line in progress_lines}
    cases['progress_no_total'] = {line: core.parse_progress(line, 0) for line in progress_lines}

    # 命名策略：unique 递增 / fail-if-exists / overwrite
    naming_dir = tempfile.mkdtemp(prefix='vt_name_')
    target = os.path.join(naming_dir, 'r.mp4')
    for name in (target, os.path.join(naming_dir, 'r(2).mp4')):
        with open(name, 'wb') as fh:
            fh.write(b'x')

    def resolve(policy):
        try:
            return {'ok': True, 'path': os.path.basename(service._resolve_output(target, policy))}
        except service.ServiceError as e:
            # 绝对路径含两侧各自的临时目录，只留文件名（语义仍是同一句话）
            message = e.message.replace(target, os.path.basename(target))
            return {'ok': False, 'code': e.code, 'message': message}

    cases['naming'] = {p: resolve(p) for p in ('unique', 'overwrite', 'fail-if-exists')}

    payload = {
        'ffmpeg': FFMPEG,
        'cases': cases,
        'probe': {
            'soft_codecs': dict(core.SOFT_CODECS),
        },
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
