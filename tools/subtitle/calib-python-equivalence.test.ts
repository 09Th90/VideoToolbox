// @version 4.22.5

/**
 * test:calib —— 生产 Python 双路逐字节等价。
 *
 * 左路：IPC 适配器 calibrateSubtitle（真实 Python subtitle-service）。
 * 右路：直接调用 Python 引擎 CLI（agent_cli.py calibrate）。
 * 覆盖：4 个既有格式夹具 + 11 个旧模式键（ja/jpe/ko/ak/akko/zho/pgren/pgr/wwoc/react/zel）。
 * pgr 为“空表 + 侧车覆盖”模式：真实译稿在侧车规则下产生 2 处改动，仍按双路等价断言。
 * 旧 TS processBuffer 测试与引擎已随 I3 退役删除，不再保留 legacy 脚本。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  PYTHON_EXE,
  PYTHON_ROOT,
  SERVICE_ENTRY,
  TS_ROOT,
  runDirectCalibrate,
  runSubtitleService,
  srtStructure,
  tempDir,
  assertTimelineUnchanged,
  readBytes,
  readText,
  uniqueRequestId,
  verifyPython
} from './lib/harness.mjs'
import { calibrateSubtitle } from '../../apps/desktop/src/main/services/subtitle-python'
import { configurePythonCli } from '../../apps/desktop/src/main/services/python-cli'

process.env.VT_PYTHON_ROOT = PYTHON_ROOT
process.env.VT_PYTHON_EXE = PYTHON_EXE
process.env.VT_SUBTITLE_SERVICE_ENTRY = SERVICE_ENTRY
configurePythonCli({ root: PYTHON_ROOT, executable: PYTHON_EXE })

const FIXTURES = path.join(TS_ROOT, 'tools', 'fixtures')

type FormatCase = {
  name: string
  file: string
  mode: string
  fixEn: boolean
  changes: number
  eol: 'lf' | 'crlf'
  bom: boolean
}

const FORMAT_CASES: FormatCase[] = [
  { name: 'bi', file: 'fixture_bi.srt', mode: 'bi', fixEn: false, changes: 108, eol: 'lf', bom: false },
  { name: 'bi-crlf', file: 'fixture_bi_crlf.srt', mode: 'bi', fixEn: false, changes: 108, eol: 'crlf', bom: true },
  { name: 'endo', file: 'fixture_endo.srt', mode: 'endo', fixEn: false, changes: 41, eol: 'lf', bom: false },
  { name: 'fixen', file: 'fixture_fixen.srt', mode: 'bi', fixEn: true, changes: 28, eol: 'lf', bom: false }
]

const MODE_CASES: Array<{ input: string; key: string }> = [
  { input: 'ja', key: 'wuwa-ja' },
  { input: 'jpe', key: 'endo-ja' },
  { input: 'ko', key: 'wuwa-ko' },
  { input: 'ak', key: 'ak' },
  { input: 'akko', key: 'ak-ko' },
  { input: 'zho', key: 'zho' },
  { input: 'pgren', key: 'pgr-en' },
  { input: 'pgr', key: 'pgr' },
  { input: 'wwoc', key: 'wwoc' },
  { input: 'react', key: 'react' },
  { input: 'zel', key: 'zel' }
]

function fixture(file: string): string {
  const full = path.join(FIXTURES, file)
  assert.ok(fs.existsSync(full), `夹具不存在：${full}`)
  return full
}

test('Python 路径固定为真实生产链路（非旧 TS 引擎）', () => {
  verifyPython()
  assert.ok(fs.existsSync(path.join(PYTHON_ROOT, 'src', 'features', '_subtitle_service.py')))
  // 生产默认入口 <Python root>/src/subtitle_service.py 当前缺失；测试通过
  // VT_SUBTITLE_SERVICE_ENTRY 指到 _subtitle_cli.py。该项在基线文档中记录为
  // R4-OPEN-01，不在测试里把缺失写成永久契约。
})

for (const item of FORMAT_CASES) {
  test(`格式夹具 ${item.name}：IPC 产物 == 直接 Python 引擎产物`, async () => {
    const dir = tempDir(`vt-calib-${item.name}-`)
    const src = fixture(item.file)
    const ipcOut = path.join(dir, 'ipc', `${item.name}.srt`)
    const directOut = path.join(dir, 'direct', `${item.name}.srt`)
    const ipcReport = ipcOut.replace(/\.srt$/, '.md')
    const directReport = directOut.replace(/\.srt$/, '.md')

    const logs: string[] = []
    const result = await calibrateSubtitle(
      {
        src,
        out: ipcOut,
        mode: item.mode,
        fixEn: item.fixEn,
        statsOnly: false,
        report: true,
        ai: false
      },
      { onLog: (_scope, message) => logs.push(message) }
    )

    assert.equal(result.ok, true, result.error || 'calibrateSubtitle failed')
    assert.equal(result.changes, item.changes, `changes=${result.changes}，期望 ${item.changes}`)
    assert.ok(fs.existsSync(result.out), `IPC 产物不存在：${result.out}`)
    assert.ok(fs.existsSync(ipcReport), `IPC 报告不存在：${ipcReport}`)
    assert.ok(fs.statSync(ipcReport).size > 0, 'IPC 报告为空')

    fs.mkdirSync(path.dirname(directOut), { recursive: true })
    const direct = runDirectCalibrate({
      src,
      out: directOut,
      report: directReport,
      mode: item.mode,
      fixEn: item.fixEn
    })
    assert.equal(direct.status, 0, direct.stderr.slice(-500))
    assert.ok(fs.existsSync(directOut), `直接引擎产物不存在：${directOut}`)

    const ipcBytes = readBytes(result.out)
    const directBytes = readBytes(directOut)
    assert.ok(ipcBytes.equals(directBytes), `字节不一致：IPC=${ipcBytes.length} / Python=${directBytes.length}`)

    const srcText = readText(src)
    const outText = ipcBytes.toString('utf8')
    const structure = srtStructure(outText)
    assert.equal(structure.eol, item.eol, `换行类型=${structure.eol}`)
    assert.equal(structure.bom, item.bom, `BOM=${structure.bom}`)
    assertTimelineUnchanged(srcText, outText)

    // 报告是两侧同源引擎生成，只断言存在与可读，不做字节比较（报告含路径）。
    const directReportText = readText(directReport)
    assert.ok(directReportText.length > 0, '直接引擎报告为空')
  })
}

for (const item of MODE_CASES) {
  test(`旧模式映射 ${item.input} → ${item.key}：服务产物 == 直接引擎产物`, async () => {
    const dir = tempDir(`vt-calib-mode-${item.input}-`)
    const src = fixture(`mode_${item.input}.srt`)
    const serviceOut = path.join(dir, 'service', `${item.input}.srt`)
    const directOut = path.join(dir, 'direct', `${item.input}.srt`)
    const serviceReport = serviceOut.replace(/\.srt$/, '.md')
    const directReport = directOut.replace(/\.srt$/, '.md')

    const raw = await runSubtitleService({
      version: '1.0.0',
      requestId: uniqueRequestId(`mode-${item.input}`),
      op: 'calibrate',
      params: {
        src,
        mode: item.input,
        fixEn: false,
        statsOnly: false,
        out: serviceOut,
        report: serviceReport,
        outputPolicy: 'overwrite',
        timeoutMs: 180000
      }
    })
    assert.equal(raw.code, 0, raw.stderr.slice(-500))
    assert.ok(raw.envelope?.ok, raw.envelope?.error?.message || 'service failed')
    assert.equal(raw.envelope.result.modeKey, item.key, `modeKey=${raw.envelope.result.modeKey}`)
    assert.ok(raw.envelope.result.changes > 0, '该模式夹具应至少产生一处改动')

    fs.mkdirSync(path.dirname(directOut), { recursive: true })
    const direct = runDirectCalibrate({
      src,
      out: directOut,
      report: directReport,
      mode: item.input
    })
    assert.equal(direct.status, 0, direct.stderr.slice(-500))

    const serviceBytes = readBytes(serviceOut)
    const directBytes = readBytes(directOut)
    assert.ok(
      serviceBytes.equals(directBytes),
      `模式 ${item.input} 字节不一致：服务=${serviceBytes.length} / Python=${directBytes.length}`
    )
    assertTimelineUnchanged(readText(src), serviceBytes.toString('utf8'))
  })
}

test('新增路径不得回落到旧 TS processBuffer（静态断言）', () => {
  const ipcFeature = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'main', 'ipc', 'features', 'calib.ts')
  const text = readText(ipcFeature)
  assert.match(text, /subtitle-python/)
  assert.doesNotMatch(text, /services\/calibrate['"]/)
  assert.doesNotMatch(text, /processBuffer/)
})
