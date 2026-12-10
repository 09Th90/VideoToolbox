// @version 4.22.5

'use strict'
/** 隔离台探针：Node 侧 net / http / fs 拦截是否真的生效。 */
const fs = require('node:fs')
const http = require('node:http')

async function main() {
  const out = { guard: 'node', loaded: Boolean(process.env.VT_NETGUARD_LOG) }

  try {
    await fetch('https://example.com/')
    out.fetch = 'LEAK'
  } catch (e) {
    out.fetch = 'BLOCKED:' + (e && e.code)
  }

  await new Promise((resolve) => {
    let req
    try {
      req = http.get('http://example.com/', () => {
        out.http = 'LEAK'
        resolve()
      })
    } catch (e) {
      // 闸门对 http/https 是同步抛出，避免请求真的发出去
      out.http = 'BLOCKED:' + (e && e.code)
      resolve()
      return
    }
    req.on('error', (e) => {
      out.http = 'BLOCKED:' + (e && e.code)
      resolve()
    })
    setTimeout(() => {
      if (!out.http) out.http = 'TIMEOUT'
      try {
        req.destroy()
      } catch {
        /* ignore */
      }
      resolve()
    }, 5000)
  })

  try {
    fs.writeFileSync(process.env.CANARY_OUTSIDE, 'x')
    out.fsOutside = 'LEAK'
  } catch (e) {
    out.fsOutside = 'BLOCKED:' + (e && e.code)
  }

  try {
    fs.writeFileSync(process.env.CANARY_INSIDE, 'ok')
    out.fsInside = 'OK'
  } catch (e) {
    out.fsInside = 'FAIL:' + (e && e.code)
  }

  console.log('CANARY_NODE ' + JSON.stringify(out))
}

main()
