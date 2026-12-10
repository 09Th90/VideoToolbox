// @version 4.22.5

/**
 * 字幕积木契约冒烟（纯函数 + 静态边界，不启动 Electron）。
 *
 * 覆盖：
 *   - 转录请求只带 language；
 *   - 翻译偏好显式剔除 deeplKey，运行参数仅在 DeepL 时携带本次 Key；
 *   - segments → cues 映射，失败译文不落 ERROR；
 *   - compose 三档映射、audio 透传（无 audio 不带键 / 有 audio 原样 / 空串省略）、
 *     绝对路径校验、宿主缺失不伪造成功；
 *   - 组件 / hook 不出现 window.*、Node / Electron、兄弟页面 import；
 *   - 旧四段 DOM id + pane-compose 保留，page.tsx < 600 行，旧 pages/subtitle 已移除。
 */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import type { SubtitleApi } from '../../../../shared/types'
import {
  buildComposeRequest,
  buildTranslatePreferencePatch,
  buildTranslateRunOptions,
  composeInputIssue,
  normalizeComposeResult,
  normalizeTranslateResult,
  runCompose,
  runTranscribe
} from '../api'
import type { ComposeInputs, TranslateDraft } from '../types'

const ROOT = process.cwd()
const FEATURE = path.join(ROOT, 'src', 'renderer', 'src', 'features', 'subtitle')

function read(relative: string): string {
  return fs.readFileSync(path.join(FEATURE, relative), 'utf8')
}

function allSourceFiles(dir: string): string[] {
  const result: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'verify' || entry.name === 'styles' || entry.name === 'node_modules') continue
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) result.push(...allSourceFiles(target))
    else if (/\.(tsx?|mts)$/.test(entry.name)) result.push(target)
  }
  return result
}

function draft(overrides: Partial<TranslateDraft> = {}): TranslateDraft {
  return {
    service: 'bing',
    enabled: true,
    target: '简体中文',
    threads: 4,
    deeplxEndpoint: '',
    deeplKey: '',
    deeplPro: false,
    ...overrides
  }
}

async function main(): Promise<void> {
  const checks: string[] = []

  // [1] 转录只下发 language。
  {
    const calls: unknown[] = []
    const api = {
      transcribeRun: async (request: unknown) => {
        calls.push(request)
        return {
          ok: true,
          total: 1,
          failed: 0,
          jobs: [{ file: 'a.mp4', ok: true }],
          activeCues: [{ no: 1, start: '00:00:00,000', end: '00:00:01,000', text: 'a' }]
        }
      }
    } as unknown as SubtitleApi
    await runTranscribe(api, ['a.mp4'], '日语')
    const request = calls[0] as { files: string[]; options: Record<string, unknown> }
    assert.deepEqual(request.files, ['a.mp4'])
    assert.deepEqual(request.options, { language: '日语' })
    checks.push('[1] 转录请求只带 language，未携带 source/model/smartSplit/wordTimestamps')
  }

  // [2] 翻译运行参数与偏好补丁。
  {
    const bing = buildTranslateRunOptions(draft())
    assert.equal(JSON.stringify(bing).includes('deeplKey'), false)
    const deepl = buildTranslateRunOptions(draft({ service: 'deepl', deeplKey: 'sk-this-run' }))
    assert.equal(deepl.deeplKey, 'sk-this-run')
    const patch = buildTranslatePreferencePatch(draft({ service: 'deepl', deeplKey: 'sk-this-run' }))
    assert.equal('deeplKey' in patch.translate, false)
    assert.equal(JSON.stringify(patch).includes('sk-this-run'), false)
    checks.push('[2] DeepL Key 只进本次运行参数；偏好补丁无 deeplKey')
  }

  // [3] segments → cues，失败 cue 不写 ERROR。
  {
    const preview = normalizeTranslateResult({
      ok: true,
      total: 2,
      errors: 1,
      cues: [{ no: 9, start: '00:00:09,000', end: '00:00:10,000', text: 'old', translated: 'old' }],
      segments: [
        { no: 1, start: '00:00:00,000', end: '00:00:01,000', source: '原文一', translated: 'ERROR' },
        { no: 2, startMs: 1500, endMs: 2600, source: '原文二', translated: '译文二' }
      ]
    })
    assert.equal(preview.cues.length, 2)
    assert.equal(preview.cues[0]?.text, '原文一')
    assert.equal(preview.cues[0]?.translated, undefined)
    assert.equal(preview.cues[1]?.start, '00:00:01,500')
    assert.equal(preview.cues[1]?.translated, '译文二')
    assert.equal(JSON.stringify(preview.cues).toUpperCase().includes('ERROR'), false)
    assert.equal(preview.errors, 1)
    checks.push('[3] segments 优先映射 cues，失败译文不落 ERROR 字面值')
  }

  // [4] compose 三档映射、audio 透传与拒绝路径。
  {
    const base: ComposeInputs = {
      video: 'D:\\work\\v.mp4',
      sub: 'D:\\work\\s.srt',
      audio: '',
      mode: 'soft',
      out: ''
    }

    // 不选 audio：请求形状与原来一致，不能出现 audio 键。
    const noAudio = buildComposeRequest(base)
    assert.deepEqual(noAudio, {
      video: 'D:\\work\\v.mp4',
      sub: 'D:\\work\\s.srt',
      container: 'mp4',
      mode: 'soft'
    })
    assert.equal('audio' in noAudio, false)

    // 有 audio：绝对路径原样透传。
    const withAudio = buildComposeRequest({ ...base, audio: 'D:\\work\\a.wav' })
    assert.equal(withAudio.audio, 'D:\\work\\a.wav')
    assert.equal('audio' in withAudio, true)
    assert.equal(withAudio.mode, 'soft')

    // 空字符串 / 纯空白视为未选择。
    const emptyAudio = buildComposeRequest({ ...base, audio: '   ' })
    assert.equal('audio' in emptyAudio, false)

    // 三模式保持：mkv→container=mkv + soft；burn→mp4 + burn。
    const mkv = buildComposeRequest({ ...base, mode: 'mkv', out: 'D:\\work\\o.mkv' })
    assert.equal(mkv.container, 'mkv')
    assert.equal(mkv.mode, 'soft')
    const burn = buildComposeRequest({ ...base, mode: 'burn', out: 'D:\\work\\o.mp4' })
    assert.equal(burn.container, 'mp4')
    assert.equal(burn.mode, 'burn')

    // audio 不再阻断；相对路径才阻断。
    assert.equal(composeInputIssue({ ...base, audio: 'D:\\work\\a.wav' }), null)
    assert.match(composeInputIssue({ ...base, audio: 'a.wav' }) ?? '', /绝对路径/)
    assert.match(composeInputIssue({ ...base, video: 'v.mp4' }) ?? '', /绝对路径/)

    // 选择视频 + 字幕 + 可选音轨：真实执行路径的请求对象必须带 audio。
    const calls: unknown[] = []
    const hostApi = {
      composeRun: async (request: unknown) => {
        calls.push(request)
        return { ok: true, out: 'D:\\work\\o.mp4', mode: 'merge', container: 'mp4' }
      }
    } as unknown as SubtitleApi
    const ok = await runCompose(hostApi, { ...base, audio: 'D:\\work\\a.wav' })
    assert.equal(ok.ok, true)
    const sent = calls[0] as Record<string, unknown>
    assert.equal(sent.audio, 'D:\\work\\a.wav')
    assert.equal(sent.video, 'D:\\work\\v.mp4')
    assert.equal(sent.sub, 'D:\\work\\s.srt')

    const noHost = await runCompose({} as SubtitleApi, base)
    assert.equal(noHost.ok, false)
    assert.equal(noHost.code, 'host-not-ready')
    const partial = normalizeComposeResult({ ok: false, out: 'D:\\work\\o.mp4', error: '写入中断' })
    assert.equal(partial.partialOutput, true)
    checks.push('[4] 无 audio 不带字段、有 audio 原样透传、空白视为未选；执行请求含 audio；三模式与宿主缺失 / 半成品语义不变')
  }

  // [5] 静态边界：组件 / hook 不碰宿主，不 import 兄弟页面。
  {
    const sourceFiles = allSourceFiles(FEATURE).filter((file) => !file.endsWith('verify'))
    const violations: string[] = []
    for (const file of sourceFiles) {
      const text = fs.readFileSync(file, 'utf8')
      const relative = path.relative(FEATURE, file).replace(/\\/g, '/')
      if (/window\.(api|filePath)/.test(text)) violations.push(`${relative}: window 宿主直连`)
      if (/from ['"]electron['"]/.test(text) || /from ['"]node:/.test(text)) {
        violations.push(`${relative}: Node / Electron import`)
      }
      if (/from ['"][^'"]*features\/(?!subtitle)/.test(text) || /from ['"][^'"]*\.\.\/pages\//.test(text)) {
        violations.push(`${relative}: 兄弟页面 import`)
      }
    }
    assert.equal(violations.length, 0, violations.join('\n'))
    checks.push(`[5] ${sourceFiles.length} 个积木源文件无 window 直连 / Node-Electron / 兄弟页面 import`)
  }

  // [6] DOM id 与页面行数。
  {
    const pageText = read('page.tsx')
    const allText = allSourceFiles(FEATURE)
      .map((file) => fs.readFileSync(file, 'utf8'))
      .join('\n')
    const ids = [
      'page-subtitle',
      'pane-task',
      'pane-transcribe',
      'pane-translate',
      'pane-calib',
      'pane-compose',
      'taskDrop',
      'taskSummary',
      'taskBody',
      'taskStatus',
      'trBody',
      'trStage',
      'trOut',
      'trResultSummary',
      'tlBody',
      'tlStage',
      'calibAiNote',
      'calibStage',
      'calibProgress'
    ]
    const missing = ids.filter((id) => !allText.includes(`id="${id}"`))
    assert.equal(missing.length, 0, '缺少 DOM id：' + missing.join(','))
    assert.ok(pageText.split(/\r?\n/).length < 600, 'page.tsx 必须 < 600 行')
    checks.push(`[6] 旧四段 DOM id + pane-compose 均在；page.tsx ${pageText.split(/\r?\n/).length} 行`)
  }

  // [7] 旧页已删除，生产代码无引用。
  {
    const oldPage = path.join(ROOT, 'src', 'renderer', 'src', 'pages', 'SubtitlePage.tsx')
    const oldDir = path.join(ROOT, 'src', 'renderer', 'src', 'pages', 'subtitle')
    assert.equal(fs.existsSync(oldPage), false, '旧 SubtitlePage.tsx 仍存在')
    assert.equal(fs.existsSync(oldDir), false, '旧 pages/subtitle 仍存在')
    const production: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'verify' || entry.name === 'node_modules') continue
        const target = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(target)
        else if (/\.(tsx?|mts)$/.test(entry.name)) production.push(target)
      }
    }
    walk(path.join(ROOT, 'src', 'renderer', 'src'))
    const offenders = production.filter((file) => {
      const text = fs.readFileSync(file, 'utf8')
      return /pages\/SubtitlePage|pages\/subtitle/.test(text) && !file.includes(path.join('features', 'subtitle'))
    })
    assert.equal(offenders.length, 0, offenders.join('\n'))
    checks.push('[7] 旧 pages/SubtitlePage + pages/subtitle 已删除；生产代码无引用')
  }

  // [8] feature.json 声明 compose 为可选服务。
  {
    const manifest = JSON.parse(read('feature.json')) as {
      id: string
      services: Array<{ id: string; channel?: string; optional?: boolean }>
    }
    assert.equal(manifest.id, 'subtitle')
    const compose = manifest.services.find((service) => service.id === 'compose.run')
    assert.ok(compose)
    assert.equal(compose.channel, 'compose:run')
    assert.equal(compose.optional, true)
    checks.push('[8] feature.json 声明 compose.run（compose:run，optional）')
  }

  console.log('PASS：字幕积木契约冒烟通过')
  for (const line of checks) console.log('  · ' + line)
}

main().catch((error) => {
  console.error('FAIL：字幕积木契约冒烟失败')
  console.error(error instanceof Error ? error.stack ?? error.message : error)
  process.exitCode = 1
})
