// @version 4.22.5

/**
 * editor 整目录拔插轻量 Electron 检查器（P7-3 sidecar）。
 *
 * 由 `editor-plug-test.mjs` 在临时副本内以 Electron 子进程调用：
 * - EDIT_ROOT：副本工程根（缺省回退本文件上两级，即真实工程，便于手动复跑）；
 * - EDIT_EXPECT_EDIT=1/0：字幕编辑积木在位 / 不在位的期望；
 * - EDIT_EXPECT_NAV：期望导航项数量（缺省不校验数量，只做在位/缺席关系断言）。
 *
 * 复用 `lib/electron-harness.js` 的隔离 env（临时 userData / 临时数据根）与
 * console 错误采集；不加载真实媒体、不发起真实模型请求。
 *
 * 断言：
 * 1. 导航数量（若给定 EDIT_EXPECT_NAV）与「字幕编辑」导航在位/缺席关系；
 * 2. #page-edit 在场/缺席：在位时非空（textLength ≥ 20）；
 * 3. 每个导航项点击后都能激活非空页面；
 * 4. 渲染层 console.error / preload-error / render-process-gone 为 0。
 *
 * 末尾打印 `SUMMARY_JSON {...}` 单行供编排脚本解析，再以退出码 0/3 收口。
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  app,
  BrowserWindow,
  sleep,
  setupIsolation,
  attachConsoleErrors
} = require('./lib/electron-harness.js')

const EDIT_ROOT = path.resolve(process.env.EDIT_ROOT || path.join(__dirname, '..', '..'))
const OUT_MAIN = path.join(EDIT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js')
const EXPECT_EDIT = process.env.EDIT_EXPECT_EDIT === '1'
const EXPECT_NAV = process.env.EDIT_EXPECT_NAV ? Number(process.env.EDIT_EXPECT_NAV) : null
const PHASE = process.env.EDIT_PHASE || 'plug'

let finished = false
const consoleErrors = []

function finish(code, info, summary) {
  if (finished) return
  finished = true
  console.log('\n=== EDITOR PLUG CHECK ' + (code === 0 ? 'PASS' : 'FAIL') + ' ===')
  if (summary) console.log('SUMMARY_JSON ' + JSON.stringify(summary))
  if (info) console.log(info)
  if (consoleErrors.length) {
    consoleErrors.forEach((entry) => console.log('  [console.error]', entry.message || entry))
  }
  try {
    BrowserWindow.getAllWindows().forEach((w) => w.destroy())
  } catch {
    /* 销毁失败不影响退出码 */
  }
  setTimeout(() => app.exit(code), 300)
}

if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物：' + OUT_MAIN)
  process.exit(2)
}

const tempRoot = setupIsolation()
process.env.VT_DATA_ROOT = tempRoot
process.env.ELECTRON_ENABLE_LOGGING = '0'

require(OUT_MAIN)

const watchdog = setTimeout(() => finish(5, '拔插检查超时', { phase: PHASE, timeout: true }), 30000)
watchdog.unref?.()

app.whenReady().then(async () => {
  let win = null
  for (let i = 0; i < 80 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0]
    if (!win) await sleep(100)
  }
  if (!win) {
    finish(2, '主进程未创建窗口', { phase: PHASE, window: false })
    return
  }

  attachConsoleErrors(win, consoleErrors)

  if (win.webContents.isLoadingMainFrame()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  }
  await sleep(1200)

  try {
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const navButtons = () => Array.from(document.querySelectorAll('.nav-item'));
      const navLabels = () => navButtons().map((n) => n.textContent.trim());
      const findNav = (label) => navButtons().find((n) => n.textContent.trim() === label);
      const activeNode = () => document.querySelector('.page.active');

      const startLabels = navLabels();
      const editNavPresent = startLabels.includes('字幕编辑');
      const startupNode = activeNode();
      const startupId = startupNode ? startupNode.id : '';

      const visited = [];
      for (const label of startLabels) {
        const item = findNav(label);
        if (!item) { visited.push({ label, id: '', textLength: 0, error: '导航项消失' }); continue; }
        const prev = activeNode();
        const prevId = prev ? prev.id : '';
        item.click();
        let active = null;
        for (let i = 0; i < 20; i += 1) {
          await sleep(120);
          const node = activeNode();
          if (node && node.textContent.trim().length >= 20 && node.id !== prevId) { active = node; break; }
          active = node;
        }
        visited.push({
          label,
          id: active ? active.id : '',
          textLength: active ? active.textContent.trim().length : 0
        });
      }

      const editPageNode = document.querySelector('#page-edit');
      const editVisited = visited.find((v) => v.id === 'page-edit');
      return {
        startLabels,
        editNavPresent,
        editPagePresent: Boolean(editPageNode),
        editPageText: editPageNode ? editPageNode.textContent.trim().length : 0,
        editVisited,
        startupId,
        visited
      };
    })()`)

    const failures = []

    if (EXPECT_NAV !== null && Number.isFinite(EXPECT_NAV) && result.startLabels.length !== EXPECT_NAV) {
      failures.push(`导航数量=${result.startLabels.length}，期望 ${EXPECT_NAV}`)
    }
    if (EXPECT_EDIT) {
      if (!result.editNavPresent) failures.push('edit 在位但导航缺少「字幕编辑」')
      if (!result.editVisited) failures.push('edit 在位但巡检未激活 #page-edit')
      else if (result.editVisited.textLength < 20) failures.push('#page-edit 内容过短：' + result.editVisited.textLength)
    } else {
      if (result.editNavPresent) failures.push('edit 已移出但导航仍有「字幕编辑」')
      if (result.editPagePresent) failures.push('edit 已移出但 #page-edit 仍存在')
    }
    for (const entry of result.visited) {
      if (!entry.id) failures.push(`导航「${entry.label}」${entry.error || '未激活页面'}`)
      else if (entry.textLength < 20) failures.push(`页面「${entry.label}」内容过短：${entry.textLength}`)
    }
    if (consoleErrors.length) failures.push(`console.error ${consoleErrors.length} 条`)

    const summary = {
      phase: PHASE,
      expectEdit: EXPECT_EDIT,
      expectNav: EXPECT_NAV,
      navCount: result.startLabels.length,
      navLabels: result.startLabels,
      editNavPresent: result.editNavPresent,
      editPagePresent: result.editPagePresent,
      editPageText: result.editPageText,
      editVisited: result.editVisited || null,
      startupId: result.startupId,
      visited: result.visited.map((entry) => ({ label: entry.label, id: entry.id, textLength: entry.textLength })),
      consoleErrors: consoleErrors.map((e) => e.message || String(e))
    }

    if (failures.length) finish(3, failures.join('\n') + '\n' + JSON.stringify(summary), summary)
    else finish(0, JSON.stringify(summary), summary)
  } catch (error) {
    finish(3, '执行断言失败：' + (error && error.message ? error.message : error), { phase: PHASE, error: String(error) })
  }
})
