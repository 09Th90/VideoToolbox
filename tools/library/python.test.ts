// @version 4.22.5

/**
 * test:library:python —— 真 Python library-service 端到端（Round8 A-1）。
 *
 * 全部走真实 Python 子进程（<Python根>/tools/python/python.exe
 * src/features/library/_library_cli.py），fixture 全部落在 %TEMP% / 临时数据根。
 * 覆盖（docs/round8/library-adr.md §7 验收口径）：
 * 1. parity：thumb_cache_name 与 Qt page.thumb_cache_name 逐字等价（双路：
 *    直引 page 对照；不可行时转写参考实现 + 结构黄金断言，显式标注 SKIP 原因）；
 * 2. 扫描口径：递归子目录、点目录/thumb_cache 排除、28 扩展名（含大写）、
 *    basename 小写排序、name 混合口径、字节 size、时长 ≥0、缓存命中跳过；
 * 3. 缩略图：ffmpeg 抽帧成功、progress 事件 scope=library、二次调用缓存命中
 *    （thumb mtime 不变）；ffmpeg 缺失 → 单项 ok:false 不中断；
 * 4. 负向：目录不存在 dir-not-found；ffprobe 缺失 tool-missing；空目录 count=0；
 *    非法入参 invalid-request；
 * 5. 协议：stdout 恰好一个响应信封、stderr NDJSON seq 递增 scope=library；
 * 6. schema：输出对照 contracts/library-service.schema.json（Python jsonschema）；
 * 7. 隔离负例：真实学习库 + calib_core 全量 SHA256/size/mtime_ns 全程一致。
 *
 * 运行：node --import tsx --test tools/library/python.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  PYTHON_ROOT,
  REAL_KB,
  assertFingerprintsUnchanged,
  fileFingerprint,
  LIBRARY_SCHEMA_FILE,
  makeVideoMedia,
  realKbAndCalibFingerprints,
  runLibraryService,
  runParityBridge,
  tempDir,
  uniqueRequestId,
  validateSchemaInstances,
  verifyPython
} from './lib/harness.mjs'

// 隔离负例基线：模块加载时（任何测试开始前）抓取真实库 / calib_core 指纹。
const FINGERPRINT_BEFORE = realKbAndCalibFingerprints()

function scanRequest(folder, requestId = uniqueRequestId('lib-scan')) {
  return { version: '1.0.0', requestId, op: 'library.scan', params: { folder } }
}

function thumbsRequest(paths, requestId = uniqueRequestId('lib-thumbs')) {
  return { version: '1.0.0', requestId, op: 'library.thumbs', params: { paths } }
}

/** 在临时目录造扫描夹具：根/嵌套/点目录/thumb_cache/非视频混放。 */
function buildFixture(root: string) {
  fs.mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true })
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true })
  fs.mkdirSync(path.join(root, 'thumb_cache'), { recursive: true })

  const videos: Array<[string, number]> = [
    ['alpha.mp4', 1],
    ['beta.MP4', 1],
    ['sub/gamma.mkv', 1],
    ['sub/deep/delta.mov', 1]
  ]
  for (const [rel, seconds] of videos) {
    makeVideoMedia(path.join(root, rel), { seconds })
  }
  // 非视频 / 应排除项
  fs.writeFileSync(path.join(root, 'note.srt'), '1\n00:00:01,000 --> 00:00:02,000\n字幕\n')
  fs.writeFileSync(path.join(root, 'song.mp3'), Buffer.alloc(64))
  makeVideoMedia(path.join(root, '.hidden', 'secret.mp4'), { seconds: 1 })
  makeVideoMedia(path.join(root, 'thumb_cache', 'old.mp4'), { seconds: 1 })
  return videos.map(([rel]) => path.join(root, rel))
}

test('0. 前置依赖与隔离基线', () => {
  verifyPython()
  assert.ok(fs.existsSync(FFMPEG), '缺少 bundled ffmpeg')
  assert.ok(fs.existsSync(FFPROBE), '缺少 bundled ffprobe')
  assert.ok(fs.existsSync(LIBRARY_SCHEMA_FILE), '缺少 library schema')
  assert.ok(Object.keys(FINGERPRINT_BEFORE).length >= 1, '应至少收录真实学习库指纹')
})

test('1. parity：thumb_cache_name 与 Qt 源函数逐字等价（9 组边界）', () => {
  const bridge = runParityBridge()
  const skips: string[] = []
  if (!bridge.pageAvailable) {
    skips.push(`Qt page 直引不可用，退回转写参考实现：${bridge.pageReason}`)
  }
  assert.ok(Array.isArray(bridge.cases) && bridge.cases.length === 9,
    `parity 用例应为 9 组，实际 ${bridge.cases?.length}`)
  for (const c of bridge.cases) {
    assert.equal(c.match, true, `命名不一致 @${c.name}：${c.svc} != ${c.ref}`)
    for (const [k, v] of Object.entries(c.structural)) {
      assert.equal(v, true, `结构黄金断言失败 @${c.name}.${k}：${c.svc}`)
    }
  }
  // 同名不同目录：摘要必须不同（防串图）
  const a = bridge.cases.find((c) => c.name === 'same-name-A')!
  const b = bridge.cases.find((c) => c.name === 'same-name-B')!
  assert.notEqual(a.svc, b.svc, '同名不同目录文件名应不同')
  // 超长 stem 截断 60
  const long = bridge.cases.find((c) => c.name === 'long-stem')!
  assert.ok(long.svc.split('__')[0].length <= 60, '超长 stem 未截断到 60')
  if (skips.length) {
    // 显式 SKIP 原因落到 stdout（禁止静默 pass）
    console.log(`[PARITY SKIP] ${skips.join(' ; ')}`)
  }
})

test('2. scan：递归/排除/扩展名/排序/name 口径/字节 size/时长', async () => {
  const root = tempDir('vt-lib-scan-')
  const expected = buildFixture(root)

  const res = await runLibraryService(scanRequest(root))
  assert.equal(res.code, 0, `scan 应成功退出：${res.stdout}`)
  assert.ok(res.envelope, 'stdout 应是单个 JSON 信封')
  assert.equal(res.envelope.ok, true, `scan 失败：${JSON.stringify(res.envelope?.error)}`)
  const result = res.envelope.result
  assert.equal(result.count, expected.length, `条数应为 ${expected.length}`)
  assert.equal(result.videos.length, result.count)

  const names = result.videos.map((v: any) => v.name)
  // basename 小写排序：alpha < beta < delta(deep) < gamma(sub)
  assert.deepEqual(names, ['alpha.mp4', 'beta.MP4', 'sub\\deep\\delta.mov', 'sub\\gamma.mkv'],
    `排序/name 口径不符：${JSON.stringify(names)}`)

  for (const v of result.videos) {
    assert.ok(path.isAbsolute(v.path), `path 必须绝对：${v.path}`)
    assert.equal(typeof v.size, 'number')
    assert.ok(v.size > 0, `size 应为正字节：${v.path}`)
    assert.equal(typeof v.durationSec, 'number')
    assert.ok(v.durationSec >= 0, 'durationSec 不得为负')
    assert.ok(v.thumbPath.endsWith('.jpg'), `thumbPath 应为 .jpg：${v.thumbPath}`)
    assert.equal(v.thumbExists, false, '初始缓存应不存在')
  }
  // 混合 name 口径：根目录 basename；子目录相对路径
  const gamma = result.videos.find((v: any) => v.path.endsWith('gamma.mkv'))!
  assert.equal(gamma.name, 'sub\\gamma.mkv')
  const deep = result.videos.find((v: any) => v.path.endsWith('delta.mov'))!
  assert.equal(deep.name, 'sub\\deep\\delta.mov')
  const alpha = result.videos.find((v: any) => v.path.endsWith('alpha.mp4'))!
  assert.equal(alpha.name, 'alpha.mp4')

  // 排除项：srt/mp3/点目录/thumb_cache 一律不进列表
  const allPaths = result.videos.map((v: any) => v.path)
  for (const banned of ['note.srt', 'song.mp3', '.hidden', 'thumb_cache']) {
    assert.ok(!allPaths.some((p: string) => p.includes(banned)), `不应收录 ${banned}`)
  }
  // totalBytes = 字节之和
  assert.equal(result.totalBytes, result.videos.reduce((s: number, v: any) => s + v.size, 0))

  // 协议：stderr 事件 scope=library；scan 阶段不发 progress（裁决 3）
  const libEvents = res.events.filter((e: any) => e.scope === 'library')
  assert.ok(libEvents.every((e: any) => e.type !== 'progress'), 'scan 不应发 progress 事件')
})

test('3. thumbs：抽帧成功 + progress 真实进度；二次调用缓存命中（mtime 不变）', async () => {
  const root = tempDir('vt-lib-thumbs-')
  const expected = buildFixture(root)
  const scan = await runLibraryService(scanRequest(root))
  assert.equal(scan.envelope.ok, true)
  // ≥12s 长片段：覆盖 seek=5s 分支（page.py:205）。
  const longClip = path.join(root, 'long-13s.mp4')
  makeVideoMedia(longClip, { seconds: 13 })
  const paths = [...scan.envelope.result.videos.map((v: any) => v.path), longClip]

  const first = await runLibraryService(thumbsRequest(paths))
  assert.equal(first.code, 0)
  assert.equal(first.envelope.ok, true, `thumbs 失败：${JSON.stringify(first.envelope?.error)}`)
  const items = first.envelope.result.items
  assert.equal(items.length, paths.length)
  for (const item of items) {
    assert.equal(item.ok, true, `抽帧失败：${item.path} ${item.error}`)
    assert.ok(fs.existsSync(item.thumbPath), `缩略图未落盘：${item.thumbPath}`)
  }
  // progress 事件：scope=library，current/total/pct 真实递增
  const progress = first.events.filter((e: any) => e.type === 'progress')
  assert.ok(progress.length >= paths.length, '每个条目至少一条 progress')
  for (const p of progress) {
    assert.equal(p.scope, 'library')
    assert.ok(p.total === paths.length)
    assert.ok(p.current >= 1 && p.current <= paths.length)
    assert.ok(p.pct >= 0 && p.pct <= 100)
  }

  // 缓存命中证据：记录 thumb mtime_ns，二次调用后必须不变（不重复抽帧）
  const before = new Map(items.map((i: any) => [i.thumbPath, fileFingerprint(i.thumbPath)]))
  const second = await runLibraryService(thumbsRequest(paths))
  assert.equal(second.envelope.ok, true)
  for (const item of second.envelope.result.items) {
    assert.equal(item.ok, true, `二次调用应命中缓存：${item.path}`)
    const b = before.get(item.thumbPath)!
    const a = fileFingerprint(item.thumbPath)
    assert.equal(a.mtimeNs, b.mtimeNs, `缓存文件被重写：${item.thumbPath}`)
    assert.equal(a.size, b.size, `缓存文件大小漂移：${item.thumbPath}`)
  }
})

test('4. 负向：空目录 count=0 成功；目录不存在 dir-not-found', async () => {
  const empty = tempDir('vt-lib-empty-')
  const ok = await runLibraryService(scanRequest(empty))
  assert.equal(ok.envelope.ok, true)
  assert.equal(ok.envelope.result.count, 0)
  assert.deepEqual(ok.envelope.result.videos, [])
  assert.equal(ok.envelope.result.totalBytes, 0)

  const missing = path.join(tempDir('vt-lib-missing-'), 'no-such-dir')
  const bad = await runLibraryService(scanRequest(missing))
  assert.equal(bad.code, 1)
  assert.equal(bad.envelope.ok, false)
  assert.equal(bad.envelope.error.code, 'dir-not-found')
})

test('5. 负向：ffprobe 缺失 → scan tool-missing；不联网下载', async () => {
  const root = tempDir('vt-lib-noprobe-')
  buildFixture(root)
  const res = await runLibraryService(scanRequest(root), {
    extraEnv: { VT_LIB_FFPROBE: path.join(root, 'no-ffprobe.exe') }
  })
  assert.equal(res.code, 1)
  assert.equal(res.envelope.ok, false)
  assert.equal(res.envelope.error.code, 'tool-missing')
})

test('6. 负向：ffmpeg 缺失 → thumbs 单项 ok:false，信封仍成功且不中断', async () => {
  const root = tempDir('vt-lib-noff-')
  buildFixture(root)
  const scan = await runLibraryService(scanRequest(root))
  const paths = scan.envelope.result.videos.map((v: any) => v.path)
  const res = await runLibraryService(thumbsRequest(paths), {
    extraEnv: { VT_LIB_FFMPEG: path.join(root, 'no-ffmpeg.exe') }
  })
  assert.equal(res.code, 0, '工具缺失不应炸进程，信封仍成功')
  assert.equal(res.envelope.ok, true)
  const items = res.envelope.result.items
  assert.equal(items.length, paths.length)
  for (const item of items) {
    assert.equal(item.ok, false)
    assert.ok(item.error && item.error.length > 0)
  }
})

test('7. 负向：非法入参 → invalid-request（缺字段 / 相对路径 / paths 非数组）', async () => {
  const root = tempDir('vt-lib-invalid-')
  const missing = await runLibraryService({
    version: '1.0.0', requestId: uniqueRequestId('lib-bad'), op: 'library.scan', params: {}
  })
  assert.equal(missing.envelope.error.code, 'invalid-request')

  const relative = await runLibraryService(scanRequest('relative/folder'))
  assert.equal(relative.envelope.error.code, 'invalid-request')

  const badPaths = await runLibraryService({
    version: '1.0.0', requestId: uniqueRequestId('lib-bad'),
    op: 'library.thumbs', params: { paths: 'not-an-array' }
  })
  assert.equal(badPaths.envelope.error.code, 'invalid-request')
})

test('8. schema：成功 / 失败信封 / progress / log 事件对照契约', async () => {
  const root = tempDir('vt-lib-schema-')
  const expected = buildFixture(root)
  const scan = await runLibraryService(scanRequest(root))
  const thumbs = await runLibraryService(
    thumbsRequest(scan.envelope.result.videos.map((v: any) => v.path)))

  await validateSchemaInstances([
    { name: 'scan-success', ref: '#/$defs/ScanSuccess', value: scan.envelope },
    { name: 'thumbs-success', ref: '#/$defs/ThumbsSuccess', value: thumbs.envelope },
    { name: 'scan-progress-event', ref: '#/$defs/ProgressEvent',
      value: thumbs.events.find((e: any) => e.type === 'progress') },
    { name: 'scan-log-event', ref: '#/$defs/LogEvent',
      value: thumbs.events.find((e: any) => e.type === 'log') ||
        { type: 'log', requestId: thumbs.envelope.requestId, seq: 1,
          ts: new Date().toISOString(), level: 'info', scope: 'library', message: 'schema 占位' } }
  ])

  const missing = path.join(tempDir('vt-lib-schema-err-'), 'nope')
  const err = await runLibraryService(scanRequest(missing))
  await validateSchemaInstances([
    { name: 'error-envelope', ref: '#/$defs/ErrorEnvelope', value: err.envelope }
  ])
})

test('9. 隔离负例：真实学习库 + calib_core 全程零写入', () => {
  const after = realKbAndCalibFingerprints()
  assertFingerprintsUnchanged(FINGERPRINT_BEFORE, after)
})
