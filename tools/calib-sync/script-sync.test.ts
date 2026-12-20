
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncCalibScript } from '../../apps/desktop/src/main/services/calib-script-sync'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SCRIPT = path.join(ROOT, 'python', 'calib_script_sync.py')

test('脚本回灌：只追加高置信短词条，重复跳过、冲突不覆盖，写前备份', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-script-sync-'))
  try {
    const source = path.join(temp, 'src/calib_core/data/bilingual.py')
    fs.mkdirSync(path.dirname(source), { recursive: true })
    fs.writeFileSync(source, '# -*- coding: utf-8 -*-\nBILINGUAL_TERMS = {\n    "已有": "已有官方",\n}\n', 'utf8')
    const options = {
      scriptPath: SCRIPT,
      pythonRoot: temp,
      pythonExe: process.env.VT_PYTHON_EXE || 'py',
      pythonArgsPrefix: process.env.VT_PYTHON_EXE ? [] : ['-3.12'],
      rebuild: false,
      runId: 'test-run'
    }
    const first = await syncCalibScript(
      [{ term: '残酷游戏', official: '库洛游戏', confidence: 'high' }],
      options
    )
    assert.equal(first.ok, true, first.error)
    assert.equal(first.added, 1)
    assert.ok(first.backup && fs.existsSync(first.backup))
    assert.match(fs.readFileSync(source, 'utf8'), /"残酷游戏": "库洛游戏"/)

    const again = await syncCalibScript(
      [{ term: '残酷游戏', official: '库洛游戏', confidence: 'high' }],
      options
    )
    assert.equal(again.ok, true, again.error)
    assert.equal(again.added, 0)
    assert.equal(again.skipped, 1)

    const conflict = await syncCalibScript(
      [{ term: '已有', official: '另一个官方名', confidence: 'high' }],
      options
    )
    assert.equal(conflict.ok, true, conflict.error)
    assert.equal(conflict.added, 0)
    assert.equal(conflict.conflicts, 1)
    assert.match(fs.readFileSync(source, 'utf8'), /"已有": "已有官方"/)

    const low = await syncCalibScript(
      [{ term: '随便', official: '随便官方', confidence: 'medium' }],
      options
    )
    assert.equal(low.ok, true, low.error)
    assert.equal(low.added, 0)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
