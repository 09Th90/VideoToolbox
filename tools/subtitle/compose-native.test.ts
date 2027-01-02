
/**
 * W2 合成原生执行器：纯函数口径 + 真实 ffmpeg 冒烟。
 *
 * 纯函数部分与 `tools/parity/compose-argv-parity.mjs` 互补：
 * - 差分门禁证明 argv 与 Python 逐字节一致；
 * - 本文件守住执行器的行为分支（not-found / output-conflict / invalid-output /
 *   unique 递增 / 默认输出目录），以及 soft、burn、带音轨三条真实链路能产出文件。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  buildBurnArgv,
  buildMergeArgv,
  buildSoftArgv,
  buildSoftPackArgv,
  defaultComposeName,
  normalizeBurnProfile,
  parseComposeProgress,
  resolveOutputPath
} from '../../apps/desktop/src/main/services/compose-core'
import { agentOutDir, runComposeNative } from '../../apps/desktop/src/main/services/compose-native'
import { resolveFfmpeg } from '../../apps/desktop/src/main/services/ffmpeg'
import { composeSubtitles } from '../../apps/desktop/src/main/services/subtitle-python'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-compose-native-'))
const FFMPEG = resolveFfmpeg()
const HAS_FFMPEG = FFMPEG !== 'ffmpeg' && fs.existsSync(FFMPEG)

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const VIDEO = 'D:\\素材\\视频 1.mp4'
const SUB = 'D:\\素材\\字幕 old.srt'

test('soft argv：mp4=mov_text / mkv=srt，含 progress 与 language=chi', () => {
  const mp4 = buildSoftArgv('ff', VIDEO, SUB, 'D:\\out\\a.mp4')
  assert.deepEqual(mp4, [
    'ff', '-y', '-hide_banner', '-nostdin', '-i', VIDEO,
    '-progress', 'pipe:1', '-nostats', '-i', SUB,
    '-map', '0:v:0', '-map', '0:a?', '-map', '1:0',
    '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text',
    '-metadata:s:s:0', 'language=chi', 'D:\\out\\a.mp4'
  ])
  assert.equal(buildSoftArgv('ff', VIDEO, SUB, 'D:\\out\\a.mkv').at(-4), 'srt')
  assert.throws(() => buildSoftArgv('ff', VIDEO, SUB, 'D:\\out\\a.avi'), /只支持 \.mp4 \/ \.mkv/)
})

test('burn argv：字幕只给安全相对名，cwd 由执行器提供；编码走压缩配方而非 crf18', () => {
  assert.deepEqual(buildBurnArgv('ff', VIDEO, 'sub.ass', 'D:\\out\\a.mp4'), [
    'ff', '-y', '-hide_banner', '-nostdin', '-progress', 'pipe:1', '-nostats', '-hwaccel', 'auto',
    '-i', VIDEO,
    '-vf', 'subtitles=sub.ass',
    '-map', '0:v:0', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-threads', '0', '-profile:v', 'high',
    '-x264-params', 'aq-mode=3:aq-strength=1.0:deblock=-1,-1:psy-rd=1.0,0.15', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy', '-movflags', '+faststart',
    'D:\\out\\a.mp4'
  ])
  // mkv 不吃 movflags
  const mkv = buildBurnArgv('ff', VIDEO, 'sub.ass', 'D:\\out\\a.mkv')
  assert.equal(mkv.includes('-movflags'), false)
  // SRT 没有样式，补一份与编辑页默认字号（46/1080 → 12/288）对齐的 force_style
  const srt = buildBurnArgv('ff', VIDEO, 'sub.srt', 'D:\\out\\a.mp4')
  const vf = String(srt[srt.indexOf('-vf') + 1])
  assert.ok(vf.startsWith("subtitles=sub.srt:force_style='Fontname=Microsoft YaHei,Fontsize=12"))
  // 覆盖档位：NVENC 只认 p1~p7，非 pN 一律落 p5
  const nv = buildBurnArgv('ff', VIDEO, 'sub.ass', 'D:\\out\\a.mp4', {
    encoder: 'nvenc', crf: 28, preset: 'medium', bitrate: 2200, tenBit: true
  })
  assert.ok(nv.includes('hevc_nvenc'))
  assert.equal(nv[nv.indexOf('-preset') + 1], 'p5')
  assert.ok(nv.includes('2200k') && nv.includes('main10'))
  assert.throws(() => normalizeBurnProfile({ crf: 99 }), /crf/)
  assert.throws(() => normalizeBurnProfile({ encoder: 'libx264', tenBit: true }), /10bit/)
})

test('merge argv：srt 走 mov_text；ass+burn 转义引号与反斜杠；ass+mkv 才允许封装', () => {
  const srt = buildMergeArgv({
    ffmpeg: 'ff', video: VIDEO, audio: 'D:\\a.m4a', subtitle: SUB,
    subType: 'srt', audioType: 'm4a', assMode: 'burn', output: 'D:\\o.mp4'
  })
  assert.ok(srt)
  assert.ok(srt.includes('-c:s') && srt.includes('mov_text'))
  assert.equal(srt.at(-1), 'D:\\o.mp4')

  const burn = buildMergeArgv({
    ffmpeg: 'ff', video: VIDEO, audio: 'D:\\a.weba', subtitle: "D:\\素材\\O'clock.ass",
    subType: 'ass', audioType: 'weba', assMode: 'burn', output: 'D:\\o.mp4'
  })
  assert.ok(burn)
  assert.ok(burn.includes("subtitles='D\\:/素材/O\\'clock.ass'"))
  assert.ok(burn.includes('aac') && burn.includes('192k'))

  const mkv = buildMergeArgv({
    ffmpeg: 'ff', video: VIDEO, audio: 'D:\\a.m4a', subtitle: 'D:\\s.ass',
    subType: 'ass', audioType: 'm4a', assMode: 'mkv', output: 'D:\\o.mkv'
  })
  assert.ok(mkv)
  assert.ok(!mkv.includes('mov_text'))

  assert.equal(
    buildMergeArgv({
      ffmpeg: 'ff', video: VIDEO, audio: 'D:\\a.m4a', subtitle: 'D:\\s.ass',
      subType: 'ass', audioType: 'm4a', assMode: 'ignore', output: 'D:\\o.mp4'
    }),
    null
  )
})

test('进度解析：out_time_ms 是微秒，封顶 99，end 才给 100', () => {
  assert.equal(parseComposeProgress('out_time_us=2500000', 10000), 25)
  assert.equal(parseComposeProgress('out_time_ms=999999999', 10000), 99)
  assert.equal(parseComposeProgress('out_time_us=-500', 10000), 0)
  assert.equal(parseComposeProgress('progress=continue', 10000), null)
  assert.equal(parseComposeProgress('progress=end', 10000), 100)
  assert.equal(parseComposeProgress('out_time_us=2500000', 0), null)
  assert.equal(parseComposeProgress('frame=12', 10000), null)
})

test('输出策略：unique 递增、overwrite 直用、fail-if-exists 报 output-exists', () => {
  const taken = new Set(['D:\\o\\a.mp4', 'D:\\o\\a(2).mp4'])
  assert.deepEqual(resolveOutputPath('D:\\o\\a.mp4', 'unique', (p) => taken.has(p)), {
    ok: true,
    path: 'D:\\o\\a(3).mp4'
  })
  assert.deepEqual(resolveOutputPath('D:\\o\\a.mp4', 'overwrite', (p) => taken.has(p)), {
    ok: true,
    path: 'D:\\o\\a.mp4'
  })
  const fail = resolveOutputPath('D:\\o\\a.mp4', 'fail-if-exists', (p) => taken.has(p))
  assert.equal(fail.ok, false)
  assert.equal(!fail.ok && fail.code, 'output-exists')
})

test('默认输出名与目录口径：<stem>.composed.<mp4|mkv> / agent_out/<时间戳>', () => {
  assert.equal(defaultComposeName('D:\\素材\\视频 1.mp4', 'soft'), '视频 1.composed.mp4')
  assert.equal(defaultComposeName('D:\\素材\\视频 1.mp4', 'mkv'), '视频 1.composed.mkv')
  const dir = agentOutDir({
    dataRoot: 'D:\\data',
    now: () => new Date(2026, 11, 2, 3, 4, 5)
  })
  assert.equal(dir, path.join('D:\\data', 'data', 'agent_out', '20261202-030405'))
})

test('执行器先校验输入与输出冲突，不启动 ffmpeg', async () => {
  const missing = await runComposeNative({
    video: path.join(tmp, 'nope.mp4'),
    sub: path.join(tmp, 'nope.srt'),
    mode: 'soft'
  })
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.code, 'not-found')

  const video = path.join(tmp, 'v.mp4')
  const sub = path.join(tmp, 's.srt')
  fs.writeFileSync(video, 'x')
  fs.writeFileSync(sub, 'x')

  const conflict = await runComposeNative({ video, sub, mode: 'soft', out: video })
  assert.equal(!conflict.ok && conflict.code, 'output-conflict')

  const invalid = await runComposeNative({
    video,
    sub,
    mode: 'mkv',
    out: path.join(tmp, 'out.mp4')
  })
  assert.equal(!invalid.ok && invalid.code, 'invalid-output')
})

/** 生成 1 秒测试素材（黑底 + 440Hz），返回 {video, audio, sub}。 */
function makeAssets(): { video: string; audio: string; sub: string } {
  const video = path.join(tmp, 'src.mp4')
  const audio = path.join(tmp, 'src.m4a')
  const sub = path.join(tmp, 'src.srt')
  const make = (args: string[]) => {
    const result = spawnSync(FFMPEG, args, { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, `ffmpeg 生成素材失败：${result.stderr?.slice(-400)}`)
  }
  make([
    '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video
  ])
  make(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', audio])
  fs.writeFileSync(
    sub,
    '1\n00:00:00,000 --> 00:00:00,800\n第一句\n\n2\n00:00:00,800 --> 00:00:01,000\n第二句\n',
    'utf8'
  )
  return { video, audio, sub }
}

test('真实 ffmpeg：soft 产出带字幕轨的 mp4，unique 第二次自动加 (2)', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { video, sub } = makeAssets()
  const out = path.join(tmp, 'soft.mp4')

  const first = await runComposeNative({ video, sub, mode: 'soft', out })
  assert.equal(first.ok, true, first.ok ? '' : first.error)
  assert.equal(first.ok && first.output, out)
  assert.equal(first.ok && first.container, 'mp4')
  assert.ok(fs.statSync(out).size > 0)

  const second = await runComposeNative({ video, sub, mode: 'soft', out })
  assert.equal(second.ok, true, second.ok ? '' : second.error)
  assert.equal(second.ok && second.output, path.join(tmp, 'soft(2).mp4'))
  assert.ok(fs.existsSync(path.join(tmp, 'soft(2).mp4')))

  const probe = spawnSync(
    FFMPEG.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')),
    ['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', out],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal((probe.stdout || '').trim(), 'mov_text', 'soft 必须真的写入 mov_text 字幕轨')
})

test('真实 ffmpeg：burn 硬烧后仍可解码，且不留临时目录', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { video, sub } = makeAssets()
  const out = path.join(tmp, 'burn.mp4')
  const result = await runComposeNative({ video, sub, mode: 'burn', out })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  assert.ok(fs.statSync(out).size > 0)

  const decode = spawnSync(FFMPEG, ['-v', 'error', '-i', out, '-f', 'null', '-'], {
    encoding: 'utf8',
    windowsHide: true
  })
  assert.equal(decode.status, 0, `产物无法解码：${decode.stderr?.slice(-400)}`)
  assert.equal(
    fs.readdirSync(tmp).filter((name) => name.startsWith('.vt_compose_')).length,
    0,
    '临时目录必须清理'
  )
})

test('composeSubtitles 已切原生：成功后返回产物，输出=原视频报 output-conflict', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { video, sub } = makeAssets()
  const out = path.join(tmp, 'service.mp4')
  const logs: string[] = []
  const result = await composeSubtitles(
    { video, sub, container: 'mp4', mode: 'soft', out },
    {
      onLog: (_scope, text) => logs.push(text),
      onProgress: (_scope, label) => logs.push(`progress:${label}`)
    }
  )
  assert.equal(result.ok, true, result.error)
  assert.equal(result.out, out)
  assert.ok(fs.existsSync(out))
  assert.ok(logs.some((line) => line.includes('[完成]')))
  assert.ok(
    !logs.some((line) => /python/i.test(line)),
    '合成链路不允许再出现 Python 调用日志'
  )

  const conflict = await composeSubtitles(
    { video, sub, container: 'mp4', mode: 'soft', out: video },
    { onLog: () => undefined }
  )
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'output-conflict')
})

test('真实 ffmpeg：带 m4a 音轨合并返回 merge，产物含视频+音频+字幕三轨', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const { video, audio, sub } = makeAssets()
  const out = path.join(tmp, 'merge.mp4')
  const result = await runComposeNative({ video, sub, audio, mode: 'soft', out })
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  assert.equal(result.ok && result.mode, 'merge')
  assert.equal(result.ok && result.container, 'mp4')

  const probe = spawnSync(
    FFMPEG.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe')),
    ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', out],
    { encoding: 'utf8', windowsHide: true }
  )
  const types = (probe.stdout || '').trim().split(/\r?\n/).filter(Boolean).sort()
  assert.deepEqual(types, ['audio', 'subtitle', 'video'])
})

test('buildSoftPackArgv：soft/ass 用 mkv 原生 ass 轨且 -c:v copy，绝不重编码', () => {
  const argv = buildSoftPackArgv({
    ffmpeg: 'ff',
    video: VIDEO,
    subtitle: SUB,
    subType: 'ass',
    container: 'mkv',
    output: 'D:\\out\\a.mkv'
  })
  assert.equal(argv[argv.indexOf('-c:v') + 1], 'copy')
  assert.equal(argv[argv.indexOf('-c:s') + 1], 'ass')
  assert.deepEqual(
    argv.slice(argv.indexOf('-map'), argv.indexOf('-map') + 6),
    ['-map', '0:v:0', '-map', '0:a?', '-map', '1:s:0']
  )
  assert.equal(argv.at(-1), 'D:\\out\\a.mkv')
  assert.equal(argv.includes('libx264'), false, '软封装不得重编码视频')
  assert.equal(argv.includes('-movflags'), false, 'mkv 不写 mp4 私有 movflags')
})

test('buildSoftPackArgv：srt+mkv 用 srt 轨；mp4 用 mov_text + language=chi；音频分支选流与转码', () => {
  const mkv = buildSoftPackArgv({
    ffmpeg: 'ff',
    video: VIDEO,
    subtitle: SUB,
    subType: 'srt',
    container: 'mkv',
    output: 'D:\\out\\a.MKV'
  })
  assert.equal(mkv[mkv.indexOf('-c:s') + 1], 'srt')

  const mp4 = buildSoftPackArgv({
    ffmpeg: 'ff',
    video: VIDEO,
    audio: 'D:\\素材\\声.m4a',
    subtitle: SUB,
    subType: 'srt',
    container: 'mp4',
    output: 'D:\\out\\a.mp4'
  })
  assert.deepEqual(
    mp4.slice(mp4.indexOf('-map'), mp4.indexOf('-map') + 6),
    ['-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0']
  )
  assert.equal(mp4[mp4.indexOf('-c:a') + 1], 'copy', 'm4a 音轨可直接拷贝')
  assert.equal(mp4[mp4.indexOf('-c:s') + 1], 'mov_text')
  assert.equal(mp4[mp4.indexOf('-metadata:s:s:0') + 1], 'language=chi')
  assert.equal(mp4[mp4.indexOf('-movflags') + 1], '+faststart')

  const wav = buildSoftPackArgv({
    ffmpeg: 'ff',
    video: VIDEO,
    audio: 'D:\\素材\\声.wav',
    subtitle: SUB,
    subType: 'srt',
    container: 'mkv',
    output: 'D:\\out\\a.mkv'
  })
  assert.equal(wav[wav.indexOf('-c:a') + 1], 'aac', '非 m4a 音轨转 AAC 才能封装')
  assert.equal(wav[wav.indexOf('-b:a') + 1], '192k')
})

test('buildSoftPackArgv：ass 进 mp4 / 容器与扩展名不符 → 抛错而非静默降级', () => {
  assert.throws(
    () =>
      buildSoftPackArgv({
        ffmpeg: 'ff',
        video: VIDEO,
        subtitle: SUB,
        subType: 'ass',
        container: 'mp4',
        output: 'D:\\out\\a.mp4'
      }),
    /ASS 字幕不能用 mov_text/
  )
  assert.throws(
    () =>
      buildSoftPackArgv({
        ffmpeg: 'ff',
        video: VIDEO,
        subtitle: SUB,
        subType: 'srt',
        container: 'mp4',
        output: 'D:\\out\\a.mkv'
      }),
    /\.mp4 结尾/
  )
  assert.throws(
    () =>
      buildSoftPackArgv({
        ffmpeg: 'ff',
        video: VIDEO,
        subtitle: SUB,
        subType: 'ass',
        container: 'mkv',
        output: 'D:\\out\\a.mp4'
      }),
    /\.mkv 结尾/
  )
})

test('runComposeNative：字幕扩展名只收 .srt/.ass，弹幕 .json 直接 invalid-input', async () => {
  const video = path.join(tmp, 'ext-v.mp4')
  const json = path.join(tmp, 'chat.json')
  fs.writeFileSync(video, '')
  fs.writeFileSync(json, '{}')
  const result = await runComposeNative(
    { video, sub: json, mode: 'soft', out: path.join(tmp, 'ext-out.mp4') },
    { ffmpeg: 'ffmpeg-should-not-run' }
  )
  assert.equal(result.ok, false)
  assert.equal(result.code, 'invalid-input')
  assert.match(result.error || '', /仅支持 \.srt 或 \.ass/)
})
