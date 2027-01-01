/**
 * 设置页 ↔ 校准页外部同步：mergeCleanValues 只同步未脏字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeCleanValues } from '../../apps/desktop/src/renderer/src/features/settings/runtime/config'

test('mergeCleanValues：未动过的草稿跟随新生效值，脏字段保留用户输入', () => {
  const prevEffective = { 'calib.modeKey': 'bi', 'calib.clusterEnabled': false, 'calib.webEnabled': true }
  const draft = {
    'calib.modeKey': 'bi', // clean：未动过
    'calib.clusterEnabled': true, // dirty：用户在设置页刚勾选、尚未保存
    'calib.webEnabled': true
  }
  const nextEffective = { 'calib.modeKey': 'ko', 'calib.clusterEnabled': true, 'calib.webEnabled': true }
  const merged = mergeCleanValues(draft, prevEffective, nextEffective, [
    'calib.modeKey',
    'calib.clusterEnabled',
    'calib.webEnabled'
  ])
  assert.equal(merged['calib.modeKey'], 'ko', 'clean 字段必须跟随校准页写入的新值')
  assert.equal(merged['calib.clusterEnabled'], true, '草稿已等于新生效值也接受')
  assert.equal(merged['calib.webEnabled'], true)
})

test('mergeCleanValues：脏字段不被外部覆盖，未列出的 key 与缺失 key 原样保留', () => {
  const prevEffective = { 'calib.modeKey': 'bi', 'calib.mediaEnabled': false, 'calib.chunkCues': '500' }
  const draft = { 'calib.modeKey': 'ko', 'calib.mediaEnabled': false, 'calib.chunkCues': '800' }
  const nextEffective = { 'calib.modeKey': 'ja', 'calib.mediaEnabled': true, 'calib.chunkCues': '500' }
  const merged = mergeCleanValues(draft, prevEffective, nextEffective, ['calib.mediaEnabled', 'calib.missing'])
  assert.equal(merged['calib.modeKey'], 'ko', '未列入同步范围 / 脏字段保持用户输入')
  assert.equal(merged['calib.chunkCues'], '800', '未列入同步范围的脏字段保持用户输入')
  assert.equal(merged['calib.mediaEnabled'], true, 'clean 字段跟随服务端')
  assert.equal('calib.missing' in merged, false)
  assert.notEqual(merged, draft, '返回新对象，不原地修改草稿')
})

test('mergeCleanValues：switch 类型数字与布尔按严格相等判断脏', () => {
  const prev = { 'calib.clusterEnabled': false, 'calib.chunkCues': '500' }
  const draft = { 'calib.clusterEnabled': false, 'calib.chunkCues': '500' }
  const next = { 'calib.clusterEnabled': true, 'calib.chunkCues': '600' }
  const merged = mergeCleanValues(draft, prev, next, ['calib.clusterEnabled', 'calib.chunkCues'])
  assert.equal(merged['calib.clusterEnabled'], true)
  assert.equal(merged['calib.chunkCues'], '600')
})
