// @version 4.22.5

/**
 * automation-ops 服务单测（纯 Node / 假 deps，不启动 Python、不发网络请求）。
 *
 * 覆盖 apps/desktop/src/main/services/automation-ops.ts 四个动作：
 * - harnessProbe   Python 自检信封 ok=true / 抛错失败；
 * - visionPlan     素材 10s、粒度 3s → 4 段镜头；缺素材 / 读取时长失败；
 * - biliDryRun     有 materialDir 走假 Python runner（带 exitCode）；无 materialDir 走本地校验；
 * - biliFakeSubmit 端点空失败；HTTP 500 失败；200 成功且 plan.ready 为真。
 *
 * 运行：node --import tsx --test tools/automation/automation-ops.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBiliPlan,
  createAutomationOps,
  planShots,
  type AutomationDeps
} from '../../apps/desktop/src/main/services/automation-ops'
import type { AutomationRequest } from '../../apps/desktop/src/shared/types'

interface FakeState {
  pythonCalls: Array<{ args: string[]; label: string }>
  pythonQueue: Record<string, unknown>[]
  pythonError: Error | null
  existing: Set<string>
  posts: Array<{ url: string; body: unknown }>
  postQueue: Array<{ status: number; body: unknown }>
  endpoint: string
}

function makeDeps(overrides: Partial<FakeState> = {}): { deps: AutomationDeps; state: FakeState } {
  const state: FakeState = {
    pythonCalls: [],
    pythonQueue: [],
    pythonError: null,
    existing: new Set(),
    posts: [],
    postQueue: [],
    endpoint: 'http://127.0.0.1:8791/api/submit',
    ...overrides
  }
  const deps: AutomationDeps = {
    callPythonJson: async (args, label) => {
      state.pythonCalls.push({ args: [...args], label })
      if (state.pythonError) throw state.pythonError
      return (state.pythonQueue.shift() ?? { ok: true }) as Record<string, unknown>
    },
    exists: (target) => state.existing.has(target),
    postJson: async (url, body) => {
      state.posts.push({ url, body })
      return state.postQueue.shift() ?? { status: 200, body: { ok: true } }
    },
    fakeEndpoint: () => state.endpoint
  }
  return { deps, state }
}

function req(action: AutomationRequest['action'], extra: Partial<AutomationRequest> = {}): AutomationRequest {
  return { action, ...extra }
}

const COMPLETE_PAYLOAD = {
  materialDir: '/mat',
  videoPath: '/v.mp4',
  title: '演练视频',
  desc: '说明',
  tags: ['剪辑', '字幕'],
  tid: 122
}

test('harnessProbe：Python 自检 ok=true 时透传响应', async () => {
  const { deps, state } = makeDeps({ pythonQueue: [{ ok: true, python: '3.12.4' }] })
  const result = await createAutomationOps(deps).run(req('harnessProbe'))
  assert.equal(result.ok, true)
  assert.equal(result.action, 'harnessProbe')
  assert.deepEqual(result.response, { ok: true, python: '3.12.4' })
  assert.deepEqual(state.pythonCalls[0].args, ['status', '--json'])
})

test('harnessProbe：Python 抛错时返回失败信封，不向外抛', async () => {
  const { deps } = makeDeps({ pythonError: new Error('spawn ENOENT') })
  const result = await createAutomationOps(deps).run(req('harnessProbe'))
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /spawn ENOENT/)
})

test('visionPlan：素材 10s、粒度 3s → 4 段镜头', async () => {
  const { deps, state } = makeDeps({ existing: new Set(['/clip.mp4']) })
  state.pythonQueue.push({ info: { duration: 10 } })

  const result = await createAutomationOps(deps).run(req('visionPlan', { sourcePath: '/clip.mp4', shotSec: 3 }))
  assert.equal(result.ok, true)
  assert.equal(result.vision?.durationSec, 10)
  assert.equal(result.vision?.shots.length, 4)
  assert.deepEqual(
    result.vision?.shots.map((shot) => [shot.startSec, shot.endSec]),
    [
      [0, 3],
      [3, 6],
      [6, 9],
      [9, 10]
    ]
  )
})

test('visionPlan：未选素材 / 素材不存在 / 读取时长失败均如实失败', async () => {
  const { deps } = makeDeps()
  const noSource = await createAutomationOps(deps).run(req('visionPlan'))
  assert.equal(noSource.ok, false)

  const missing = await createAutomationOps(deps).run(req('visionPlan', { sourcePath: '/ghost.mp4' }))
  assert.equal(missing.ok, false)

  const { deps: broken } = makeDeps({ existing: new Set(['/clip.mp4']), pythonError: new Error('probe fail') })
  const probeFail = await createAutomationOps(broken).run(req('visionPlan', { sourcePath: '/clip.mp4' }))
  assert.equal(probeFail.ok, false)
  assert.match(probeFail.error ?? '', /probe fail/)
})

test('biliDryRun：有 materialDir 时走假 Python runner 并回传 exitCode', async () => {
  const { deps, state } = makeDeps()
  state.pythonQueue.push({ exit_code: 0, stdout: 'dry-run ok' })

  const result = await createAutomationOps(deps).run(req('biliDryRun', { payload: COMPLETE_PAYLOAD }))
  assert.equal(result.ok, true)
  assert.equal(result.plan?.exitCode, 0)
  assert.equal(result.plan?.stdout, 'dry-run ok')
  assert.equal(state.pythonCalls[0].args[0], 'bili-submit')
  assert.ok(state.pythonCalls[0].args.includes('/mat'))
})

test('biliDryRun：runner 返回非零退出码时标记阻塞项（仍未投稿）', async () => {
  const { deps, state } = makeDeps()
  state.pythonQueue.push({ exit_code: 2, stdout: 'missing cover' })
  const result = await createAutomationOps(deps).run(req('biliDryRun', { payload: COMPLETE_PAYLOAD }))
  assert.equal(result.ok, true)
  assert.equal(result.plan?.exitCode, 2)
  assert.match(result.message, /阻塞项/)
})

test('biliDryRun：无 materialDir 时退化为纯本地校验，不调 Python', async () => {
  const { deps, state } = makeDeps()
  const incomplete = { videoPath: '/v.mp4', title: '' }
  const result = await createAutomationOps(deps).run(req('biliDryRun', { payload: incomplete }))
  assert.equal(result.ok, true)
  assert.equal(result.plan?.ready, false)
  assert.equal(state.pythonCalls.length, 0, '无素材目录不得调用 Python')

  const complete = await createAutomationOps(deps).run(req('biliDryRun', { payload: COMPLETE_PAYLOAD }))
  assert.equal(complete.ok, true)
  assert.equal(complete.plan?.ready, true)
})

test('biliFakeSubmit：端点为空时失败，不发请求', async () => {
  const { deps, state } = makeDeps({ endpoint: '' })
  const result = await createAutomationOps(deps).run(req('biliFakeSubmit', { payload: COMPLETE_PAYLOAD }))
  assert.equal(result.ok, false)
  assert.equal(state.posts.length, 0)
})

test('biliFakeSubmit：本地校验不完整时直接拦截，不发请求', async () => {
  const { deps, state } = makeDeps()
  const result = await createAutomationOps(deps).run(
    req('biliFakeSubmit', { payload: { videoPath: '/v.mp4', title: '' } })
  )
  assert.equal(result.ok, false)
  assert.equal(state.posts.length, 0)
})

test('biliFakeSubmit：HTTP 500 视为失败；200 成功且 plan.ready 为真', async () => {
  const failState = makeDeps({ postQueue: [{ status: 500, body: { error: 'boom' } }] })
  const fail = await createAutomationOps(failState.deps).run(req('biliFakeSubmit', { payload: COMPLETE_PAYLOAD }))
  assert.equal(fail.ok, false)
  assert.match(fail.message, /HTTP 500/)

  const okState = makeDeps({ postQueue: [{ status: 200, body: { ok: true, id: 'fake-1' } }] })
  const ok = await createAutomationOps(okState.deps).run(req('biliFakeSubmit', { payload: COMPLETE_PAYLOAD }))
  assert.equal(ok.ok, true)
  assert.equal(ok.plan?.ready, true)
  assert.deepEqual(ok.response, { ok: true, id: 'fake-1' })
  assert.equal(okState.state.posts[0].url, 'http://127.0.0.1:8791/api/submit')
})

test('buildBiliPlan：必填项齐全才 ready，标题超长 / 标签越界判否', () => {
  const ready = buildBiliPlan(COMPLETE_PAYLOAD)
  assert.equal(ready.ready, true)

  const longTitle = buildBiliPlan({ ...COMPLETE_PAYLOAD, title: 'x'.repeat(81) })
  assert.equal(longTitle.ready, false)

  const noTags = buildBiliPlan({ ...COMPLETE_PAYLOAD, tags: [] })
  assert.equal(noTags.ready, false)
})

test('planShots：时长非法返回空；不足一段也至少 1 段', () => {
  assert.deepEqual(planShots(0, 3), [])
  assert.deepEqual(planShots(NaN, 3), [])
  const one = planShots(2, 3)
  assert.equal(one.length, 1)
  assert.equal(one[0].endSec, 2)
})
