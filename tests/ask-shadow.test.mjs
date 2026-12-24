/**
 * ask_user_question 档位改写回归：legacy/timed 参数结构校验、compose 输出方言、
 * timeout 声明、ask/askTimed/auto 执行分支与忽略模型传入的 args.timeout。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ASK_PARAMETER_EXPECTED,
  AUTO_ANSWER_MARKER,
  TIMED_WAIT_PARAMETER,
  createAskShadowRuntime,
  parameterStructure,
} from '../src/host/ask-shadow.ts'
import { OFFICIAL_PARAMETERS, officialDefinition } from './fixtures/ask-tool.mjs'
import { assertHostOutputSchema } from './host-schema.mjs'

const TIMED_OFFICIAL_DESCRIPTION = 'Wait seconds for the entire batch (default 120); omit unless the user specifies a duration.'

function timedParameters() {
  const parameters = structuredClone(OFFICIAL_PARAMETERS)
  parameters.properties[TIMED_WAIT_PARAMETER] = { type: 'integer', description: TIMED_OFFICIAL_DESCRIPTION }
  return parameters
}

const kit = { isRootAgent: () => true, sessionIdOf: () => 'session-1' }

function makeRuntime({ definition = officialDefinition(), questions = {}, hasUserQuestions = true } = {}) {
  const registered = []
  let disposed = 0
  const calls = { ask: [], askTimed: [] }
  const agent = {
    id: 'agent-1',
    ctx: {
      tools: {
        register: (next) => {
          registered.push(next)
          return () => { disposed += 1 }
        },
      },
    },
  }
  const ctx = {
    get(name) {
      if (name !== 'userQuestions' || !hasUserQuestions) return undefined
      return {
        ask: async (request) => {
          calls.ask.push(request)
          return questions.ask ?? { answers: [{ id: 'scope', selected: ['A'] }] }
        },
        askTimed: async (request, callId, timeoutMs) => {
          calls.askTimed.push({ request, callId, timeoutMs })
          return questions.askTimed ?? { pending: true, callId }
        },
      }
    },
    tools: { get: () => definition ?? undefined },
    agents: { list: () => [agent] },
  }
  return { runtime: createAskShadowRuntime(ctx, kit, () => {}), agent, registered, calls, disposed: () => disposed }
}

test('parameterStructure: 匹配 legacy 基线、忽略说明与必填顺序，拒绝改名/改类型/加必填/书写形态', () => {
  assert.equal(parameterStructure(OFFICIAL_PARAMETERS), ASK_PARAMETER_EXPECTED)

  const reworded = structuredClone(OFFICIAL_PARAMETERS)
  reworded.properties.questions.items.properties.id.description = '改了措辞'
  reworded.properties.questions.items.required = ['question', 'id']
  assert.equal(parameterStructure(reworded), ASK_PARAMETER_EXPECTED)

  const authoring = { questions: { type: 'array', required: true, items: { type: 'object', properties: {} } } }
  assert.notEqual(parameterStructure(authoring), ASK_PARAMETER_EXPECTED)

  const renamed = structuredClone(OFFICIAL_PARAMETERS)
  renamed.properties.questions.items.properties.multiSelect = renamed.properties.questions.items.properties.multi_select
  delete renamed.properties.questions.items.properties.multi_select
  assert.notEqual(parameterStructure(renamed), ASK_PARAMETER_EXPECTED)

  const retyped = structuredClone(OFFICIAL_PARAMETERS)
  retyped.properties.questions.items.properties.header.type = 'number'
  assert.notEqual(parameterStructure(retyped), ASK_PARAMETER_EXPECTED)

  const addedRequired = structuredClone(OFFICIAL_PARAMETERS)
  addedRequired.properties.timeout = { type: 'integer' }
  addedRequired.required.push('timeout')
  assert.notEqual(parameterStructure(addedRequired), ASK_PARAMETER_EXPECTED)
})

test('status & register: 兼容 legacy / timed，拒绝结构漂移/缺失/延迟占位', () => {
  assert.equal(makeRuntime().runtime.status().reason, 'ok')
  assert.equal(makeRuntime({ definition: officialDefinition(timedParameters()) }).runtime.status().reason, 'ok')

  const requiredTimeout = timedParameters()
  requiredTimeout.required.push(TIMED_WAIT_PARAMETER)
  assert.equal(makeRuntime({ definition: officialDefinition(requiredTimeout) }).runtime.status().reason, 'schema')

  const drifted = makeRuntime({ definition: officialDefinition({ type: 'object', properties: {} }) })
  assert.equal(drifted.runtime.status().reason, 'schema')
  assert.throws(() => drifted.runtime.register(drifted.agent, -1))
  assert.equal(drifted.registered.length, 0)

  const missing = makeRuntime({ definition: null })
  assert.equal(missing.runtime.status().reason, 'unavailable')
  assert.equal(missing.runtime.register(missing.agent, 15), null)

  const deferred = makeRuntime({ definition: { ...officialDefinition(), description: '【延迟】提问（完整参数用 tool_search）' } })
  assert.equal(deferred.runtime.status().reason, 'deferred')
  assert.equal(deferred.runtime.register(deferred.agent, -1), null)
})

test('compose: 输出 schema 通过宿主方言校验、补充可选 integer timeout、已有 timed 不覆盖、支持延迟骨架', () => {
  const { runtime } = makeRuntime()

  // legacy → 补可选 integer timeout
  const shadow = runtime.compose(officialDefinition(), 60)
  const timeout = shadow.parameters.properties[TIMED_WAIT_PARAMETER]
  assert.equal(timeout.type, 'integer')
  assert.equal(timeout.required, undefined)
  assert.deepEqual(shadow.parameters.required, ['questions'])
  assertHostOutputSchema(shadow.output.schema, 'shadow output')
  assert.equal(shadow.output.schema.oneOf.length, 2)
  assert.deepEqual(shadow.output.schema.oneOf[0].required, ['answers'])
  assert.deepEqual(shadow.output.schema.oneOf[1].required.slice().sort(), ['callId', 'message', 'pending'])
  assert.deepEqual(shadow.output.schema.oneOf[1].properties.pending.enum, [true])

  // 官方已是 timed → 原样保留官方 timeout 说明
  const timedComposed = runtime.compose(officialDefinition(timedParameters()), 30)
  assert.equal(timedComposed.parameters.properties[TIMED_WAIT_PARAMETER].description, TIMED_OFFICIAL_DESCRIPTION)

  // 延迟骨架：带【延迟】前缀、剥参数说明、仍保留 timeout integer 声明与两支 output schema
  const deferred = runtime.compose(officialDefinition(), 20, { summary: '向用户提问' })
  assert.match(deferred.description, /^【延迟】向用户提问/)
  assert.equal(deferred.parameters.properties.questions.description, undefined)
  assert.equal(deferred.parameters.properties[TIMED_WAIT_PARAMETER].type, 'integer')
  assert.equal(deferred.parameters.properties[TIMED_WAIT_PARAMETER].description, undefined)
  assertHostOutputSchema(deferred.output.schema, 'deferred output')

  // 结构不符或缺少 userQuestions 服务时抛错
  assert.throws(() => runtime.compose(officialDefinition({ type: 'object', properties: {} }), -1, { summary: 'x' }))
  assert.throws(() => makeRuntime({ hasUserQuestions: false }).runtime.compose(officialDefinition(), -1), /userQuestions/)
})

test('execute: 关闭超时(-1)走 ask，按秒(N)走 askTimed 并忽略 args.timeout，窗口内回答原样返回', async () => {
  const forever = makeRuntime()
  const dispose = forever.runtime.register(forever.agent, -1)
  const ans = await forever.registered[0].execute(
    { questions: [{ id: 'scope', question: '要哪个?', multi_select: true }] },
    { agent: forever.agent, callId: 'call-1' },
  )
  assert.deepEqual(ans, { answers: [{ id: 'scope', selected: ['A'] }] })
  assert.deepEqual(forever.calls.ask[0].wait, { callId: 'call-1' })
  assert.equal(forever.calls.ask[0].questions[0].multiSelect, true)
  dispose()
  assert.equal(forever.disposed(), 1)

  const timed = makeRuntime()
  const pending = await timed.runtime.compose(officialDefinition(), 30).execute(
    { [TIMED_WAIT_PARAMETER]: 1, questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: timed.agent, callId: 'call-2' },
  )
  assert.equal(timed.calls.askTimed[0].timeoutMs, 30_000)
  assert.equal(timed.calls.askTimed[0].request.timeout, undefined)
  assert.equal(pending.pending, true)
  assert.equal(pending.callId, 'call-2')

  const answered = makeRuntime({ questions: { askTimed: { answers: [{ id: 'scope', selected: ['B'], custom: '补充' }] } } })
  const batch = await answered.runtime.compose(officialDefinition(), 30).execute(
    { questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: answered.agent, callId: 'call-3' },
  )
  assert.deepEqual(batch, { answers: [{ id: 'scope', selected: ['B'], custom: '补充' }] })
})

test('auto 模式: 超时按 Recommended > 首项 > 未作答结算并带 [auto] 标记；用户已答时不覆盖', async () => {
  const auto = makeRuntime()
  const settled = await auto.runtime.compose(officialDefinition(), 30, { autoAnswer: true }).execute(
    {
      questions: [
        { id: 'scope', question: '要哪个?', options: [{ label: '全量' }, { label: '增量 (Recommended)' }] },
        { id: 'order', question: '先做哪个?', options: [{ label: '甲' }, { label: '乙' }] },
        { id: 'note', question: '补充说明?' },
      ],
    },
    { agent: auto.agent, callId: 'call-auto' },
  )
  assert.equal(settled.pending, undefined)
  assert.deepEqual(settled.answers.map((a) => [a.id, a.selected]), [
    ['scope', ['增量 (Recommended)']],
    ['order', ['甲']],
    ['note', []],
  ])
  assert.equal(settled.answers.every((a) => a.custom.startsWith(AUTO_ANSWER_MARKER)), true)

  const answered = makeRuntime({ questions: { askTimed: { answers: [{ id: 'scope', selected: ['全量'] }] } } })
  const real = await answered.runtime.compose(officialDefinition(), 30, { autoAnswer: true }).execute(
    { questions: [{ id: 'scope', question: '要哪个?', options: [{ label: '全量' }, { label: '增量 (Recommended)' }] }] },
    { agent: answered.agent, callId: 'call-auto-2' },
  )
  assert.deepEqual(real, { answers: [{ id: 'scope', selected: ['全量'] }] })
})
