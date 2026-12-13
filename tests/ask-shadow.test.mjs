/**
 * ask_user_question 的档位改写:官方参数结构校验 + 遮蔽工具的注册与执行分支。
 *
 * 这里钉住四件事:
 * 1. 基线指纹与宿主 legacy 工具的真实参数结构一致(上游改契约会立刻体现为不兼容);
 * 2. 结构不匹配时 register 抛错(档位不注册遮蔽,面板据此停用控件);legacy 与 timed 两种基线都要认——
 *    官方定义本身就是 timed 时同样合法;
 * 3. 组装出的定义必须声明 `timeout`:宿主按它把该会话的 ask 判成 timed,不声明则超时返回 pending
 *    后用户侧没有可回答的卡片(延迟档位的占位形态同样要带);
 * 4. 两种等待分支的请求形状:关闭超时走 ask + wait.callId,N 秒走 askTimed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ASK_PARAMETER_EXPECTED, AUTO_ANSWER_MARKER, TIMED_WAIT_PARAMETER, createAskShadowRuntime, parameterStructure } from '../src/host/ask-shadow.ts'
import { OFFICIAL_PARAMETERS, officialDefinition } from './fixtures/ask-tool.mjs'
import { assertHostOutputSchema } from './host-schema.mjs'

/**
 * 宿主 timed 版参数:结构同 checkout 的 `packages/interaction/tool-ask-user/src/timed.ts`
 * (`defineTool` 编译后 = legacy 参数 + 一条可选 `timeout: integer`;说明文本不参与结构判定)。
 */
const TIMED_OFFICIAL_DESCRIPTION = 'Wait seconds for the entire batch (default 120); omit unless the user specifies a duration.'

function timedParameters() {
  const parameters = structuredClone(OFFICIAL_PARAMETERS)
  parameters.properties[TIMED_WAIT_PARAMETER] = { type: 'integer', description: TIMED_OFFICIAL_DESCRIPTION }
  return parameters
}

const kit = { isRootAgent: () => true, sessionIdOf: () => 'session-1' }

/** 记录注册的假 context:根 tools.get 给官方定义,agent 作用域 tools.register 收遮蔽。 */
function makeContext({ definition = officialDefinition(), questions = {} } = {}) {
  const shadow = { registered: [], disposed: 0 }
  const agent = {
    id: 'agent-1',
    ctx: {
      tools: {
        register: (next) => {
          shadow.registered.push(next)
          return () => { shadow.disposed += 1 }
        },
      },
    },
  }
  const calls = { ask: [], askTimed: [] }
  const ctx = {
    get(name) {
      if (name !== 'userQuestions') return undefined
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
    tools: {
      get: () => definition,
      definitions: () => [definition],
    },
    agents: { list: () => [agent] },
    on: () => () => {},
    inject: () => {},
    effect: () => {},
  }
  return { ctx, agent, shadow, calls }
}

test('基线指纹就是宿主 legacy 工具的参数结构(只比结构,不比说明文本)', () => {
  assert.equal(parameterStructure(OFFICIAL_PARAMETERS), ASK_PARAMETER_EXPECTED)
  // 说明文本变化不影响判定。
  const reworded = structuredClone(OFFICIAL_PARAMETERS)
  reworded.properties.questions.items.properties.id.description = '改了措辞'
  assert.equal(parameterStructure(reworded), ASK_PARAMETER_EXPECTED)
  // 必填集合的顺序不影响判定。
  const reordered = structuredClone(OFFICIAL_PARAMETERS)
  reordered.properties.questions.items.required = ['question', 'id']
  assert.equal(parameterStructure(reordered), ASK_PARAMETER_EXPECTED)
  // 书写形态(`required: true` 布尔)是 `defineTool` 的输入,不是注册表里的定义,必须判为不兼容。
  const authoring = { questions: { type: 'array', required: true, items: { type: 'object', properties: {} } } }
  assert.notEqual(parameterStructure(authoring), ASK_PARAMETER_EXPECTED)
})

test('参数结构变化(改名 / 改类型 / 加必填)一律判为不兼容', () => {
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

test('status:结构一致 → compatible;抓不到定义或拿到延迟占位 → 不可用', () => {
  const ok = makeContext()
  const runtime = createAskShadowRuntime(ok.ctx, kit, () => {})
  assert.equal(runtime.status().compatible, true)
  assert.equal(runtime.status().reason, 'ok')

  const changed = makeContext({ definition: officialDefinition({ type: 'object', properties: { items: { type: 'array' } } }) })
  const changedStatus = createAskShadowRuntime(changed.ctx, kit, () => {}).status()
  assert.equal(changedStatus.compatible, false)
  assert.equal(changedStatus.reason, 'schema')

  const missing = makeContext({ definition: undefined })
  missing.ctx.tools.get = () => undefined
  missing.ctx.tools.definitions = () => []
  const missingStatus = createAskShadowRuntime(missing.ctx, kit, () => {}).status()
  assert.equal(missingStatus.compatible, false)
  assert.equal(missingStatus.reason, 'unavailable')

  const deferred = makeContext({ definition: { ...officialDefinition(), description: '【延迟】提问（完整参数用 tool_search）' } })
  const deferredStatus = createAskShadowRuntime(deferred.ctx, kit, () => {}).status()
  assert.equal(deferredStatus.compatible, false)
  assert.equal(deferredStatus.reason, 'deferred')
})

test('register:结构不匹配时拒绝注册(档位不写遮蔽)', () => {
  const changed = makeContext({ definition: officialDefinition({ type: 'object', properties: {} }) })
  const runtime = createAskShadowRuntime(changed.ctx, kit, () => {})
  assert.throws(() => runtime.register(changed.agent, -1), /已停用/)
  assert.equal(changed.shadow.registered.length, 0)
})

test('register:工具在本会话不可见时返回 null(没有可改写的对象,不抛错、不注册)', () => {
  // 档位隐藏:宿主 view 对受限名字读作不存在,definitions 里也没有它。
  const hidden = makeContext()
  hidden.ctx.tools.get = () => undefined
  hidden.ctx.tools.definitions = () => []
  const runtime = createAskShadowRuntime(hidden.ctx, kit, () => {})
  assert.equal(runtime.register(hidden.agent, 15), null)
  assert.equal(hidden.shadow.registered.length, 0)

  // 已被本档位注册成延迟占位:两份会在同一作用域撞名,调用方本来就该合并注册。
  const deferred = makeContext({ definition: { ...officialDefinition(), description: '【延迟】提问（完整参数用 tool_search）' } })
  const deferredRuntime = createAskShadowRuntime(deferred.ctx, kit, () => {})
  assert.equal(deferredRuntime.register(deferred.agent, -1), null)
  assert.equal(deferred.shadow.registered.length, 0)
})

test('关闭超时(-1):走 ask + wait.callId,返回答案批次', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const dispose = runtime.register(fake.agent, -1)
  assert.equal(fake.shadow.registered.length, 1)
  const shadow = fake.shadow.registered[0]

  assert.equal(shadow.name, 'ask_user_question')
  // parameters 始终来自官方定义:遮蔽只换 execute/output/description。
  assert.deepEqual(shadow.parameters.properties.questions, OFFICIAL_PARAMETERS.properties.questions)
  const value = await shadow.execute(
    { questions: [{ id: 'scope', question: '要哪个?', header: '范围', options: [{ label: 'A' }], multi_select: true }] },
    { agent: fake.agent, callId: 'call-1', signal: undefined },
  )
  assert.deepEqual(value, { answers: [{ id: 'scope', selected: ['A'] }] })
  assert.equal(fake.calls.ask.length, 1)
  assert.deepEqual(fake.calls.ask[0].wait, { callId: 'call-1' })
  assert.equal(fake.calls.ask[0].agent, fake.agent)
  assert.deepEqual(fake.calls.ask[0].questions[0].multiSelect, true)

  dispose()
  assert.equal(fake.shadow.disposed, 1)
})

test('按秒等待(N):走 askTimed,pending 结果原样回给模型', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 60)
  const shadow = fake.shadow.registered[0]
  const value = await shadow.execute(
    { questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: fake.agent, callId: 'call-2' },
  )
  assert.equal(fake.calls.askTimed.length, 1)
  assert.equal(fake.calls.askTimed[0].timeoutMs, 60_000)
  assert.equal(fake.calls.askTimed[0].callId, 'call-2')
  assert.equal(value.pending, true)
  assert.equal(value.callId, 'call-2')
  assert.match(value.message, /pending, not a skipped answer/)
})

test('按秒等待(N):窗口内回答 → 返回答案批次', async () => {
  const fake = makeContext({ questions: { askTimed: { answers: [{ id: 'scope', selected: ['B'], custom: '补充' }] } } })
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 30)
  const value = await fake.shadow.registered[0].execute(
    { questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: fake.agent, callId: 'call-3' },
  )
  assert.deepEqual(value, { answers: [{ id: 'scope', selected: ['B'], custom: '补充' }] })
})

test('auto 模式:超时按推荐项结算成答案批次(问题出队,不再是 pending)', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 30, true)
  const value = await fake.shadow.registered[0].execute(
    {
      questions: [
        // 模型按宿主约定把推荐项标 Recommended 并放在第二位:仍要按标注选,不按位置选。
        { id: 'scope', question: '要哪个?', options: [{ label: '全量' }, { label: '增量 (Recommended)' }] },
        // 没有标注就取第一项。
        { id: 'order', question: '先做哪个?', options: [{ label: '甲' }, { label: '乙' }] },
        // 没有候选选项:如实说明未作答,而不是假装用户选了。
        { id: 'note', question: '补充说明?' },
      ],
    },
    { agent: fake.agent, callId: 'call-auto' },
  )
  // 关键判据:返回 answers 批次而不是 pending。宿主投影只在 pending 时把调用记成「可回答」
  // (continued),答案批次会立刻 settle 掉——卡片消失、answer() 之后也答不了。
  assert.equal(value.pending, undefined)
  assert.deepEqual(value.answers.map((answer) => [answer.id, answer.selected]), [
    ['scope', ['增量 (Recommended)']],
    ['order', ['甲']],
    ['note', []],
  ])
  // 「这是自动采用的、不是用户回答」只能写在 custom 里(答案条目 schema 没有别的字段)。
  assert.ok(value.answers.every((answer) => answer.custom.startsWith(AUTO_ANSWER_MARKER)))
  assert.match(value.answers[0].custom, /not a user decision/)
  assert.match(value.answers[0].custom, /will not be answered later/)
  assert.match(value.answers[2].custom, /unanswered/)
})

test('auto 模式:等待窗口内用户已回答 → 仍返回真实答案(不覆盖用户的选择)', async () => {
  const fake = makeContext({ questions: { askTimed: { answers: [{ id: 'scope', selected: ['全量'] }] } } })
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 30, true)
  const value = await fake.shadow.registered[0].execute(
    { questions: [{ id: 'scope', question: '要哪个?', options: [{ label: '全量' }, { label: '增量 (Recommended)' }] }] },
    { agent: fake.agent, callId: 'call-auto-2' },
  )
  assert.deepEqual(value, { answers: [{ id: 'scope', selected: ['全量'] }] })
})

test('description:说法随超时模式走,模型才知道超时后还能不能回答', () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const pending = runtime.compose(officialDefinition(), 30)
  const auto = runtime.compose(officialDefinition(), 30, { autoAnswer: true })
  const forever = runtime.compose(officialDefinition(), -1, { autoAnswer: true })
  // pending:问题留在界面上仍可回答。
  assert.match(pending.description, /remain answerable/)
  assert.doesNotMatch(pending.description, /\[auto\]/)
  // auto:讲清推荐项判定与 [auto] 标记,并说明问题之后不再被回答。
  assert.match(auto.description, /\[auto\]/)
  assert.match(auto.description, /will not be answered later/)
  // 永不超时(-1):两种超时后的说法都不该出现。
  assert.doesNotMatch(forever.description, /\[auto\]|remain answerable/)
})

test('compose:延迟形态 = 【延迟】摘要 + 骨架参数,执行仍是改写', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const merged = runtime.compose(officialDefinition(), -1, { summary: '向用户提问' })
  assert.equal(merged.description, '【延迟】向用户提问（完整参数用 tool_search）')
  // 参数只留骨架:名称与类型在,说明文本没了,必填集合保留。
  const questions = merged.parameters.properties.questions
  assert.equal(questions.type, 'array')
  assert.equal(questions.description, undefined)
  assert.equal(questions.items.properties.id.description, undefined)
  assert.equal(questions.items.properties.multi_select.type, 'boolean')
  assert.deepEqual(merged.parameters.required, ['questions'])
  // 输出是改写的两种形态,执行走 ask + wait.callId(与工具已注入的档位同一份实现)。
  assert.equal(merged.output.schema.oneOf.length, 2)
  const value = await merged.execute(
    { questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: fake.agent, callId: 'call-9' },
  )
  assert.deepEqual(value, { answers: [{ id: 'scope', selected: ['A'] }] })
  assert.deepEqual(fake.calls.ask[0].wait, { callId: 'call-9' })
  // compose 只组装,不注册。
  assert.equal(fake.shadow.registered.length, 0)
})

test('compose:延迟形态按秒等待,到点返回 pending', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const merged = runtime.compose(officialDefinition(), 20, { summary: '提问' })
  const value = await merged.execute(
    { questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: fake.agent, callId: 'call-10' },
  )
  assert.equal(fake.calls.askTimed[0].timeoutMs, 20_000)
  assert.equal(value.pending, true)
})

test('compose:结构不符或没有 userQuestions 时抛错(调用方降级成纯占位)', () => {
  const changed = makeContext({ definition: officialDefinition({ type: 'object', properties: {} }) })
  const runtime = createAskShadowRuntime(changed.ctx, kit, () => {})
  assert.throws(
    () => runtime.compose(officialDefinition({ type: 'object', properties: {} }), -1, { summary: 'x' }),
    /已停用/,
  )

  const noService = makeContext()
  noService.ctx.get = () => undefined
  const bare = createAskShadowRuntime(noService.ctx, kit, () => {})
  assert.throws(() => bare.compose(officialDefinition(), -1), /userQuestions/)
})

test('compose:输出 schema 必须是注册表方言(required 只能是父节点数组)', () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const schema = runtime.compose(officialDefinition(), -1, { summary: 'x' }).output.schema
  assert.equal(schema.oneOf.length, 2)

  // 属性节点上的 required 布尔会被宿主 tools.register 直接拒掉,整个定义连同占位一起消失;
  // 共享镜像(`tests/host-schema.mjs`)照抄宿主的方言,这里直接用它兜底。
  assertHostOutputSchema(schema, 'compose output')

  // 两个分支的必填集合都写在对象上。
  assert.deepEqual(schema.oneOf[0].required, ['answers'])
  assert.deepEqual(schema.oneOf[1].required.slice().sort(), ['callId', 'message', 'pending'])
  assert.deepEqual(schema.oneOf[0].properties.answers.items.required, ['id', 'selected'])
})

test('组装出的定义声明 timeout(可选,integer),输出仍是两支注册表方言', () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 60)
  assert.equal(fake.shadow.registered.length, 1)
  const shadow = fake.shadow.registered[0]

  // 声明层 = 官方参数 + timeout:宿主按 timeout 是否存在判定该会话的 ask 是 timed,
  // 不声明就不会进「可回答」投影(N 秒分支返回 pending 后用户侧没有卡片)。
  const timeout = shadow.parameters.properties[TIMED_WAIT_PARAMETER]
  assert.equal(timeout.type, 'integer')
  assert.equal(typeof timeout.description, 'string')
  // timeout 是可选参数,且必填必须是父对象的数组(属性级 required 布尔不是注册表方言)。
  assert.deepEqual(shadow.parameters.required, ['questions'])
  assert.equal(timeout.required, undefined)
  // 官方参数结构一处不动。
  assert.deepEqual(shadow.parameters.properties.questions, OFFICIAL_PARAMETERS.properties.questions)

  // 输出仍是「答案批次 / pending」两支,字段与宿主 timed 定义一致,过宿主的方言门禁。
  const schema = shadow.output.schema
  assert.equal(schema.oneOf.length, 2)
  assertHostOutputSchema(schema, 'shadow output')
  assert.deepEqual(Object.keys(schema.oneOf[0].properties).sort(), ['answers'])
  assert.deepEqual(Object.keys(schema.oneOf[1].properties).sort(), ['callId', 'message', 'pending'])
  assert.deepEqual(schema.oneOf[1].properties.pending.enum, [true])
})

test('官方定义已是 timed(参数带 timeout):结构校验通过,组装不重复声明', () => {
  const fake = makeContext({ definition: officialDefinition(timedParameters()) })
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  assert.equal(runtime.status().reason, 'ok')
  assert.equal(runtime.status().compatible, true)

  // 同一条 compose:官方自己的说明原样保留,不被我们的说明覆盖、也不再加第二条。
  runtime.register(fake.agent, 30)
  assert.equal(fake.shadow.registered.length, 1)
  const declared = fake.shadow.registered[0]
  const timeout = declared.parameters.properties[TIMED_WAIT_PARAMETER]
  assert.equal(timeout.type, 'integer')
  assert.equal(timeout.description, TIMED_OFFICIAL_DESCRIPTION)
  assert.deepEqual(declared.parameters.required, ['questions'])
})

test('结构真变了(两种基线都不匹配)→ 判 schema 并说明两种基线', () => {
  // 官方参数多了一个基线里没有的必填属性。
  const extraRequired = structuredClone(OFFICIAL_PARAMETERS)
  extraRequired.properties.detail = { type: 'string' }
  extraRequired.required.push('detail')
  const changed = createAskShadowRuntime(
    makeContext({ definition: officialDefinition(extraRequired) }).ctx,
    kit,
    () => {},
  ).status()
  assert.equal(changed.compatible, false)
  assert.equal(changed.reason, 'schema')
  assert.match(changed.message, /legacy \/ timed/)

  // timed 的 timeout 是可选参数:上游把它写成必填同样属于结构变化。
  const requiredTimeout = timedParameters()
  requiredTimeout.required.push(TIMED_WAIT_PARAMETER)
  const requiredState = createAskShadowRuntime(
    makeContext({ definition: officialDefinition(requiredTimeout) }).ctx,
    kit,
    () => {},
  ).status()
  assert.equal(requiredState.reason, 'schema')
})

test('compose:延迟形态仍声明 timeout(骨架带类型),输出仍是两支', () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  const merged = runtime.compose(officialDefinition(), 20, { summary: '向用户提问' })
  assert.match(merged.description, /^【延迟】/)
  // 延迟档位同样要这条声明:否则超时返回 pending 后用户侧照样没有可回答的卡片。
  const timeout = merged.parameters.properties[TIMED_WAIT_PARAMETER]
  assert.equal(timeout.type, 'integer')
  // 占位形态剥说明文本、只留类型(类型是调用契约的一部分,不能省)。
  assert.equal(timeout.description, undefined)
  assert.deepEqual(merged.parameters.required, ['questions'])
  assert.equal(merged.output.schema.oneOf.length, 2)
  assertHostOutputSchema(merged.output.schema, 'deferred output')
})

test('timeout 声明只给宿主投影用:execute 不读 args.timeout,等待仍按档位配置', async () => {
  const fake = makeContext()
  const runtime = createAskShadowRuntime(fake.ctx, kit, () => {})
  runtime.register(fake.agent, 30)
  const value = await fake.shadow.registered[0].execute(
    // 模型即使填了 timeout 也不生效:用户配的等待不该被模型改写。
    { [TIMED_WAIT_PARAMETER]: 1, questions: [{ id: 'scope', question: '要哪个?' }] },
    { agent: fake.agent, callId: 'call-11' },
  )
  assert.equal(fake.calls.askTimed.length, 1)
  assert.equal(fake.calls.askTimed[0].timeoutMs, 30_000)
  assert.equal(fake.calls.askTimed[0].request.timeout, undefined)
  assert.equal(value.pending, true)
})
