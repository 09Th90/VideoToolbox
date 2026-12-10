// @version 4.22.5

import fs from 'node:fs'
import { spawn } from 'node:child_process'

const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
  stdio: 'ignore',
  windowsHide: true
})
const pidFile = process.env.VT_FAKE_PID_FILE || 'child.pid'
fs.writeFileSync(pidFile, String(child.pid), 'utf8')
setInterval(() => {}, 1000)
