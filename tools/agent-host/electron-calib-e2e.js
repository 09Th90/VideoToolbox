// @version 4.22.5

/**
 * v3 W3/W7 Electron 双链路门禁：真实 Main + preload + utilityProcess Host 跑黄金语料。
 *
 * 与 headless stdio（tools/agent-host/calib-host.test.ts）同一 Host 产物、同一语料：
 * 1. VT_CALIB_AGENT_V3=1 → 作业委托 Host（Main 只做 RPC 转发与事件桥）；
 * 2. marker proposer 全链路 start → done，commits===chunks；
 * 3. 时间轴零改动、源文件不被触碰、marker 落盘；
 * 4. 渲染层事件桥 seq 连续，commit / job.done 齐全。
 *
 * W7 扩展（VT_CALIB_E2E_MODE）：
 * - '1'（缺省）：flag 开 → 面板谱系徽章 / 三轮主按钮 / 内联总结卡渲染 / 一键复制 / 侧车存在 / R2 产物 hash 不变；
 * - 'settings'：flag 经设置补丁 calib.agentV3=true 生效（环境变量不开），其余同 '1'；
 * - '0'：flag 关 → legacy 链路逐字不变，面板不渲染 v3 区块。
 *
 * 运行：npm run build && npx electron tools/agent-host/electron-calib-e2e.js
 */
const { app, BrowserWindow, dialog, clipboard } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')

const ROOT = path.resolve(__dirname, '..', '..')
const SOURCE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-calib-e2e-'))
const MODE = process.env.VT_CALIB_E2E_MODE || '1'
app.setPath('userData', path.join(TEMP, 'userData'))
process.env.VT_DATA_ROOT = TEMP
if (MODE === '0' || MODE === 'settings') delete process.env.VT_CALIB_AGENT_V3
else process.env.VT_CALIB_AGENT_V3 = '1'
process.env.VT_CALIB_PROPOSER_KIND = 'marker'
process.env.VT_PYTHON_EXE = process.env.VT_PYTHON_EXE || 'py'
process.env.VT_NO_SYNC = '1'
process.env.VT_NO_CALIB_SYNC = '1'
process.env.VT_SYNC_DIR = path.join(TEMP, 'data', 'calib_sync')
process.env.VT_SYNC_KB = path.join(TEMP, 'subtitle_learned_kb.json')

// E2E 无真人点对话框：浏览… 直接返回黄金语料（真实 UI 路径不变）。
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [SOURCE] })

require(path.join(ROOT, 'apps', 'desktop', 'out', 'main', 'index.js'))

let finished = false
let jobId = ''
let win = null
function finish(code, info) {
  if (finished) return
  finished = true
  console.log(`\n=== CALIB ELECTRON E2E [mode=${MODE}] ${code === 0 ? 'PASS' : 'FAIL'} ===`)
  if (info) console.log(info)
  try {
    fs.rmSync(TEMP, { recursive: true, force: true })
  } catch {
    /* 清理失败不影响结论 */
  }
  app.exit(code)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 全局看门狗：任何挂起（权限弹窗/焦点等待）都不允许无限阻塞门禁。
setTimeout(() => finish(14, '全局看门狗 420s 超时'), 420000)

async function waitWindow() {
  for (let i = 0; i < 80; i += 1) {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) return win
    await sleep(100)
  }
  return null
}

async function waitFor(check, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await sleep(200)
  }
  throw new Error(`等待超时：${label}`)
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function timingLines(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(line))
}

/** 进入字幕校准面板并点「浏览…」选入黄金语料（真实 UI 路径）。 */
async function openCalibPane(win) {
  await win.webContents.executeJavaScript(`
    (() => {
      const byText = (nodes, label) => Array.from(nodes).find((n) => (n.textContent || '').trim() === label)
      const nav = byText(document.querySelectorAll('.nav-item'), '字幕处理')
      if (nav) nav.click()
      return true
    })()
  `)
  await waitFor(
    () => win.webContents.executeJavaScript(`!!document.querySelector('#page-subtitle .seg-item')`),
    15000,
    '字幕页挂载'
  )
  await win.webContents.executeJavaScript(`
    (() => {
      const byText = (nodes, label) => Array.from(nodes).find((n) => (n.textContent || '').trim() === label)
      const seg = byText(document.querySelectorAll('#page-subtitle .seg-item'), '字幕校准')
      if (seg) seg.click()
      return true
    })()
  `)
  await waitFor(() => win.webContents.executeJavaScript(`!!document.getElementById('pane-calib')`), 15000, '校准面板挂载')
  await win.webContents.executeJavaScript(`
    (() => {
      const pane = document.getElementById('pane-calib')
      const browse = Array.from(pane.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '浏览…')
      if (browse) browse.click()
      return true
    })()
  `)
  await waitFor(
    () => win.webContents.executeJavaScript(`(document.querySelector('#pane-calib input.input') || {}).value === ${JSON.stringify(SOURCE)}`),
    10000,
    '校准源选入'
  )
}

app.whenReady().then(async () => {
  try {
    win = await waitWindow()
    if (!win) return finish(2, '主进程未建窗')
    win.webContents.on('console-message', (_event, _level, message) => console.log('[renderer]', message))
    if (win.webContents.isLoadingMainFrame()) {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
    }
    const sourceHash = sha256(SOURCE)

    if (MODE === 'settings') {
      const patched = await win.webContents.executeJavaScript(
        `window.api.settingsPatch({ calib: { agentV3: true } })`
      )
      if (!patched || patched.ok !== true) return finish(20, `设置补丁失败：${JSON.stringify(patched)}`)

      // ---------- ZCode 化门禁：全局 AI 卡 = 模型服务卡 ----------
      await win.webContents.executeJavaScript(`
        (() => {
          const byText = (nodes, label) => Array.from(nodes).find((n) => (n.textContent || '').trim() === label)
          const nav = byText(document.querySelectorAll('.nav-item'), '设置')
          if (nav) nav.click()
          return true
        })()
      `)
      await waitFor(
        () => win.webContents.executeJavaScript(`!!document.querySelector('.stg-entry[data-entry="ai"]')`),
        15000,
        '设置首页挂载'
      )
      await win.webContents.executeJavaScript(`document.querySelector('.stg-entry[data-entry="ai"]').click()`)
      const card = await waitFor(
        () =>
          win.webContents.executeJavaScript(`
            (() => {
              const card = document.querySelector('.grp-ai .ms-card')
              if (!card) return null
              const buttons = Array.from(card.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
              return {
                fetch: buttons.includes('获取模型'),
                provider: !!card.querySelector('.combo')
              }
            })()
          `),
        15000,
        '模型服务卡'
      )
      if (!card.fetch || !card.provider) {
        return finish(26, `模型服务卡不完整：${JSON.stringify(card)}`)
      }
      // 显示 bug 回归护栏（用户截图 433c2664）：下拉不溢出卡、数字框不塌缩、行内说明可见、标签不折行。
      const geo = await win.webContents.executeJavaScript(`
        (() => {
          const card = document.querySelector('.grp-ai .ms-card')
          const rect = (n) => { const r = n.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height } }
          const cardR = rect(card)
          const combos = Array.from(card.querySelectorAll('.combo')).map(rect)
          const num = card.querySelector('.ms-num')
          const notes = Array.from(card.querySelectorAll('.ms-note-line')).map((n) => ({
            text: (n.textContent || '').trim().slice(0, 24),
            box: rect(n),
            visible: !!n.offsetParent && (n.textContent || '').trim().length > 0
          }))
          const labels = Array.from(card.querySelectorAll('.ms-label')).map((n) => ({ text: (n.textContent || '').trim(), h: rect(n).h }))
          return {
            card: cardR,
            combos,
            num: num ? rect(num) : null,
            notes,
            labels
          }
        })()
      `)
      const overflow = geo.combos.filter((c) => c.r > geo.card.r + 1 || c.l < geo.card.l - 1)
      if (overflow.length) return finish(34, `下拉溢出卡片：${JSON.stringify(overflow)}`)
      if (!geo.num || geo.num.w < 100) return finish(35, `上下文数字框塌缩：${JSON.stringify(geo.num)}`)
      const hiddenNotes = geo.notes.filter((n) => !n.visible || n.box.h < 8)
      if (hiddenNotes.length) return finish(36, `行内说明被隐藏：${JSON.stringify(hiddenNotes)}`)
      const wrapped = geo.labels.filter((l) => l.h > 34)
      if (wrapped.length) return finish(37, `标签折行：${JSON.stringify(wrapped)}`)
      // 端点下拉：只列预设地址 + 一个自定义入口，不再把当前自定义值重复塞进菜单（用户截图 1）。
      // 先切到「自定义地址」并填入一个地址，再打开菜单核对——这是用户截图里的真实场景。
      const menu = await win.webContents.executeJavaScript(`
        (async () => {
          const card = document.querySelector('.grp-ai .ms-card')
          const endpointCombo = card.querySelectorAll('.combo')[1]
          const tick = () => new Promise((resolve) => setTimeout(resolve, 60))
          const open = async () => { endpointCombo.querySelector('.combo-trigger').click(); await tick() }
          const items = () => Array.from(endpointCombo.querySelectorAll('.combo-item')).map((n) => (n.textContent || '').trim())
          await open()
          const customItem = Array.from(endpointCombo.querySelectorAll('.combo-item')).find((n) => (n.textContent || '').includes('自定义地址'))
          if (!customItem) return { error: '菜单里没有自定义地址入口', items: items() }
          customItem.click()
          await tick()
          const input = card.querySelector('.ms-input')
          if (!input) return { error: '切到自定义后没有地址输入框', items: items() }
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
          setter.call(input, 'https://example.test/v1')
          input.dispatchEvent(new Event('input', { bubbles: true }))
          await tick()
          await open()
          const list = items()
          const trigger = (endpointCombo.querySelector('.combo-text') || {}).textContent || ''
          document.body.click()
          return { items: list, current: (input.value || '').trim(), trigger }
        })()
      `)
      if (menu.error) return finish(39, `端点下拉异常：${JSON.stringify(menu)}`)
      if (new Set(menu.items).size !== menu.items.length) {
        return finish(39, `端点下拉有重复项：${JSON.stringify(menu.items)}`)
      }
      if (menu.items.some((item) => item === menu.current)) {
        return finish(40, `端点下拉重复当前地址：${JSON.stringify(menu)}`)
      }
      if (menu.trigger.trim() !== '自定义地址') {
        return finish(41, `自定义地址触发文案异常：${JSON.stringify(menu)}`)
      }
      // 思考强度拉条已整体移除：设置页不得再出现拉条 / 档位节点。
      const effortLeft = await win.webContents.executeJavaScript(
        `!!document.querySelector('.effort-slider, .effort-detents, .effort-detent, .stg-field-override')`
      )
      if (effortLeft) return finish(42, '思考强度拉条残留节点仍在设置页')
      // 无密钥 / 无网 → discover 必须回退兜底并明示 source，不伪报端点识别
      const disc = await win.webContents.executeJavaScript(
        `window.api.aiDiscover({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash' })`
      )
      if (!disc || disc.ok !== true || disc.source !== 'fallback') {
        return finish(28, `discover 兜底异常：${JSON.stringify(disc).slice(0, 200)}`)
      }
      const shot = await win.webContents.capturePage()
      // 截图留痕放持久目录（TEMP 会在 finish 时清理）。
      const shotDir = path.join(os.tmpdir(), 'vt-calib-e2e-shots')
      fs.mkdirSync(shotDir, { recursive: true })
      fs.writeFileSync(path.join(shotDir, 'settings-ai-zcode.png'), shot.toPNG())
      console.log('[calib-e2e] settings 形态：模型服务卡布局 + discover 兜底 PASS')
    }

    await win.webContents.executeJavaScript(`
      window.__calibEvents = []
      window.vt.calibAgent.onEvent((event) => window.__calibEvents.push(event))
      true
    `)

    const started = await win.webContents.executeJavaScript(
      `window.vt.calibAgent.start(${JSON.stringify({
        sourcePath: SOURCE,
        mode: 'cockpit',
        workDir: path.join(TEMP, 'run'),
        // 产物显式落临时目录：别把 <原名>.calib.srt 写进 tools/fixtures（评测集会多出一片源）。
        outPath: path.join(TEMP, 'run', 'e2e.calib.srt'),
        // legacy Main 内链路每块冷启动 Python（~60s/块）：flag 关形态单块跑通即可；Host 形态保持 W3 口径 4 cue/块。
        maxCues: MODE === '0' ? 251 : 4
      })})`
    )
    if (!started || started.ok !== true) return finish(3, `start 失败：${JSON.stringify(started)}`)
    jobId = started.job.jobId

    if (MODE !== '0') {
      // Host（utilityProcess）必须真实就绪：证明作业落在 Host 而非 Main 内执行。
      const hostStatus = await waitFor(
        () => win.webContents.executeJavaScript('window.agentHost.status().then((s) => (s.state === "ready" ? s : null))'),
        20000,
        'Host ready'
      )
      if (!hostStatus.pid) return finish(4, 'Host 无 pid')
    }

    const done = await waitFor(
      () =>
        win.webContents.executeJavaScript(
          `window.vt.calibAgent.status(${JSON.stringify(jobId)}).then((r) => (r.ok && r.job && (r.job.state === "done" || r.job.state === "failed") ? r.job : null))`
        ),
      MODE === '0' ? 300000 : 120000,
      '校准作业 done'
    )
    if (done.state !== 'done') return finish(5, `作业失败：${done.error ?? ''} stage=${done.stage}`)
    if (!(done.chunks > 0) || done.commits !== done.chunks) {
      return finish(5, `提交数异常：chunks=${done.chunks} commits=${done.commits}`)
    }
    if (!done.outputPath || !fs.existsSync(done.outputPath)) return finish(6, '输出文件缺失')
    const a = timingLines(done.outputPath)
    const b = timingLines(SOURCE)
    if (JSON.stringify(a) !== JSON.stringify(b)) return finish(7, '时间轴被改动')
    if (sha256(SOURCE) !== sourceHash) return finish(8, '源文件被触碰')
    if (!fs.readFileSync(done.outputPath, 'utf8').includes('（校准）')) return finish(9, 'marker 未落盘')

    const events = await win.webContents.executeJavaScript('window.__calibEvents')
    const mine = events.filter((e) => e.jobId === jobId)
    if (!mine.some((e) => e.type === 'commit')) return finish(10, '缺少 commit 事件')
    if (!mine.some((e) => e.type === 'job.done')) return finish(11, '缺少 job.done 事件')
    const seqs = mine.map((e) => e.seq)
    if (new Set(seqs).size !== seqs.length) return finish(12, '事件 seq 重复')

    console.log(`[calib-e2e] jobId=${jobId} chunks=${done.chunks} commits=${done.commits} events=${mine.length}`)

    // ---------- W7 面板门禁 ----------
    await openCalibPane(win)
    if (MODE === '0') {
      const legacy = await win.webContents.executeJavaScript(`
        (() => {
          const pane = document.getElementById('pane-calib')
          const buttons = Array.from(pane.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
          return { v3: !!pane.querySelector('.calib-v3'), buttons }
        })()
      `)
      if (legacy.v3) return finish(21, 'flag 关仍渲染 v3 区块')
      if (!legacy.buttons.includes('开始校准') || !legacy.buttons.includes('再次校准')) {
        return finish(22, `flag 关 v2 按钮缺失：${JSON.stringify(legacy.buttons)}`)
      }
      const resolved = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.resolve(${JSON.stringify(SOURCE)}, 'bi')`
      )
      if (resolved.ok) return finish(23, 'flag 关 resolve 不应成功')
      console.log('[calib-e2e] flag 关：v3 区块不渲染，v2 按钮与回退提示 intact')
    } else {
      const dbg = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.resolve(${JSON.stringify(SOURCE)}, 'bi')`
      )
      console.log('[calib-e2e] resolve dbg=', JSON.stringify(dbg).slice(0, 400))
      const badge = await waitFor(
        () => win.webContents.executeJavaScript(`(document.getElementById('calibLineageBadge') || {}).textContent || null`),
        15000,
        '谱系徽章'
      )
      if (!badge.includes('未校准')) return finish(24, `徽章状态异常：${badge}`)
      const lineageId = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.resolve(${JSON.stringify(SOURCE)}, 'bi').then((r) => (r.ok && r.lineage ? r.lineage.lineageId : null))`
      )
      if (!lineageId) return finish(25, 'resolve 无谱系')
      await win.webContents.executeJavaScript(`
        (() => {
          const zone = document.querySelector('#pane-calib .calib-v3')
          const btn = Array.from(zone.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '开始一校')
          if (btn) btn.click()
          return !!btn
        })()
      `)
      let r2Hash = null
      const complete = await waitFor(
        () =>
          win.webContents.executeJavaScript(
            `window.vt.calibAgent.lineageStatus(${JSON.stringify(lineageId)}).then((r) => {
              if (!r.ok || !r.lineage) return null
              const r2 = r.lineage.rounds.find((x) => x.round === 'R2' && x.status === 'done')
              if (r2 && r2.outPath) window.__r2Path = r2.outPath
              return r.lineage.state === 'COMPLETE' && !r.lineage.driving ? r.lineage : null
            })`
          ).then(async (lineage) => {
            if (!lineage) return null
            const r2Path = await win.webContents.executeJavaScript('window.__r2Path || null')
            if (r2Path && fs.existsSync(r2Path)) r2Hash = sha256(r2Path)
            return lineage
          }),
        240000,
        '三轮 COMPLETE'
      )
      if (!r2Hash) return finish(26, 'R2 产物缺失')
      const card = await waitFor(
        () =>
          win.webContents.executeJavaScript(`
            (() => {
              const card = document.getElementById('calibSummaryCard')
              if (!card) return null
              const tags = (document.getElementById('calibSummaryTags') || {}).textContent || ''
              const segments = card.querySelectorAll('ol li').length
              const title = (card.querySelector('.calib-section') || {}).textContent || ''
              return { tags, segments, title }
            })()
          `),
        20000,
        '内联总结卡'
      )
      const tagList = card.tags.split(' / ').filter(Boolean)
      if (tagList.length === 0 || tagList.length > 10) return finish(27, `tags 数量异常：${tagList.length}`)
      if (card.segments !== 10) return finish(28, `分段数异常：${card.segments}`)
      if (!card.title.trim()) return finish(29, '总结标题为空')
      // 一键复制 → 主进程 clipboard 读回核对（先聚焦窗口，clipboard-write 要求 document focused）。
      win.focus()
      win.webContents.focus()
      await sleep(300)
      await win.webContents.executeJavaScript(`
        (() => {
          const card = document.getElementById('calibSummaryCard')
          const btn = Array.from(card.querySelectorAll('button')).find((b) => (b.textContent || '').includes('一键复制'))
          if (btn) btn.click()
          return !!btn
        })()
      `)
      await sleep(500)
      const copied = String((await clipboard.readText()) ?? '')
      if (!copied.includes(card.title.trim()) || !copied.includes('标签：')) {
        return finish(30, `复制内容不符：${copied.slice(0, 120)}`)
      }
      // 侧车存在 + SUMMARY 只读：R2 产物 hash 前后不变。
      const summary = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.summary(${JSON.stringify(lineageId)})`
      )
      if (!summary.ok || !summary.summary || !fs.existsSync(summary.summary.path)) return finish(31, '侧车缺失')
      const r2Path = await win.webContents.executeJavaScript('window.__r2Path')
      if (sha256(r2Path) !== r2Hash) return finish(32, 'SUMMARY 改动了 R2 产物')
      if (sha256(SOURCE) !== sourceHash) return finish(33, '源文件被触碰（v3  phase）')
      console.log(
        `[calib-e2e] v3 面板：badge=${badge.trim()} tags=${tagList.length} segments=${card.segments} sidecar=${path.basename(summary.summary.path)} rounds=${complete.rounds.length}`
      )
    }

    // ---------- W8.4 回滚演练：v3 跑完后 flag 关 → v2 链路可用、v3 产物零改动 ----------
    if (MODE === 'rollback') {
      const v3Hash = sha256(done.outputPath)
      // 回滚 = 运维同时撤 env 与设置开关（env OR settings 任一开即 v3）。
      delete process.env.VT_CALIB_AGENT_V3
      const patched = await win.webContents.executeJavaScript(`window.api.settingsPatch({ calib: { agentV3: false } })`)
      if (!patched || patched.ok !== true) return finish(40, `回滚补丁失败：${JSON.stringify(patched)}`)
      await sleep(6000) // ensureFlagFresh TTL 5s
      const off = await win.webContents.executeJavaScript(`window.vt.calibAgent.resolve(${JSON.stringify(SOURCE)}, 'bi')`)
      if (off.ok) return finish(41, '回滚后 resolve 仍成功（flag 未生效）')
      await openCalibPane(win) // 重选源触发 refreshCalibLineage → 回退清空 v3 状态
      const legacyUi = await waitFor(
        () =>
          win.webContents.executeJavaScript(`
            (() => {
              const pane = document.getElementById('pane-calib')
              const buttons = Array.from(pane.querySelectorAll('button')).map((b) => (b.textContent || '').trim())
              return { v3: !!pane.querySelector('.calib-v3'), buttons }
            })()
          `).then((s) => (!s.v3 && s.buttons.includes('开始校准') && s.buttons.includes('再次校准') ? s : null)),
        15000,
        '回滚后 v2 UI 恢复'
      )
      if (!legacyUi) return finish(42, '回滚后 v2 按钮未恢复')
      const legacyStart = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.start(${JSON.stringify({ sourcePath: SOURCE, mode: 'cockpit', workDir: path.join(TEMP, 'rollback'), outPath: path.join(TEMP, 'rollback', 'e2e.calib.srt'), maxCues: 251 })})`
      )
      if (!legacyStart || legacyStart.ok !== true) return finish(43, `回滚后 v2 start 失败：${JSON.stringify(legacyStart)}`)
      const legacyJobId = legacyStart.job.jobId
      const legacyDone = await waitFor(
        () =>
          win.webContents.executeJavaScript(
            `window.vt.calibAgent.status(${JSON.stringify(legacyJobId)}).then((r) => (r.ok && r.job && (r.job.state === "done" || r.job.state === "failed") ? r.job : null))`
          ),
        300000,
        '回滚后 v2 作业 done'
      )
      if (legacyDone.state !== 'done') return finish(44, `回滚后 v2 作业失败：${legacyDone.error ?? ''}`)
      if (JSON.stringify(timingLines(legacyDone.outputPath)) !== JSON.stringify(timingLines(SOURCE))) return finish(45, '回滚后 v2 时间轴被改动')
      if (!fs.readFileSync(legacyDone.outputPath, 'utf8').includes('（校准）')) return finish(46, '回滚后 v2 marker 未落盘')
      if (sha256(done.outputPath) !== v3Hash) return finish(47, '回滚跑动改动 v3 产物')
      if (sha256(SOURCE) !== sourceHash) return finish(48, '回滚跑动触碰源文件')
      console.log('[calib-e2e] 回滚演练：flag 关 → v2 链路可用，v3 产物与源零改动')
    }

    setTimeout(() => {
      console.error('[calib-e2e] 关窗后 10s 未退出')
      app.exit(13)
    }, 10000)
    win.close()
    finish(0)
  } catch (error) {
    try {
      const dump = await win.webContents.executeJavaScript(
        `window.vt.calibAgent.status(${JSON.stringify(jobId)})`
      )
      console.log('[calib-e2e] job dump=', JSON.stringify(dump).slice(0, 600))
    } catch {
      /* ignore */
    }
    return finish(9, error instanceof Error ? error.stack || error.message : String(error))
  }
})