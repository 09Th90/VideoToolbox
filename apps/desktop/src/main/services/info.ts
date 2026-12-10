// @version 4.22.5

/**
 * 媒体信息服务：`info:probe` → Python `info <path> --json`。
 *
 * 安全约束（对应验收项）：
 * 1. 只接受**已存在的本地文件**：相对路径、控制字符、URL / file: 协议一律在
 *    启动 Python 之前拒绝；
 * 2. 使用固定 argv 数组 spawn（python-cli 内部无 shell），不拼接命令字符串；
 * 3. 校验发生在调用 Python 之前：路径非法 / URL / 文件不存在时 runner 调用次数为 0；
 * 4. runner 可注入：单元测试用假 runner，不跑真实 ffprobe。
 */
import fs from 'node:fs'
import path from 'node:path'
import type {
  MediaAudioStream,
  MediaInfo,
  MediaProbeErrorCode,
  MediaProbeResult,
  MediaVideoStream
} from '../../shared/types'
import {
  callPythonJson,
  isRecord,
  payloadMessage,
  pythonFailureOf,
  truncateError,
  type PythonReadDeps
} from './status'

/** 控制字符（含 NUL / 换行）会破坏参数语义，直接拒绝。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/
const DRIVE_LETTER = /^[a-z]:/i
const DRIVE_ABSOLUTE = /^[a-z]:[\\/]/i
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i

type MediaPathErrorCode = Extract<
  MediaProbeErrorCode,
  'invalid-path' | 'url-not-allowed' | 'file-not-found' | 'not-a-file'
>

export type MediaPathCheck =
  | { ok: true; path: string }
  | { ok: false; code: MediaPathErrorCode; error: string }

function pathFailure(code: MediaPathErrorCode, message: string): MediaPathCheck {
  return { ok: false, code, error: truncateError(message) }
}

/**
 * 校验 media 路径：非字符串 / 空 / 相对 / 控制字符 → invalid-path；
 * 协议前缀 → url-not-allowed；stat 失败 → file-not-found；非普通文件 → not-a-file。
 */
export function validateMediaPath(input: unknown): MediaPathCheck {
  if (typeof input !== 'string') {
    return pathFailure('invalid-path', '媒体路径必须是字符串。')
  }

  const raw = input.trim()
  if (!raw) return pathFailure('invalid-path', '媒体路径不能为空。')
  if (CONTROL_CHARS.test(raw)) {
    return pathFailure('invalid-path', '媒体路径包含控制字符，已拒绝。')
  }

  // Windows 盘符：C:\ / C:/ 才合法；C:foo 是盘符相对路径，不能交给 Python。
  if (DRIVE_LETTER.test(raw)) {
    if (!DRIVE_ABSOLUTE.test(raw)) {
      return pathFailure('invalid-path', 'Windows 盘符路径必须使用绝对路径：' + raw)
    }
  } else if (URL_SCHEME.test(raw)) {
    return pathFailure('url-not-allowed', '只接受本地文件，拒绝 URL / 协议路径：' + raw)
  }

  if (raw.startsWith('-')) {
    return pathFailure('invalid-path', '媒体路径不能以 - 开头，避免被 Python 当成命令行选项。')
  }
  if (!path.isAbsolute(raw)) {
    return pathFailure('invalid-path', '媒体路径必须是绝对路径：' + raw)
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(raw)
  } catch {
    return pathFailure('file-not-found', '文件不存在或无法访问：' + raw)
  }
  if (!stat.isFile()) {
    return pathFailure('not-a-file', '不是普通文件：' + raw)
  }
  return { ok: true, path: raw }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringField(source: Record<string, unknown>, key: string, fallback = ''): string {
  const value = source[key]
  return typeof value === 'string' ? value : fallback
}

function normalizeVideo(raw: unknown): MediaVideoStream | null {
  if (!isRecord(raw)) return null
  return {
    codec: stringField(raw, 'codec', ''),
    width: numberOrNull(raw.width),
    height: numberOrNull(raw.height),
    fps: numberOrNull(raw.fps)
  }
}

function normalizeAudio(raw: unknown): MediaAudioStream | null {
  if (!isRecord(raw)) return null
  return {
    codec: stringField(raw, 'codec', ''),
    channels: numberOrNull(raw.channels),
    sampleRate: numberOrNull(raw.sample_rate)
  }
}

function normalizeMediaInfo(payload: Record<string, unknown>): MediaInfo | null {
  const file = stringField(payload, 'file', '').trim()
  if (!file) return null

  const kind = payload.kind
  if (kind !== 'video' && kind !== 'audio' && kind !== 'subtitle') return null

  return {
    path: file,
    kind,
    format: stringField(payload, 'format', ''),
    durationSec: numberOrNull(payload.duration_sec),
    sizeBytes: numberOrNull(payload.size_bytes),
    video: normalizeVideo(payload.video),
    audio: normalizeAudio(payload.audio),
    nStreams: numberOrNull(payload.n_streams),
    nCues: numberOrNull(payload.n_cues),
    timeSpan: stringField(payload, 'time_span', ''),
    nTranslated: numberOrNull(payload.n_translated)
  }
}

/** 探测本地媒体 / 字幕文件；校验失败时不会调用 Python。 */
export async function probeMedia(
  filePath: unknown,
  deps: PythonReadDeps = {}
): Promise<MediaProbeResult> {
  const checked = validateMediaPath(filePath)
  if (!checked.ok) return checked

  try {
    const payload = await callPythonJson(
      ['info', checked.path, '--json'],
      deps,
      'Python 媒体信息服务'
    )
    if (payload.ok !== true) {
      return {
        ok: false,
        code: 'python-rejected',
        error: payloadMessage(payload, 'Python 媒体信息服务返回 ok=false，未说明原因。')
      }
    }

    const info = normalizeMediaInfo(payload)
    if (!info) {
      return {
        ok: false,
        code: 'python-contract',
        error: 'Python 媒体信息缺少 file / kind 等必要字段，无法安全渲染。'
      }
    }
    return { ok: true, info }
  } catch (error) {
    return pythonFailureOf(error, '媒体信息服务')
  }
}
