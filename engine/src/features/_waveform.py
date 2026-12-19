# -*- coding: utf-8 -*-
# @version 4.25.0
"""waveform —— ffmpeg 波形峰值提取（Round7/I5 P1 提取副本，纯 stdlib 无 Qt）。

从 ``features/subtitle_edit/subtitle_editor_media.py`` L76-253 **提取副本**，
供 ``_editor_service``（editor.waveform，ADR-0003 §5.4 / D9）使用；回调
``on_progress`` / ``should_stop`` 保持普通 callable（源文件本就不依赖 Qt 信号）。
副本来源行号：

==========================  ==========================================
内容                         subtitle_editor_media.py 行号
==========================  ==========================================
PEAKS_PER_SEC               L79
WAVE_CACHE_DIRNAME          L80（值改为 "waveform_cache"，ADR-0003 D9）
probe_duration              L83-92
extract_peaks               L95-165
_ffprobe_of                 L168-171
_unpack_s16                 L174-181
WaveformCache               L184-253
==========================  ==========================================

与源文件的差异：仅 ``WAVE_CACHE_DIRNAME`` 由 ``"waveforms"`` 改为
``"waveform_cache"``（缓存目录按 ADR D9 落 ``<数据根>/data/waveform_cache/``，
宿主以 ``<数据根>/data`` 作为 data_root 传入）；其余逐字一致。
``subtitle_editor_media.py`` 一字未改。
"""
import hashlib
import json
import os
import subprocess
import sys
import threading

# =============================================================
# 1. ffprobe / 波形峰值提取
# =============================================================
PEAKS_PER_SEC = 200          # 5ms 一个峰值点：一屏一秒约 200px 时够用
WAVE_CACHE_DIRNAME = "waveform_cache"   # ADR-0003 D9（源为 "waveforms"）


def probe_duration(ffprobe, path):
    """用 ffprobe 取媒体时长（秒，float）；失败返回 0.0。"""
    try:
        r = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", path],
            capture_output=True, timeout=30)
        return float(r.stdout.decode("utf-8", "replace").strip() or 0.0)
    except Exception:  # noqa: BLE001
        return 0.0


def extract_peaks(ffmpeg, path, peaks_per_sec=PEAKS_PER_SEC, on_progress=None,
                  should_stop=None):
    """把音频解码成峰值序列（0-255 的 bytearray），全程流式，不吃内存。

    做法：让 ffmpeg 输出 16kHz 单声道 s16le 到管道，按 `16000/peaks_per_sec`
    个采样一组取「绝对值最大」，归一化到 0-255。1 小时音频约 720KB。

    on_progress(0-100) 用于界面进度；should_stop() 返回 True 时提前退出。
    返回 (peaks: bytearray, duration_sec: float)。
    """
    src_rate = 16000
    group = max(1, src_rate // max(1, peaks_per_sec))
    # -vn 丢弃视频；-f s16le 裸 PCM；输出到 stdout
    cmd = [ffmpeg, "-v", "error", "-i", path, "-vn",
           "-ac", "1", "-ar", str(src_rate), "-f", "s16le", "-"]
    duration = probe_duration(_ffprobe_of(ffmpeg), path)
    peaks = bytearray()
    total_bytes = 0
    carry = b""
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    # v1.16.5 修复：读循环此前无超时——ffmpeg 挂起（坏文件 / 解码死锁 / 网络
    # 流不响应）时 proc.stdout.read() 会永久阻塞，波形提取整块卡死。看门狗
    # 到点直接 kill，read 随即返回 EOF，循环自然退出（10 分钟为 1 小时音频
    # 解码实测耗时的数量级上限）。
    def _wd_kill():
        try:
            proc.kill()
        except Exception:  # noqa: BLE001
            pass

    _wd = threading.Timer(600.0, _wd_kill)
    _wd.daemon = True
    _wd.start()
    try:
        while True:
            if should_stop and should_stop():
                proc.kill()
                break
            chunk = proc.stdout.read(1 << 18)      # 256KB
            if not chunk:
                break
            total_bytes += len(chunk)
            buf = carry + chunk
            n = len(buf) // (group * 2)
            usable = n * group * 2
            carry = buf[usable:]
            if n:
                samples = _unpack_s16(buf[:usable])
                for i in range(0, len(samples), group):
                    seg = samples[i:i + group]
                    peak = max(max(seg), -min(seg))
                    peaks.append(min(255, peak * 255 // 32768))
            if on_progress and duration > 0:
                sec = total_bytes / (src_rate * 2)
                on_progress(min(99, int(sec * 100 / duration)))
    finally:
        _wd.cancel()
        try:
            proc.stdout.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            # v1.16.5：超时仍未退出则强杀（此前 TimeoutExpired 未捕获会冒泡，
            # 把一次正常的「提前停止」变成异常）
            _wd_kill()
    if on_progress:
        on_progress(100)
    return peaks, duration


def _ffprobe_of(ffmpeg):
    """由 ffmpeg 路径推 ffprobe 路径（同目录同名规则）。"""
    d, n = os.path.split(ffmpeg)
    return os.path.join(d, n.replace("ffmpeg", "ffprobe"))


def _unpack_s16(buf):
    """把 s16le 字节解成 int 列表（用 stdlib array，比 struct 循环快得多）。"""
    import array
    a = array.array("h")
    a.frombytes(buf)
    if sys.byteorder == "big":
        a.byteswap()
    return a


class WaveformCache:
    """波形峰值磁盘缓存。

    键 = 媒体文件绝对路径 + 大小 + mtime + 分辨率，任一变化即失效；
    落到 ``<data_root>/waveform_cache/<md5>.bin``（裸峰值）+ 同名 `.json`
    （元信息）；目录名按 ADR-0003 D9 改自源文件的 ``waveforms``。
    """

    def __init__(self, data_root, ffmpeg, ffprobe=None, peaks_per_sec=PEAKS_PER_SEC):
        self.dir = os.path.join(data_root, WAVE_CACHE_DIRNAME)
        self.ffmpeg = ffmpeg
        self.ffprobe = ffprobe or _ffprobe_of(ffmpeg)
        self.peaks_per_sec = peaks_per_sec

    def _key(self, media_path):
        try:
            st = os.stat(media_path)
            sig = "%s|%d|%d|%d" % (os.path.abspath(media_path), st.st_size,
                                  int(st.st_mtime), self.peaks_per_sec)
        except OSError:
            sig = "%s|missing" % os.path.abspath(media_path)
        return hashlib.md5(sig.encode("utf-8", "replace")).hexdigest()

    def paths(self, media_path):
        k = self._key(media_path)
        return (os.path.join(self.dir, k + ".bin"),
                os.path.join(self.dir, k + ".json"))

    def load(self, media_path):
        """命中则返回 (peaks, duration)，否则 (None, 0.0)。"""
        b, j = self.paths(media_path)
        if not (os.path.isfile(b) and os.path.isfile(j)):
            return None, 0.0
        try:
            with open(j, encoding="utf-8") as fh:
                meta = json.load(fh)
            with open(b, "rb") as fh:
                peaks = bytearray(fh.read())
            return peaks, float(meta.get("duration", 0.0))
        except Exception:  # noqa: BLE001
            return None, 0.0

    def save(self, media_path, peaks, duration):
        b, j = self.paths(media_path)
        os.makedirs(self.dir, exist_ok=True)
        tmp_b, tmp_j = b + ".part", j + ".part"
        with open(tmp_b, "wb") as fh:
            fh.write(bytes(peaks))
        with open(tmp_j, "w", encoding="utf-8") as fh:
            json.dump({"duration": duration, "pps": self.peaks_per_sec,
                       "count": len(peaks),
                       "src": os.path.abspath(media_path)}, fh,
                      ensure_ascii=False)
        os.replace(tmp_b, b)
        os.replace(tmp_j, j)

    def get_or_build(self, media_path, on_progress=None, should_stop=None):
        """先查缓存，未命中则提取并落盘。返回 (peaks, duration)。"""
        peaks, duration = self.load(media_path)
        if peaks is not None:
            if on_progress:
                on_progress(100)
            return peaks, duration
        peaks, duration = extract_peaks(self.ffmpeg, media_path,
                                        self.peaks_per_sec, on_progress, should_stop)
        if peaks:
            try:
                self.save(media_path, peaks, duration)
            except Exception:  # noqa: BLE001
                pass          # 缓存失败不影响使用
        return peaks, duration
