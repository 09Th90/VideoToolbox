# -*- coding: utf-8 -*-
# @version 4.22.5

"""字幕导出 oracle：直接调用源仓 ASRData，产出 4 种排布 × 4 种格式的基准文本。

只读源仓行为，不依赖 GUI：engine_asr_data 的 import 面是 engine_entities +
subtitle_editor_core，均为纯逻辑模块。vtt 在 Python 侧未实现，这里记录异常文本，
由 TS 侧比对「同样失败、同样报文」。

输出（stdout，JSON）：{"layouts": [...], "formats": {...}, "cases": {...}}
"""
from __future__ import annotations

import json
import os
import sys

SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', '视频工具箱', 'src'))
if not os.path.isdir(SRC):
    raise SystemExit(f'oracle: 源仓 src 不存在：{SRC}')
sys.path.insert(0, SRC)

from engine_asr_data import ASRData, ASRDataSeg  # noqa: E402
from engine_entities import SubtitleLayoutEnum  # noqa: E402

# 下拉顺序以 UI 为准（subtitle_interface.py:232），枚举声明顺序不同（仅原文在仅译文前），
# 两者都不可改名：顺序取菜单，取值必须仍是合法枚举成员。
LAYOUTS = ['译文在上', '原文在上', '仅译文', '仅原文']
FORMATS = ['srt', 'ass', 'vtt', 'json', 'txt']

SEGMENTS = [
    ASRDataSeg('Hello world', 0, 1500, translated_text='你好，世界'),
    ASRDataSeg('Second line\nwith break', 2000, 4200, translated_text='第二行\n带换行'),
    ASRDataSeg('Original only', 5000, 6000, translated_text=''),
]


def build() -> ASRData:
    data = ASRData([])
    data.segments = [ASRDataSeg(s.text, s.start_time, s.end_time, translated_text=s.translated_text) for s in SEGMENTS]
    return data


def norm(text: str) -> str:
    return text.replace('\r\n', '\n').replace('\r', '\n')


def main() -> None:
    cases = {}
    for layout in LAYOUTS:
        enum = SubtitleLayoutEnum(layout)
        entry = {}
        data = build()
        entry['srt'] = norm(data.to_srt(layout=enum))
        entry['txt'] = norm(data.to_txt(layout=enum))
        entry['ass'] = norm(data.to_ass(layout=enum))
        entry['json'] = data.to_json()
        try:
            # Python 侧 vtt 未实现：save() 抛 ValueError（Unsupported file extension）
            data.save('probe.vtt')
            entry['vtt'] = {'ok': True}
        except Exception as error:  # noqa: BLE001
            kind = 'unsupported-extension' if 'Unsupported file extension' in str(error) else type(error).__name__
            entry['vtt'] = {'ok': False, 'reason': kind}
        cases[layout] = entry

    payload = {
        'layouts': LAYOUTS,
        'formats': FORMATS,
        'cases': cases,
        'probe': {
            'segment_count': len(SEGMENTS),
            'ass_default_style_lines': len(ASRData._ASS_DEFAULT_STYLE.split('\n'))
        }
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
