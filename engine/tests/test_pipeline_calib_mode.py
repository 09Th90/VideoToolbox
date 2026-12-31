# -*- coding: utf-8 -*-
"""流水线 calib_mode 归一测试：detect-mode 输出的 DETECT= 前缀不得污染 job.calib_mode。

运行：
    tools/python/python.exe -B -m unittest discover -s tests -p "test_pipeline_calib_mode.py" -v
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_calib_mode_test_")

from features.pipeline import pipeline  # noqa: E402


class PipelineCalibModeTest(unittest.TestCase):
    def test_detect_calib_mode_strips_detect_prefix(self):
        cases = [
            ("DETECT=bi\n", "bi"),
            ("日志行\nDETECT=pgr-en\n", "pgr-en"),
            ("DETECT=ak\n", "ak"),
        ]
        for stdout, expected in cases:
            with self.subTest(stdout=stdout):
                fake = mock.Mock(returncode=0, stdout=stdout)
                with mock.patch.object(pipeline.subprocess, "run", return_value=fake):
                    self.assertEqual(pipeline._detect_calib_mode("dummy.srt"), expected)

        with mock.patch.object(pipeline.subprocess, "run", side_effect=OSError("boom")):
            self.assertEqual(pipeline._detect_calib_mode("dummy.srt"), "bi")

    def test_job_from_dict_normalizes_dirty_mode_and_keeps_empty(self):
        dirty = pipeline.Job.from_dict({"id": "t1", "name": "t", "dir": "", "calib_mode": "DETECT=bi"})
        self.assertEqual(dirty.calib_mode, "bi")
        pgr = pipeline.Job.from_dict({"id": "t2", "name": "t", "dir": "", "calib_mode": "DETECT=pgr-en"})
        self.assertEqual(pgr.calib_mode, "pgr-en")
        empty = pipeline.Job.from_dict({"id": "t3", "name": "t", "dir": ""})
        self.assertEqual(empty.calib_mode, "")

    def test_normalize_calib_mode_helper(self):
        self.assertEqual(pipeline._normalize_calib_mode(""), "")
        self.assertEqual(pipeline._normalize_calib_mode("DETECT=bi"), "bi")
        self.assertEqual(pipeline._normalize_calib_mode("--mode pgr-en"), "pgr-en")
        self.assertEqual(pipeline._normalize_calib_mode("wuwa-bi"), "bi")


if __name__ == "__main__":
    unittest.main()
