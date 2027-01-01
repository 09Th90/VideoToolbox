import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isAbsoluteLocalPath,
  sameLocalPath,
  validateCalibStart,
  type CalibStartValidationInput
} from '../../apps/desktop/src/shared/calib-preflight'

function base(over: Partial<CalibStartValidationInput> = {}): CalibStartValidationInput {
  return {
    src: 'D:/subs/ep01.srt',
    out: '',
    ai: { enabled: true, baseUrl: 'https://api.example/v1', textModel: 'main-model', keyConfigured: true },
    calib: { clusterEnabled: false, clusterModels: [] },
    ...over
  }
}

test('配置完整且无输出路径：校验通过', () => {
  assert.equal(validateCalibStart(base()), null)
})

test('源字幕为空/非 .srt 被拦截', () => {
  assert.match(String(validateCalibStart(base({ src: '   ' }))), /请先选择 \.srt 字幕文件/)
  assert.match(String(validateCalibStart(base({ src: 'D:/subs/ep01.ass' }))), /源字幕必须是 \.srt 文件/)
})

test('输出路径：相对路径 / 非 .srt / 与源字幕相同（忽略盘符大小写与斜杠、. 和 ..）都给出明确原因', () => {
  assert.match(String(validateCalibStart(base({ out: 'out/ep01.calib.srt' }))), /输出路径必须是绝对路径/)
  assert.match(String(validateCalibStart(base({ out: 'D:/subs/ep01.calib.txt' }))), /输出路径必须是 \.srt 文件/)
  assert.match(String(validateCalibStart(base({ out: 'D:/subs/ep01.srt' }))), /输出路径不能与源字幕相同/)
  const mixed = base({ src: 'D:\\subs\\ep01.srt', out: 'd:/subs/./x/../ep01.srt' })
  assert.match(String(validateCalibStart(mixed)), /输出路径不能与源字幕相同/)
  // 同目录不同文件名可以
  assert.equal(validateCalibStart(base({ out: 'D:/subs/ep01.calib.srt' })), null)
})

test('AI 配置：未启用 / 缺地址或模型 / 未配置密钥分别提示', () => {
  assert.match(
    String(validateCalibStart(base({ ai: { enabled: false, baseUrl: 'https://api.example/v1', textModel: 'm', keyConfigured: true } }))),
    /全局 AI 未启用/
  )
  assert.match(
    String(validateCalibStart(base({ ai: { enabled: true, baseUrl: '', textModel: 'm', keyConfigured: true } }))),
    /AI 配置不完整/
  )
  assert.match(
    String(validateCalibStart(base({ ai: { enabled: true, baseUrl: 'https://api.example/v1', textModel: ' ', keyConfigured: true } }))),
    /AI 配置不完整/
  )
  assert.match(
    String(validateCalibStart(base({ ai: { enabled: true, baseUrl: 'https://api.example/v1', textModel: 'm', keyConfigured: false } }))),
    /尚未配置 AI 密钥/
  )
})

test('集群模式：开启但无成员、成员全是主模型、或只有空白项都被拦截；含有效参考模型通过', () => {
  assert.match(
    String(validateCalibStart(base({ calib: { clusterEnabled: true, clusterModels: [] } }))),
    /未配置集群成员模型/
  )
  assert.match(
    String(validateCalibStart(base({ calib: { clusterEnabled: true, clusterModels: ['  ', 'main-model'] } }))),
    /不能与主模型相同/
  )
  assert.equal(
    validateCalibStart(base({ calib: { clusterEnabled: true, clusterModels: ['main-model', 'ref-a'] } })),
    null
  )
  // 集群关闭时成员为空不影响
  assert.equal(validateCalibStart(base({ calib: { clusterEnabled: false, clusterModels: [] } })), null)
})

test('路径辅助：绝对路径判定与同路径归一化（Windows 盘符大小写不敏感，POSIX 保留大小写）', () => {
  assert.equal(isAbsoluteLocalPath('D:\\a\\b.srt'), true)
  assert.equal(isAbsoluteLocalPath('D:/a/b.srt'), true)
  assert.equal(isAbsoluteLocalPath('\\\\server\\share\\b.srt'), true)
  assert.equal(isAbsoluteLocalPath('/home/u/b.srt'), true)
  assert.equal(isAbsoluteLocalPath('b.srt'), false)
  assert.equal(isAbsoluteLocalPath('./sub/b.srt'), false)
  assert.equal(isAbsoluteLocalPath('D:b.srt'), false)

  assert.equal(sameLocalPath('D:\\Subs\\A.srt', 'd:/subs/a.srt'), true)
  assert.equal(sameLocalPath('D:\\Subs\\A.srt', 'D:/Subs/B.srt'), false)
  assert.equal(sameLocalPath('/Home/A.srt', '/home/a.srt'), false)
})
