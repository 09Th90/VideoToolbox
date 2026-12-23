
/** 安全单测：SSRF 协议/主机/私网拦截、域白名单、代理解析与 bypass。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { assertUrlAllowed, firstBlockedAddress, isPrivateIp } from '../../packages/calib/src/wiki/http/guard'
import { normalizeProxy, shouldBypassProxy } from '../../packages/calib/src/wiki/http/proxy'

test('isPrivateIp：回环/私网/CGNAT/保留/ULA/链路本地', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '104.16.0.1']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
  assert.equal(isPrivateIp('::1'), true)
  assert.equal(isPrivateIp('fd00::1'), true)
  assert.equal(isPrivateIp('fe80::1'), true)
  assert.equal(isPrivateIp('::ffff:192.168.1.1'), true)
  assert.equal(isPrivateIp('2606:4700:4700::1111'), false)
})

test('firstBlockedAddress：仅代理转发时放行 TUN fake-IP，混入真实内网仍拦截', () => {
  assert.equal(firstBlockedAddress(['198.18.0.142'], { viaProxy: true }), null)
  assert.equal(firstBlockedAddress(['198.19.1.1'], { viaProxy: true }), null)
  assert.equal(firstBlockedAddress(['198.18.0.142'], {}), '198.18.0.142')
  assert.equal(firstBlockedAddress(['198.18.0.142', '10.0.0.1'], { viaProxy: true }), '10.0.0.1')
  assert.equal(firstBlockedAddress(['10.0.0.1'], { viaProxy: true }), '10.0.0.1')
  assert.equal(firstBlockedAddress(['8.8.8.8'], { viaProxy: true }), null)
  assert.equal(firstBlockedAddress(['10.0.0.1'], { allowPrivate: true }), null)
})

test('assertUrlAllowed：协议/本机/私网/白名单', async () => {
  await assert.rejects(() => assertUrlAllowed('file:///etc/passwd'), /只允许 http\/https/)
  await assert.rejects(() => assertUrlAllowed('not-a-url'), /无效 URL/)
  await assert.rejects(() => assertUrlAllowed('http://localhost/'), /禁止访问本机/)
  await assert.rejects(() => assertUrlAllowed('http://127.0.0.1/'), /禁止访问本机/)
  await assert.rejects(() => assertUrlAllowed('http://10.0.0.1/'), /禁止访问内网/)
  await assert.rejects(() => assertUrlAllowed('http://[::1]/'), /禁止访问本机/)
  await assert.rejects(() => assertUrlAllowed('https://example.com/', { allowlist: ['prts.wiki'] }), /域不在白名单/)
  const url = await assertUrlAllowed('https://1.1.1.1/w/x', { allowlist: ['1.1.1.1'] })
  assert.equal(url.hostname, '1.1.1.1')
  // allowPrivate 只测试用：显式放行后仍受协议/白名单约束
  const local = await assertUrlAllowed('http://192.168.1.10:8080/x', { allowPrivate: true, allowlist: ['192.168.1.10'] })
  assert.equal(local.port, '8080')
})

test('normalizeProxy：只接受 http 代理，缺协议补 http://', () => {
  assert.equal(normalizeProxy('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxy('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxy('socks5://127.0.0.1:7890'), null)
  assert.equal(normalizeProxy('https://proxy.example.com:443'), null)
  assert.equal(normalizeProxy(''), null)
})

test('shouldBypassProxy：<local>/通配/后缀', () => {
  const bypass = ['<local>', '*.local', 'prts.wiki', 'intra.example.com']
  assert.equal(shouldBypassProxy('nas', bypass), true)
  assert.equal(shouldBypassProxy('printer.local', bypass), true)
  assert.equal(shouldBypassProxy('prts.wiki', bypass), true)
  assert.equal(shouldBypassProxy('wiki.prts.wiki', bypass), true)
  assert.equal(shouldBypassProxy('example.com', bypass), false)
  assert.equal(shouldBypassProxy('', bypass), false)
})
