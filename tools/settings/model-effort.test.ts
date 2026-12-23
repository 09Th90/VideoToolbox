import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultEffortForModel,
  describeModelEffort,
  detectEffortEndpoint,
  effortOptionsForModel,
  normalizeEffortForModel,
  resolveEffortForModel,
  resolveModelEffortProfile,
  resolveRequestedEffort
} from '../../packages/shared/src/model-effort'

test('DeepSeek V4 能力：按百炼 DeepSeek API 文档展示并映射真实档位', () => {
  const v41 = effortOptionsForModel('deepseek-v4.1-flash-1214')
  assert.deepEqual(v41.map((item) => item.value), ['low', 'high', 'max'])
  assert.equal(resolveModelEffortProfile('deepseek-v4.1-flash-1214').defaultEffort, 'high')
  assert.equal(resolveEffortForModel('deepseek-v4.1-flash-1214', 'max'), 'max')
  assert.equal(resolveEffortForModel('deepseek-v4.1-flash-1214', 'medium'), 'high')
  assert.equal(resolveEffortForModel('deepseek-v4.1-flash-1214', 'xhigh'), 'high')
  assert.equal(normalizeEffortForModel('deepseek-v4.1-flash-1214', 'medium'), 'high')

  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-pro').map((item) => item.value),
    ['high', 'max']
  )
  assert.equal(resolveEffortForModel('deepseek-v4-pro', 'low'), 'high')
  assert.equal(resolveEffortForModel('deepseek-v4-pro', 'xhigh'), 'max')
  assert.equal(resolveEffortForModel('deepseek-v4-pro', 'max'), 'max')

  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-flash-0731').map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('deepseek-v4-flash-0731', 'max'), 'max')
  assert.match(describeModelEffort('deepseek-v4.1-flash-1214'), /极致\(max\)/)
})

test('Qwen 能力：3.8/4/旧系列按官方文档区分，别名映射到生效档位', () => {
  const q38 = effortOptionsForModel('qwen3.8-flash')
  assert.deepEqual(q38.map((item) => item.value), ['low', 'medium', 'xhigh'])
  assert.equal(resolveEffortForModel('qwen3.8-flash', 'high'), 'xhigh')
  assert.equal(resolveEffortForModel('qwen3.8-flash', 'max'), 'xhigh')
  assert.equal(resolveEffortForModel('qwen3.8-flash', 'medium'), 'medium')

  const q4 = effortOptionsForModel('qwen4-max')
  assert.deepEqual(q4.map((item) => item.value), ['low', 'high', 'xhigh'])
  assert.equal(resolveEffortForModel('qwen4-max', 'medium'), 'high')
  assert.equal(resolveEffortForModel('qwen4-max', 'max'), 'xhigh')

  assert.deepEqual(effortOptionsForModel('qwen3.7-plus'), [])
  assert.equal(resolveEffortForModel('qwen3.7-plus', 'max'), undefined)
})

test('GLM/Kimi/MiniMax：只展示文档支持的档位，不支持系列不下发 effort', () => {
  assert.deepEqual(
    effortOptionsForModel('glm-5.4').map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('glm-5.4', 'xhigh'), 'max')
  assert.equal(resolveEffortForModel('glm-5.4', 'medium'), 'high')
  assert.deepEqual(
    effortOptionsForModel('glm-5.2').map((item) => item.value),
    ['high', 'max']
  )
  assert.equal(resolveEffortForModel('glm-5.2', 'low'), 'high')
  assert.equal(resolveEffortForModel('glm-5.2', 'xhigh'), 'max')
  assert.deepEqual(effortOptionsForModel('glm-4.7'), [])
  assert.deepEqual(
    effortOptionsForModel('glm-5.1', 'https://dashscope.aliyuncs.com/compatible-mode/v1').map((item) => item.value),
    ['high', 'max']
  )
  assert.deepEqual(effortOptionsForModel('glm-5.1'), [])

  assert.deepEqual(
    effortOptionsForModel('kimi-k3.1-pro').map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('kimi-k3.1-pro', 'medium'), 'high')
  assert.deepEqual(effortOptionsForModel('kimi-k2.6'), [])

  assert.deepEqual(
    effortOptionsForModel('MiniMax-M4').map((item) => item.value),
    ['low', 'medium', 'high', 'xhigh', 'max']
  )
  assert.deepEqual(effortOptionsForModel('MiniMax-M3'), [])
  assert.deepEqual(effortOptionsForModel('MiniMax-M2.5'), [], 'M2.5 仅有 thinking 开关，不能落进 M4 五档规则')
  assert.equal(
    resolveRequestedEffort('MiniMax-M2.5', 'high', undefined, ''),
    undefined
  )
  assert.deepEqual(
    effortOptionsForModel('kimi-k3.1-pro', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1').map((item) => item.value),
    ['low', 'medium', 'high', 'max']
  )
})

test('Doubao/OpenAI/Hunyuan：按各自文档收敛档位并处理未知模型', () => {
  assert.deepEqual(
    effortOptionsForModel('doubao-seed-2-2-turbo-261215').map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('doubao-seed-2-2-turbo-261215', 'xhigh'), 'max')
  assert.deepEqual(
    effortOptionsForModel('doubao-seed-2-1-pro-260915').map((item) => item.value),
    ['low', 'medium', 'high']
  )
  assert.deepEqual(
    effortOptionsForModel('gpt-5.2').map((item) => item.value),
    ['low', 'medium', 'high', 'xhigh']
  )
  assert.equal(resolveEffortForModel('gpt-5.2', 'max'), 'xhigh')
  assert.deepEqual(
    effortOptionsForModel('gpt-5.2-pro').map((item) => item.value),
    ['medium', 'high', 'xhigh']
  )
  assert.deepEqual(effortOptionsForModel('gpt-4o'), [])
  assert.deepEqual(effortOptionsForModel('some-unknown-model'), [])
  assert.equal(resolveModelEffortProfile('some-unknown-model').documented, false)
})

test('Token Plan：按第三方端点真实目录与探测结果区分百炼按量口径', () => {
  const tp = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
  assert.deepEqual(
    effortOptionsForModel('auto', tp).map((item) => item.value),
    ['low', 'medium', 'high', 'xhigh']
  )
  assert.equal(resolveEffortForModel('auto', 'max', tp), 'xhigh')
  assert.equal(defaultEffortForModel('auto', tp), 'medium')

  assert.deepEqual(effortOptionsForModel('decision-model', tp), [])
  assert.equal(resolveEffortForModel('decision-model', 'high', tp), undefined)

  for (const model of ['qwen3.7-max', 'qwen3.7-plus', 'qwen3.6-flash', 'qwen3.6-plus']) {
    assert.deepEqual(
      effortOptionsForModel(model, tp).map((item) => item.value),
      ['low', 'medium', 'high', 'xhigh'],
      `${model} 在 Token Plan 上应为四档`
    )
    assert.equal(resolveEffortForModel(model, 'max', tp), 'xhigh', `${model} 的 max 应映射到 xhigh`)
    assert.equal(defaultEffortForModel(model, tp), 'medium')
  }
  // 非 Token Plan 端点仍沿用百炼按量文档口径（qwen3.6-flash 三档；qwen3.7 未收录）。
  const dash = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  assert.deepEqual(
    effortOptionsForModel('qwen3.6-flash', dash).map((item) => item.value),
    ['low', 'medium', 'xhigh']
  )
  assert.deepEqual(effortOptionsForModel('qwen3.7-max', dash), [])

  assert.deepEqual(
    effortOptionsForModel('qwen4-max', tp).map((item) => item.value),
    ['low', 'high', 'xhigh']
  )
  assert.deepEqual(
    effortOptionsForModel('qwen3.8-flash', tp).map((item) => item.value),
    ['low', 'medium', 'xhigh']
  )
  assert.deepEqual(
    effortOptionsForModel('glm-5.4', tp).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('glm-5.2', tp).map((item) => item.value),
    ['high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('deepseek-v4.1-flash-1214', tp).map((item) => item.value),
    ['low', 'high', 'max']
  )
})

test('全网 Plan 端点：按各家官方接入文档识别地址并应用对应档位', () => {
  // 阿里云百炼 Coding Plan（专属 coding*.dashscope.aliyuncs.com）
  const aliyunCoding = 'https://coding.dashscope.aliyuncs.com/v1'
  assert.equal(detectEffortEndpoint(aliyunCoding).planLabel, '阿里云百炼 Coding Plan')
  assert.deepEqual(effortOptionsForModel('qwen3.7-plus', aliyunCoding), [])

  // 智谱 GLM Coding Plan（/api/coding/paas/v4）
  const zhipuCoding = 'https://open.bigmodel.cn/api/coding/paas/v4'
  assert.equal(detectEffortEndpoint(zhipuCoding).planLabel, '智谱 GLM Coding Plan')
  assert.deepEqual(
    effortOptionsForModel('glm-5.4', zhipuCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )

  // Kimi Coding Plan（api.kimi.com/coding/v1）
  const kimiCoding = 'https://api.kimi.com/coding/v1'
  assert.equal(detectEffortEndpoint(kimiCoding).planLabel, 'Kimi Coding Plan')
  assert.deepEqual(
    effortOptionsForModel('kimi-k3.1-pro', kimiCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )

  // 火山方舟 Coding Plan（/api/coding/v3）：同时校验连字符模型 ID 归一化
  const volcCoding = 'https://ark.cn-beijing.volces.com/api/coding/v3'
  assert.equal(detectEffortEndpoint(volcCoding).planLabel, '火山方舟 Coding Plan')
  assert.deepEqual(
    effortOptionsForModel('doubao-seed-2.1-pro', volcCoding).map((item) => item.value),
    ['low', 'medium', 'high']
  )
  assert.equal(defaultEffortForModel('doubao-seed-2.1-pro', volcCoding), 'high')
  assert.deepEqual(
    effortOptionsForModel('doubao-seed-2.0-mini', volcCoding).map((item) => item.value),
    ['low', 'medium', 'high']
  )
  assert.equal(defaultEffortForModel('doubao-seed-2.0-mini', volcCoding), 'medium')
  assert.deepEqual(
    effortOptionsForModel('glm-5-3-flash-260828', volcCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-1-flash-261214', volcCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('kimi-k3-1-pro-261024', volcCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('kimi-k3-1-pro-261024', 'medium', volcCoding), 'low')
  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-pro-ga-260813', volcCoding).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('deepseek-v4-pro-ga-260813', 'medium', volcCoding), 'low')
  assert.deepEqual(effortOptionsForModel('ark-code-latest', volcCoding), [])

  // 腾讯云 Token Plan（tokenhub.../plan/v3）与 Coding Plan（lkeap.../coding/v3）
  const tencentPlan = 'https://tokenhub.tencentmaas.com/plan/v3'
  assert.equal(detectEffortEndpoint(tencentPlan).planLabel, '腾讯云 Token Plan')
  assert.deepEqual(effortOptionsForModel('hy4', tencentPlan).map((item) => item.value), ['high'])
  assert.deepEqual(effortOptionsForModel('hy4-flash', tencentPlan).map((item) => item.value), ['high'])
  assert.deepEqual(effortOptionsForModel('hy3', tencentPlan).map((item) => item.value), ['low', 'high'])
  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-pro', tencentPlan).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('glm-5.2', tencentPlan).map((item) => item.value),
    ['high', 'max']
  )
  const tencentCoding = 'https://api.lkeap.cloud.tencent.com/coding/v3'
  assert.equal(detectEffortEndpoint(tencentCoding).planLabel, '腾讯云 Coding Plan')
  assert.deepEqual(effortOptionsForModel('tc-code-latest', tencentCoding), [])

  // 百度千帆 Coding Plan（/v2/coding）
  const qianfanCoding = 'https://qianfan.baidubce.com/v2/coding'
  assert.equal(detectEffortEndpoint(qianfanCoding).planLabel, '百度千帆 Coding Plan')
  assert.deepEqual(effortOptionsForModel('qianfan-code-latest', qianfanCoding), [])
  assert.deepEqual(effortOptionsForModel('ernie-5.1', qianfanCoding), [])

  // 小米 MiMo Token Plan（token-plan-{region}.xiaomimimo.com）：文档仅支持 thinking.type，不下发 reasoning_effort
  const xiaomi = 'https://token-plan-cn.xiaomimimo.com/v1'
  assert.equal(detectEffortEndpoint(xiaomi).planLabel, '小米 MiMo Token Plan')
  assert.deepEqual(effortOptionsForModel('mimo-v2.6-pro', xiaomi), [])
  assert.deepEqual(effortOptionsForModel('mimo-auto', xiaomi), [])

  // 阶跃星辰 Step Plan（/step_plan/v1）
  const step = 'https://api.stepfun.com/step_plan/v1'
  assert.equal(detectEffortEndpoint(step).planLabel, '阶跃星辰 Step Plan')
  assert.deepEqual(
    effortOptionsForModel('step-5', step).map((item) => item.value),
    ['low', 'medium', 'high', 'xhigh', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('step-5-preview', step).map((item) => item.value),
    ['low', 'medium', 'high']
  )
  assert.deepEqual(
    effortOptionsForModel('step-3.5-flash-2603', step).map((item) => item.value),
    ['low', 'high']
  )

  // 讯飞星辰 Coding Plan（maas-coding-api.../v2）
  const xfyun = 'https://maas-coding-api.cn-huabei-1.xf-yun.com/v2'
  assert.equal(detectEffortEndpoint(xfyun).planLabel, '讯飞星辰 Coding Plan')
  assert.deepEqual(effortOptionsForModel('astron-code-latest', xfyun), [])
  assert.deepEqual(
    effortOptionsForModel('xopglm52', xfyun).map((item) => item.value),
    ['high', 'max']
  )
  assert.deepEqual(
    effortOptionsForModel('xopdeepseekv4pro', xfyun).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.deepEqual(effortOptionsForModel('xopkimik26', xfyun), [])

  // DeepSeek 官方 API
  const deepseekDirect = 'https://api.deepseek.com/v1'
  assert.equal(detectEffortEndpoint(deepseekDirect).planLabel, 'DeepSeek 官方 API')
  assert.deepEqual(
    effortOptionsForModel('deepseek-v4-pro', deepseekDirect).map((item) => item.value),
    ['low', 'high', 'max']
  )
  assert.equal(resolveEffortForModel('deepseek-v4-pro', 'medium', deepseekDirect), 'high')

  // MiniMax 开放平台（M Plan 与按量同端点，按模型规则适配）
  const minimax = 'https://api.minimax.cn/v1'
  assert.match(detectEffortEndpoint(minimax).planLabel ?? '', /MiniMax/)
  assert.deepEqual(
    effortOptionsForModel('MiniMax-M4', minimax).map((item) => item.value),
    ['low', 'medium', 'high', 'xhigh', 'max']
  )
  assert.deepEqual(effortOptionsForModel('MiniMax-M3', minimax), [])
})

test('自定义思考强度值：手动填入后原样作为 reasoning_effort 下发，留空回退文档映射', () => {
  const dash = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  assert.equal(resolveRequestedEffort('qwen3.8-flash', 'medium', dash, 'ultra'), 'ultra')
  assert.equal(resolveRequestedEffort('qwen3.8-flash', 'medium', dash, '  minimal  '), 'minimal')
  assert.equal(
    resolveRequestedEffort('decision-model', 'high', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'my-custom-effort'),
    'my-custom-effort'
  )
  assert.equal(resolveRequestedEffort('qwen3.8-flash', 'medium', dash, '   '), 'medium')
  assert.equal(resolveRequestedEffort('qwen3.8-flash', 'high', dash, ''), 'xhigh')
  assert.equal(resolveRequestedEffort('some-unknown-model', 'high', dash, ''), undefined)
  assert.match(describeModelEffort('qwen3.8-flash', dash, 'ultra'), /已填写自定义思考强度「ultra」/)
  assert.match(describeModelEffort('qwen3.8-flash', dash, ''), /下拉底部「自定义」/)
  assert.match(describeModelEffort('some-unknown-model', 'https://api.stepfun.com/step_plan/v1'), /【阶跃星辰 Step Plan】/)
})