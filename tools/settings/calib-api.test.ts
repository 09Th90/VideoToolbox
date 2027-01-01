/**
 * 字幕校准页 IPC 适配层（纯 Node + tsx，不启动 Electron、不发真实 IPC）。
 * 覆盖：错误文本归一、另存为默认绝对路径、在资源管理器中定位的错误对象、
 *       calibReadSettings / calibSaveSettings 的判别联合。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calibPickOutput,
  calibReadSettings,
  calibReveal,
  calibSaveSettings,
  errorText
} from '../../apps/desktop/src/renderer/src/features/subtitle/api'
import type { SubtitleApi } from '../../apps/desktop/src/shared/contracts/ipc-api'
import type {
  AiSettingsView,
  CalibSettingsView,
  SettingsGetResult,
  SettingsPatchResult
} from '../../apps/desktop/src/shared/contracts/settings'

function fakeApi(overrides: Record<string, unknown>): SubtitleApi {
  return overrides as unknown as SubtitleApi
}

const calibView = {
  chunkCues: 500,
  maxChars: 70000,
  style: '',
  webEnabled: true,
  reasoningEffort: 'medium',
  modeKey: 'bi',
  mediaEnabled: false,
  clusterEnabled: true,
  clusterModels: ['ref-model'],
  fixEn: false,
  report: true,
  statsOnly: false
} as unknown as CalibSettingsView

const aiView = { enabled: true, baseUrl: 'https://example.invalid/v1', textModel: 'm' } as unknown as AiSettingsView

test('errorText：Error / 字符串 / 嵌套错误对象都归一为可读字符串，不把对象交给 React', () => {
  assert.equal(errorText(new Error('boom')), 'boom')
  assert.equal(errorText('plain'), 'plain')
  assert.equal(errorText({ message: '对象消息' }), '对象消息')
  assert.equal(errorText({ error: { message: '内层消息' } }), '内层消息')
  assert.equal(errorText({ error: '字符串错误' }), '字符串错误')
  assert.equal(errorText({ code: 500 }), '未知错误')
  assert.equal(errorText(null), 'null')
  assert.equal(typeof errorText({ code: 'x', message: 'm' }), 'string')
})

test('calibPickOutput：默认路径必须是绝对路径（原样传给另存为对话框）', async () => {
  const calls: Array<Record<string, unknown>> = []
  const api = fakeApi({
    pickSaveFile: async (options: Record<string, unknown>) => {
      calls.push(options)
      return { ok: true, canceled: false, path: 'D:\\out\\ep01.calib.srt' }
    }
  })
  const picked = await calibPickOutput(api, 'D:\\subs\\ep01.calib.srt')
  assert.equal(picked, 'D:\\out\\ep01.calib.srt')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].defaultPath, 'D:\\subs\\ep01.calib.srt')

  const cancelApi = fakeApi({
    pickSaveFile: async (options: Record<string, unknown>) => {
      calls.push(options)
      return { ok: true, canceled: true }
    }
  })
  assert.equal(await calibPickOutput(cancelApi, undefined), null)
  assert.equal(calls[1].defaultPath, undefined, '无默认路径时不得传空串')
})

test('calibPickOutput：对话框返回失败时抛出可读错误', async () => {
  const api = fakeApi({
    pickSaveFile: async () => ({ ok: false, error: 'defaultPath 必须是绝对路径' })
  })
  await assert.rejects(() => calibPickOutput(api, 'D:\\a.calib.srt'), /defaultPath 必须是绝对路径/)
})

test('calibReveal：shellOpen 失败返回 error.message（对象不泄漏给 UI），缺失接口/抛错均返回字符串', async () => {
  const okApi = fakeApi({ shellOpen: async () => ({ ok: true, reveal: true }) })
  assert.equal(await calibReveal(okApi, 'D:\\out\\a.srt'), '')

  const failApi = fakeApi({
    shellOpen: async () => ({ ok: false, error: { code: 'not-found', message: '文件不存在' } })
  })
  assert.equal(await calibReveal(failApi, 'D:\\missing.srt'), '文件不存在')

  assert.equal(await calibReveal(fakeApi({}), 'D:\\a.srt'), '宿主未提供打开文件位置接口')

  const throwApi = fakeApi({
    shellOpen: async () => {
      throw { message: 'IPC 断开' }
    }
  })
  assert.equal(await calibReveal(throwApi, 'D:\\a.srt'), '打开输出目录失败：IPC 断开')

  assert.equal(await calibReveal(failApi, ''), '', '空目标不调用 shellOpen')
})

test('calibReadSettings：成功返回 calib + ai，失败/缺分区/抛错带明确原因', async () => {
  const okApi = fakeApi({
    settingsGet: async (): Promise<SettingsGetResult> =>
      ({ ok: true, snapshot: { calib: calibView, ai: aiView, asr: {}, dirs: {} } }) as unknown as SettingsGetResult
  })
  const ok = await calibReadSettings(okApi)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.calib.modeKey, 'bi')
    assert.deepEqual(ok.calib.clusterModels, ['ref-model'])
    assert.equal(ok.ai.textModel, 'm')
  }

  const failApi = fakeApi({
    settingsGet: async (): Promise<SettingsGetResult> => ({ ok: false, error: 'settings:get 超时' }) as unknown as SettingsGetResult
  })
  const failed = await calibReadSettings(failApi)
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.equal(failed.error, 'settings:get 超时')

  const noCalib = fakeApi({
    settingsGet: async (): Promise<SettingsGetResult> =>
      ({ ok: true, snapshot: { ai: aiView } }) as unknown as SettingsGetResult
  })
  const missing = await calibReadSettings(noCalib)
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /calib/)

  const throwApi = fakeApi({
    settingsGet: async () => {
      throw { message: 'bridge 不可用' }
    }
  })
  const thrown = await calibReadSettings(throwApi)
  assert.equal(thrown.ok, false)
  if (!thrown.ok) assert.equal(thrown.error, '读取设置失败：bridge 不可用')

  assert.equal((await calibReadSettings(fakeApi({}))).ok, false)
})

test('calibSaveSettings：成功以服务端快照为准，失败保留原因', async () => {
  const patches: unknown[] = []
  const okApi = fakeApi({
    settingsPatch: async (patch: unknown): Promise<SettingsPatchResult> => {
      patches.push(patch)
      return {
        ok: true,
        changed: ['calib.modeKey'],
        snapshot: { calib: { ...calibView, modeKey: 'ko' }, ai: aiView, asr: {}, dirs: {} }
      } as unknown as SettingsPatchResult
    }
  })
  const ok = await calibSaveSettings(okApi, { modeKey: 'ko' })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.calib.modeKey, 'ko')
  assert.deepEqual(patches[0], { calib: { modeKey: 'ko' } })

  const rejectApi = fakeApi({
    settingsPatch: async (): Promise<SettingsPatchResult> =>
      ({ ok: false, error: 'calib.modeKey 无效' }) as unknown as SettingsPatchResult
  })
  const rejected = await calibSaveSettings(rejectApi, { modeKey: 'bad' })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.equal(rejected.error, 'calib.modeKey 无效')

  const noSnapshot = fakeApi({
    settingsPatch: async (): Promise<SettingsPatchResult> =>
      ({ ok: true, changed: ['calib.modeKey'] }) as unknown as SettingsPatchResult
  })
  const missing = await calibSaveSettings(noSnapshot, { modeKey: 'ko' })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /未返回校准快照/)

  const throwApi = fakeApi({
    settingsPatch: async () => {
      throw new Error('写入失败')
    }
  })
  const thrown = await calibSaveSettings(throwApi, { modeKey: 'ko' })
  assert.equal(thrown.ok, false)
  if (!thrown.ok) assert.equal(thrown.error, '校准设置保存失败：写入失败')

  assert.equal((await calibSaveSettings(fakeApi({}), { modeKey: 'ko' })).ok, false)
})
