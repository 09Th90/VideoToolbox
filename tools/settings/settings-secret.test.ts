// @version 4.22.5

/**
 * 第二轮密钥安全测试：落盘 / 回读 / 返回 / 日志四条通道。
 *
 * W1.3 起设置读写已原生化（settings-store.ts），不再经过 Python 子进程，
 * 因此 argv / stdin / stdout / stderr 四条通道整体消失；本文件改为验证仍然
 * 存在的通道：
 * - 返回值（get / patch / test）永不含明文，只给 configured + 固定掩码；
 * - 写盘后回读只保留 secret，明文不入日志；
 * - 1–5 字符短密钥也一样不回显；
 * - 密钥检测器本身必须有负向对照（构造泄漏必定抛出）。
 *
 * 运行：npm run test:settings
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SECRET_MASK,
  getSettings,
  patchSettings,
  testSettings
} from '../../apps/desktop/src/main/services/settings'
import { invalidateSettingsStore } from '../../apps/desktop/src/main/services/settings-store'

async function withStore<T>(fn: () => Promise<T>): Promise<T> {
  const cwd = process.cwd()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-secret-'))
  process.chdir(root)
  invalidateSettingsStore()
  try {
    return await fn()
  } finally {
    process.chdir(cwd)
    invalidateSettingsStore()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function storeFile(): string {
  return path.join(process.cwd(), 'settings.local.json')
}

function assertNoSecret(text: string | Buffer | null | undefined, secret: string, where: string): void {
  const payload = Buffer.isBuffer(text) ? text.toString('utf8') : String(text ?? '')
  // 超短密钥会与普通文本撞车（如 'z' 出现在 'size' 里），只在长度足够时做子串断言。
  if (secret.length < 4) {
    assert.equal(payload.includes(`"${secret}"`), false, `${where} 出现密钥明文字段值`)
    return
  }
  assert.equal(payload.includes(secret), false, `${where} 出现密钥明文`)
}

async function withConsoleCapture<T>(
  fn: () => Promise<T>
): Promise<{ result: T; logs: string }> {
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const original = Object.fromEntries(methods.map((method) => [method, console[method]]))
  const collected: string[] = []
  for (const method of methods) {
    ;(console as any)[method] = (...args: unknown[]) => {
      collected.push(args.map((arg) => String(arg)).join(' '))
    }
  }
  try {
    const result = await fn()
    return { result, logs: collected.join('\n') }
  } finally {
    for (const method of methods) (console as any)[method] = original[method]
  }
}

test('密钥落盘：patch 返回值与 get 回读都只给 configured + 掩码', async () => {
  await withStore(async () => {
    const secret = 'sk-native-1111'
    const patched = await patchSettings({ ai: { secret } })
    assert.equal(patched.ok, true)
    assertNoSecret(JSON.stringify(patched), secret, 'patch 返回值')

    const read = await getSettings()
    assert.equal(read.ok, true)
    assert.equal(read.snapshot?.ai.key.configured, true)
    assert.equal(read.snapshot?.ai.key.masked, SECRET_MASK)
    assertNoSecret(JSON.stringify(read), secret, 'get 返回值')

    const onDisk = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as any
    assert.equal(onDisk.ai.secret, secret, '磁盘上应保留明文密钥供后续调用')
  })
})

test('密钥保留：只改模型名时磁盘密钥不被冲掉，返回值仍不含明文', async () => {
  await withStore(async () => {
    const secret = 'sk-keep-2222'
    await patchSettings({ ai: { secret } })
    const second = await patchSettings({ ai: { textModel: 'glm-x' } })
    assert.equal(second.ok, true)
    assertNoSecret(JSON.stringify(second), secret, '保留密钥的 patch 返回值')
    const onDisk = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as any
    assert.equal(onDisk.ai.secret, secret)
    assert.equal(onDisk.ai.textModel, 'glm-x')
  })
})

test('密钥清除：clearSecret 后 configured 变 false 且磁盘不再存明文', async () => {
  await withStore(async () => {
    const secret = 'sk-clear-3333'
    await patchSettings({ ai: { secret } })
    const cleared = await patchSettings({ ai: { clearSecret: true } })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.snapshot?.ai.key.configured, false)
    assertNoSecret(fs.readFileSync(storeFile(), 'utf8'), secret, '落盘文件（清除后）')
  })
})

test('密钥留空：空串被拒（须用 clearSecret），已配置密钥继续保留', async () => {
  await withStore(async () => {
    const secret = 'sk-empty-3334'
    await patchSettings({ ai: { secret } })
    const blank = await patchSettings({ ai: { secret: '' } })
    assert.equal(blank.ok, false)
    assert.equal(blank.code, 'empty-patch')
    assertNoSecret(JSON.stringify(blank), secret, '空串被拒的返回值')
    const onDisk = JSON.parse(fs.readFileSync(storeFile(), 'utf8')) as any
    assert.equal(onDisk.ai.secret, secret)
  })
})

test('密钥检测：连通测试失败时异常文案不回显明文', async () => {
  await withStore(async () => {
    const secret = 'sk-test-4444'
    const result = await testSettings({
      target: 'ai',
      draft: { ai: { secret, baseUrl: 'http://127.0.0.1:9/v1', textModel: 'glm-4.7-flash' } }
    })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'test-failed')
    assertNoSecret(JSON.stringify(result), secret, '连通测试失败返回值')
  })
})

test('密钥日志：get / patch / test 期间 console 输出不含明文', async () => {
  await withStore(async () => {
    const secret = 'sk-log-5555'
    const { logs } = await withConsoleCapture(async () => {
      await patchSettings({ ai: { secret } })
      await getSettings()
      await testSettings({
        target: 'asr',
        draft: { asr: { secret, baseUrl: 'http://127.0.0.1:9/v1', mode: 'service' } }
      })
    })
    assertNoSecret(logs, secret, '服务日志')
  })
})

test('密钥检测器：任一通道构造泄漏都会抛出（负向对照）', () => {
  const secret = 'sk-detector-6666'
  const channels: Array<[string, string]> = [
    ['snapshot', `{"ai":{"key":{"masked":"${secret}"}}}`],
    ['disk', `{"ai":{"secret":"${secret}"}}`],
    ['error', `save failed key=${secret}`],
    ['log', `2026-12-02 key=${secret}`]
  ]
  for (const [channel, payload] of channels) {
    assert.throws(() => assertNoSecret(payload, secret, channel), /出现密钥明文/, `${channel} 泄漏未被检测到`)
  }
})

test('短密钥 1–5 字符：返回值与日志都不回显字段值', async () => {
  for (const secret of ['z', 'zz', 'zzz', 'zzzz', 'zzzzz']) {
    await withStore(async () => {
      const { result, logs } = await withConsoleCapture(async () => {
        const patched = await patchSettings({ ai: { secret } })
        const read = await getSettings()
        return { patched, read }
      })
      assert.equal(result.patched.ok, true)
      assert.equal(result.read.snapshot?.ai.key.masked, SECRET_MASK)
      assertNoSecret(JSON.stringify(result), secret, `${secret.length} 字密钥返回值`)
      assertNoSecret(logs, secret, `${secret.length} 字密钥日志`)
    })
  }
})


