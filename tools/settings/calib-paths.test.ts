/**
 * 字幕校准页输出路径派生（纯字符串，无 node:path / Electron 依赖）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isAbsoluteLocalPath,
  suggestCalibOutputPath
} from '../../apps/desktop/src/renderer/src/features/subtitle/calib-paths'

test('suggestCalibOutputPath：绝对路径源字幕 → 同目录 <stem>.calib.srt', () => {
  assert.equal(suggestCalibOutputPath('D:\\subs\\ep01.srt'), 'D:\\subs\\ep01.calib.srt')
  assert.equal(suggestCalibOutputPath('D:/subs/ep01.zh.srt'), 'D:/subs/ep01.zh.calib.srt')
  assert.equal(suggestCalibOutputPath('/home/u/ep01.srt'), '/home/u/ep01.calib.srt')
  assert.equal(suggestCalibOutputPath('\\\\nas\\share\\a.srt'), '\\\\nas\\share\\a.calib.srt')
  assert.equal(suggestCalibOutputPath('D:\\subs\\noext'), 'D:\\subs\\noext.calib.srt')
  assert.equal(suggestCalibOutputPath('  D:\\subs\\ep01.srt  '), 'D:\\subs\\ep01.calib.srt')
})

test('suggestCalibOutputPath：相对路径 / 空值 / 只有目录时返回 undefined（不伪造默认路径）', () => {
  assert.equal(suggestCalibOutputPath(''), undefined)
  assert.equal(suggestCalibOutputPath('   '), undefined)
  assert.equal(suggestCalibOutputPath('ep01.srt'), undefined)
  assert.equal(suggestCalibOutputPath('subs/ep01.srt'), undefined)
  assert.equal(suggestCalibOutputPath('D:\\subs\\'), undefined)
  assert.equal(suggestCalibOutputPath('D:\\subs\\/'), undefined)
  assert.equal(suggestCalibOutputPath('/'), undefined)
})

test('isAbsoluteLocalPath：盘符 / UNC / POSIX 根为绝对路径，相对路径不是', () => {
  assert.equal(isAbsoluteLocalPath('C:\\a.srt'), true)
  assert.equal(isAbsoluteLocalPath('c:/a.srt'), true)
  assert.equal(isAbsoluteLocalPath('\\\\server\\share\\a.srt'), true)
  assert.equal(isAbsoluteLocalPath('/a.srt'), true)
  assert.equal(isAbsoluteLocalPath('a.srt'), false)
  assert.equal(isAbsoluteLocalPath('..\\a.srt'), false)
  assert.equal(isAbsoluteLocalPath(''), false)
})
