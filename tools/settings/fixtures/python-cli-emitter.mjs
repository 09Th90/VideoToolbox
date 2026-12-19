// @version 4.26.0

const mode = process.argv[2] || 'utf8'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  if (mode === 'utf8') {
    const text = '你好，世界！字幕校准测试 ABC 123'
    const buf = Buffer.from(text, 'utf8')
    for (let i = 0; i < buf.length; i += 1) {
      process.stdout.write(buf.subarray(i, i + 1))
      await delay(1)
    }
    return
  }
  if (mode === 'large') {
    const count = Number(process.argv[3] || 1024)
    const chunk = Buffer.from('中文大响应🙂'.repeat(128), 'utf8')
    for (let i = 0; i < count; i += 1) {
      process.stdout.write(chunk)
    }
    return
  }
  if (mode === 'overlimit') {
    const text = '中文边界测试🙂'.repeat(100)
    const buf = Buffer.from(text, 'utf8')
    process.stdout.write(buf)
    return
  }
  if (mode === 'stderr') {
    const line1 = Buffer.from('第一行中文\n', 'utf8')
    process.stdout.write(Buffer.from('{"ok":true}', 'utf8'))
    for (let i = 0; i < line1.length; i += 1) {
      process.stderr.write(line1.subarray(i, i + 1))
      await delay(1)
    }
    process.stderr.write(Buffer.from('second line\r\n', 'utf8'))
    process.stderr.write(Buffer.from('tail without newline', 'utf8'))
  }
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + '\n')
  process.exitCode = 1
})