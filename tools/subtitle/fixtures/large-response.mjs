// @version 4.22.5

process.stdin.resume()
process.stdin.on('end', () => {
  const payload = {
    version: '1.0.0',
    requestId: 'large',
    op: 'calibrate',
    ok: true,
    status: 'ok',
    error: null,
    result: { pad: 'x'.repeat(5000) }
  }
  process.stdout.write(JSON.stringify(payload))
})
