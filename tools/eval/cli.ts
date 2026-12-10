#!/usr/bin/env node
// @version 4.22.5

/** P7 评测 CLI：黄金语料回放、拒绝原因聚类、规则候选、Mock A/B。 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { goldenFiles, runAb, runEval, writeRuleCandidates } from './harness'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = path.join(ROOT, 'docs', 'eval')

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const workRoot = path.join(OUT, '.work')
  fs.rmSync(workRoot, { recursive: true, force: true })

  const files = goldenFiles()
  const report = await runEval(files, { mode: 'eval-p7', workRoot })
  fs.writeFileSync(path.join(OUT, 'g7-eval.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  writeRuleCandidates(report, path.join(OUT, 'rule-candidates.json'))
  const ab = await runAb(files.slice(0, 3), path.join(workRoot, 'ab'))
  fs.writeFileSync(path.join(OUT, 'g7-ab.json'), `${JSON.stringify(ab, null, 2)}\n`, 'utf8')
  console.log(`eval sources=${report.sources} cues=${report.totalCues} accepted=${report.accepted} rejected=${report.rejected}`)
  console.log(`second run accepted=${report.acceptedSecond} rejected=${report.rejectedSecond}`)
  console.log(`ab ${JSON.stringify(ab)}`)
  fs.rmSync(workRoot, { recursive: true, force: true })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
