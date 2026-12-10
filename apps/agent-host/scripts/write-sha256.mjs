#!/usr/bin/env node
// @version 4.22.5

/** 为 Host bundle 生成启动时校验用的 SHA256 文件（与 agent-host.cjs 同目录）。 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bundle = path.join(root, 'dist', 'agent-host.cjs')
const target = path.join(root, 'dist', 'agent-host.sha256')
if (!fs.existsSync(bundle)) {
  console.error(`[agent-host] 缺少产物：${bundle}`)
  process.exit(1)
}
const hash = createHash('sha256').update(fs.readFileSync(bundle)).digest('hex')
fs.writeFileSync(target, `${hash}\n`, 'utf8')
console.log(`[agent-host] sha256=${hash}`)
