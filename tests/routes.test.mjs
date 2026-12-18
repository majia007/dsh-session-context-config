/**
 * /api/state 快照里的「自动发现」数据:
 * - sections/contexts 来自一次干跑装配,变量已渲染、空段被过滤、空上下文保留;
 * - channels 取已知两条通道的最新正文;
 * - observedChannels 从会话历史聚合所有 user 消息来源(第三方 kind 也在内)。
 *
 * 不经过 HTTP:直接调 createRoutes().snapshot(),验证的是面板真正消费的形状。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createInjectedMessages } from '../src/host/injected.ts'
import { createRoutes } from '../src/host/routes.ts'
import { defaultState, workspaceKey } from '../src/host/state.ts'

const MESSAGES = [
  { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '人类输入' }] },
  { role: 'user', source: { kind: 'user-approval' }, content: [{ type: 'text', text: '审批回执' }] },
  { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: '工作区指令正文' }] },
  { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Time sampled: 2026-11-12' }] },
  { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '- demo: 示例技能' }] },
  { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '- demo: 示例技能（更新）' }] },
  { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '模型回复' }] },
]

function harness({ extraSchemas = [], extraAgents = [], exclusive = null, appliedPlan = null, sessionProfile = 'full', definitionsForPlan = null, originalsFor = null } = {}) {
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: { cwd: 'D:/work/a' }, deriveMessages: () => MESSAGES },
    ctx: null,
  }
  const allAgents = [agent, ...extraAgents]
  const state = defaultState()
  state.profiles = state.profiles.map((profile) => ({ ...profile }))
  state.sessions = { s1: sessionProfile }
  const ctx = {
    agents: {
      list: () => allAgents,
      roots: () => allAgents,
      turnBoundaryOf: () => ({ lastTurn: 1 }),
    },
    tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
    systemPrompt: {
      assemble: async (input) => {
        assert.equal(input.sccFullSections, true, '面板目录必须走 sccFullSections 旁路')
        const contexts = [
          { name: 'subagent:identity', text: 'You are the root agent.' },
          { name: 'tool:subagent:depth', text: '' },
          { name: 'third-party:context', text: '第三方上下文正文' },
        ]
        // 不传 scope = 全开基线:被档位关掉的段只在基线里有原文(真实宿主里空影子把
        // 实际装配的这一段遮成了空串)。identity 的基线文本故意不同,用来证明实际优先。
        if (input.scope === undefined) {
          return {
            sections: [
              { name: 'harness:identity', text: 'identity-baseline' },
              { name: 'deployment:persona-prefix', text: 'Model {{model}}.' },
              { name: 'tool:pwsh', text: 'pwsh guidance' },
              { name: 'third-party:probe', text: '第三方段正文' },
              { name: 'closed:section', text: '关闭段原文' },
            ],
            contexts,
            variables: { model: 'deepseek-v4' },
          }
        }
        return {
          sections: [
            { name: 'harness:identity', text: 'identity' },
            { name: 'deployment:persona-prefix', text: 'Model {{model}}.' },
            { name: 'tool:pwsh', text: 'pwsh guidance' },
            { name: 'third-party:probe', text: '第三方段正文' },
            { name: 'empty:section', text: '' },
          ],
          contexts,
          variables: { model: 'deepseek-v4' },
        }
      },
    },
    get: () => undefined,
  }
  const kit = {
    isRootAgent: (value) => (value?.session?.header?.origin ?? null) !== 'subagent',
    sessionOf: (value) => value?.session ?? null,
    sessionIdOf: (value) => value?.sessionId ?? value?.session?.id ?? 's1',
    cwdOf: (value) => value?.session?.header?.cwd ?? null,
    isBlank: () => false,
    visibleSchemas: () => [
      // 干跑清单与运行时同一条延迟判据:定义要够「大」(参数带说明)才会被判成延迟。
      {
        name: 'read',
        description: '读取文件。第二句不该进摘要。',
        parameters: { type: 'object', properties: { path: { type: 'string', description: '绝对路径；延迟占位会剥掉这段说明，所以占位一定更小。' } } },
      },
      {
        name: 'mcp__srv__call',
        description: '调用远端工具。边界与路由提示不进占位。',
        parameters: { type: 'object', properties: { target: { type: 'string', description: '远端工具名；延迟占位会剥掉这段说明，所以占位一定更小。' } } },
      },
      // tool_search 是自动注入的基础设施,干跑清单不列它。
      { name: 'tool_search' },
      ...extraSchemas,
    ],
    definitionsOf: () => [],
    agentFor: (id) => allAgents.find((candidate) => (candidate.sessionId ?? null) === id) ?? null,
  }
  const applyCalls = []
  const profiles = {
    applied: new Map([['s1', { profileId: sessionProfile, ...appliedPlan === null ? {} : { plan: appliedPlan } }]]),
    loadedNamesOf: () => new Set(),
    profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
    applyTo: async (target, profileId) => {
      applyCalls.push({ target, profileId })
    },
    // 独占提示词的探测缓存(可选):不给时走「旧运行时/没探测过」的降级路径。
    ...exclusive === null
      ? {}
      : { exclusiveOf: () => exclusive, rememberExclusive: () => {} },
    // 档位计划的输入(完整工具表)。不给时走「旧运行时」降级路径:预览只能看到 visibleSchemas。
    ...definitionsForPlan === null ? {} : { definitionsForPlan },
    ...originalsFor === null ? {} : { originalsFor },
  }
  const injected = createInjectedMessages()
  // 进程内观察到的、已被通道开关过滤掉的消息也要出现在清单里;按档位分桶。
  injected.observe([{ role: 'user', source: { kind: 'filtered-kind' }, content: [{ type: 'text', text: '被过滤的正文' }] }], 'full')
  const diagnostics = []
  const routes = createRoutes({
    ctx,
    store: { state, persistNow: () => {}, persistSoon: () => {} },
    kit,
    profiles,
    sources: { report: () => ({}), resolve: () => undefined, resolveMany: async () => {} },
    translations: {},
    injected,
    note: (source, error) => diagnostics.push({ source, error: String(error) }),
    diagnostics,
  })
  return { routes, diagnostics, agent, state, profiles, applyCalls }
}

/** 直接调 /api/session 的 GET:假 request/response,走回环 Host 的信任栅栏。 */
async function sessionStatus(routes, id) {
  const request = {
    method: 'GET',
    url: `http://127.0.0.1:29697/session-context-config/api/session?id=${encodeURIComponent(id)}`,
    headers: { host: '127.0.0.1:29697' },
  }
  const response = {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status
    },
    end(body) {
      this.body = String(body ?? '')
    },
  }
  await routes.handleSession(request, response)
  return { status: response.status, body: JSON.parse(response.body) }
}

/** 直接调 /api/session 的 POST:假 request/response,走回环 Host 的信任栅栏。 */
async function sessionSwitch(routes, payload) {
  const request = {
    method: 'POST',
    url: 'http://127.0.0.1:29697/session-context-config/api/session',
    headers: { host: '127.0.0.1:29697', 'content-type': 'application/json' },
    handlers: new Map(),
    on(event, listener) {
      const list = this.handlers.get(event) ?? []
      list.push(listener)
      this.handlers.set(event, list)
    },
  }
  const response = {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = String(body ?? '') },
  }
  const pending = routes.handleSession(request, response)
  const body = Buffer.from(JSON.stringify(payload))
  for (const listener of request.handlers.get('data') ?? []) listener(body)
  for (const listener of request.handlers.get('end') ?? []) listener()
  await pending
  return { status: response.status, body: JSON.parse(response.body) }
}

test('snapshot:内置预设来自当前插件版本,不是已安装档位', async () => {
  const { routes } = harness()
  const snapshot = await routes.snapshot()
  assert.deepEqual(snapshot.defaults.map((profile) => profile.id), ['full', 'standard', 'balanced', 'lite', 'zen', 'chat'])
  // 新建下拉复制的是这份模板,已安装 profiles 是另一条线。
  assert.equal(snapshot.defaults.some((profile) => profile.prompt?.prefix?.override === true), true)
})

test('snapshot:段目录渲染模板、过滤空段，配套段带 companion 标记', async () => {
  const { routes, diagnostics } = harness()
  const snapshot = await routes.snapshot()
  // 空文本段不进目录;配套段(tool:*)例外——它要列出来,但带 companion 标记,
  // 面板渲染成只读行 + 绑定明细(不可单独配置,是否注入看绑定工具的终态)。
  assert.deepEqual(snapshot.sections.map((entry) => [entry.name, entry.text, entry.companion === true]), [
    ['harness:identity', 'identity', false],
    ['deployment:persona-prefix', 'Model deepseek-v4.', false],
    ['tool:pwsh', 'pwsh guidance', true],
    ['third-party:probe', '第三方段正文', false],
    ['closed:section', '关闭段原文', false],
  ])
  assert.deepEqual(diagnostics, [])
})

test('snapshot:全开基线补回被关闭段的原文(关闭项也能报体量)', async () => {
  const { routes } = harness()
  const snapshot = await routes.snapshot()
  const closed = snapshot.sections.find((entry) => entry.name === 'closed:section')
  // 实际装配里没有这一段(被关掉),体量仍要能算 —— 这是面板给关闭项报 token 的依据。
  assert.equal(closed?.chars, '关闭段原文'.length)
  assert.equal(closed?.text, '关闭段原文')
  // 两边都有的段取实际装配的正文(才是当前注入的内容),不吃基线的旧文本。
  assert.equal(snapshot.sections.find((entry) => entry.name === 'harness:identity')?.text, 'identity')
})

test('snapshot:上下文目录保留空文本(供面板显示当前未出现)', async () => {
  const { routes } = harness()
  const snapshot = await routes.snapshot()
  assert.deepEqual(snapshot.contexts.map((entry) => [entry.name, entry.chars, entry.text]), [
    ['subagent:identity', 'You are the root agent.'.length, 'You are the root agent.'],
    ['tool:subagent:depth', 0, ''],
    ['third-party:context', '第三方上下文正文'.length, '第三方上下文正文'],
  ])
})

test('snapshot:已知通道取最新正文,冷门 kind 进自动清单且计数不重复', async () => {
  const { routes } = harness()
  const snapshot = await routes.snapshot()
  const channels = snapshot.channelsByProfile.full
  assert.deepEqual(Object.keys(channels).sort(), ['timeContext', 'workspaceInstructions'])
  assert.equal(channels.workspaceInstructions.text, '工作区指令正文')
  assert.equal(channels.timeContext.text, 'Time sampled: 2026-11-12')
  const observed = new Map(snapshot.observedChannelsByProfile.full.map((entry) => [entry.kind, entry]))
  assert.deepEqual([...observed.keys()].sort(), ['agent-instructions', 'filtered-kind', 'skill-catalog', 'time-context'])
  assert.equal(observed.get('skill-catalog').count, 2)
  assert.equal(observed.get('skill-catalog').text, '- demo: 示例技能（更新）')
  assert.equal(observed.get('filtered-kind').text, '被过滤的正文')
  assert.equal(observed.has('user'), false)
  assert.equal(observed.has('user-approval'), false)
})

test('snapshot:第二次读取不会把同一批历史消息的计数翻倍', async () => {
  const { routes } = harness()
  await routes.snapshot()
  const snapshot = await routes.snapshot()
  const observed = new Map(snapshot.observedChannelsByProfile.full.map((entry) => [entry.kind, entry]))
  assert.equal(observed.get('skill-catalog').count, 2)
  assert.equal(observed.get('agent-instructions').count, 1)
})

test('snapshot:其他注入消息按档位分组,不混入并行会话', async () => {
  const makeAgent = (id, kind) => ({
    id,
    sessionId: id,
    session: {
      id,
      header: {},
      deriveMessages: () => [
        { role: 'user', source: { kind }, content: [{ type: 'text', text: `${kind} 正文` }] },
      ],
    },
    ctx: null,
  })
  const first = makeAgent('a', 'alpha-kind')
  const second = makeAgent('b', 'beta-kind')
  const state = defaultState()
  state.profiles = state.profiles.map((profile) => ({ ...profile }))
  state.sessions = { a: 'full', b: 'standard' }
  const routes = createRoutes({
    ctx: {
      agents: { list: () => [first, second], roots: () => [first, second], turnBoundaryOf: () => ({ lastTurn: 1 }) },
      tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
      systemPrompt: { assemble: async () => ({ sections: [], contexts: [], variables: {} }) },
      get: () => undefined,
    },
    store: { state, persistNow: () => {}, persistSoon: () => {} },
    kit: {
      isRootAgent: value => value?.session?.header?.origin !== 'subagent',
      sessionOf: (value) => value?.session ?? null,
      cwdOf: (value) => value?.session?.header?.cwd ?? null,
      sessionIdOf: (value) => value?.sessionId ?? null,
      isBlank: () => true,
      visibleSchemas: () => [],
      definitionsOf: () => [],
      agentFor: () => first,
    },
    profiles: { applied: new Map(), loadedNamesOf: () => new Set(), profileById: () => null },
    sources: { report: () => ({}), resolve: () => undefined, resolveMany: async () => {} },
    translations: {},
    injected: createInjectedMessages(),
    note: () => {},
    diagnostics: [],
  })
  const snapshot = await routes.snapshot()
  assert.deepEqual(Object.keys(snapshot.observedChannelsByProfile).sort(), ['full', 'standard'])
  assert.deepEqual(snapshot.observedChannelsByProfile.full.map((entry) => entry.kind), ['alpha-kind'])
  assert.deepEqual(snapshot.observedChannelsByProfile.standard.map((entry) => entry.kind), ['beta-kind'])
})

test('snapshot:多个根会话的段/上下文取并集,空影子不覆盖另一档位的正文', async () => {
  const makeAgent = (id) => ({ id, sessionId: id, session: { id, header: {}, deriveMessages: () => [] }, ctx: null })
  const first = makeAgent('a')
  const second = makeAgent('b')
  const emptyState = defaultState()
  const routes = createRoutes({
    ctx: {
      agents: { list: () => [first, second], roots: () => [first, second], turnBoundaryOf: () => ({ lastTurn: 1 }) },
      tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
      systemPrompt: {
        assemble: async ({ agent }) => agent === first
          ? {
              sections: [{ name: 'tool:pwsh', text: '' }, { name: 'deployment:persona-prefix', text: '' }],
              contexts: [{ name: 'subagent:identity', text: '' }],
              variables: {},
            }
          : {
              sections: [{ name: 'tool:pwsh', text: 'pwsh guidance' }, { name: 'third-party:only-b', text: 'B 档位独有' }],
              contexts: [{ name: 'subagent:identity', text: 'You are the root agent.' }],
              variables: {},
            },
      },
      get: () => undefined,
    },
    store: { state: emptyState, persistNow: () => {}, persistSoon: () => {} },
    kit: {
      isRootAgent: () => true,
      sessionOf: (value) => value?.session ?? null,
      cwdOf: (value) => value?.session?.header?.cwd ?? null,
      sessionIdOf: (value) => value?.sessionId ?? null,
      isBlank: () => true,
      visibleSchemas: () => [],
      definitionsOf: () => [],
      agentFor: () => first,
    },
    profiles: { applied: new Map(), loadedNamesOf: () => new Set(), profileById: () => null },
    sources: { report: () => ({}), resolve: () => undefined, resolveMany: async () => {} },
    translations: {},
    injected: createInjectedMessages(),
    note: () => {},
    diagnostics: [],
  })
  const snapshot = await routes.snapshot()
  // 空影子(第一个会话的 tool:pwsh / identity)被第二个会话的正文覆盖;
  // 只在第二个会话出现的段也进清单,顺序按首次出现。配套段(tool:pwsh)照常列出。
  assert.deepEqual(snapshot.sections.map((entry) => [entry.name, entry.text]), [
    ['tool:pwsh', 'pwsh guidance'],
    ['third-party:only-b', 'B 档位独有'],
  ])
  assert.deepEqual(snapshot.contexts.map((entry) => [entry.name, entry.text]), [
    ['subagent:identity', 'You are the root agent.'],
  ])
})

test('preview:tool_search 不进档位作用面,清单与 total 都不列它', () => {
  const { routes, agent } = harness()
  // full 档位 other 组是 defer;按 effectiveState 原样分类会把 tool_search 记成延迟,
  // 与 planFor 的自动注入(完整可见)矛盾。
  const preview = routes.previewFor(agent, 'full')
  assert.equal(preview.total, 2)
  assert.deepEqual(preview.deferred, ['mcp__srv__call'])
  assert.deepEqual(preview.visible, ['read'])
  assert.equal(preview.hidden.includes('tool_search'), false)
})

test('preview:按完整工具表算 hidden,不被本插件自己的 restrict 过滤', () => {
  // 干跑要回答「这个档位会关掉哪些工具」;宿主 getAll 已经按 restrict 裁过,
  // 拿它当输入会把 hidden 永远算成空、total 只剩当前可见的那几个。
  const universe = [
    { name: 'read', description: '读取文件。', parameters: { type: 'object', properties: {} } },
    { name: 'pwsh', description: '跑命令。', parameters: { type: 'object', properties: {} } },
  ]
  const { routes, agent } = harness({ definitionsForPlan: () => universe })
  const preview = routes.previewFor(agent, 'chat')
  assert.equal(preview.total, 2)
  assert.deepEqual(preview.hidden.sort(), ['pwsh', 'read'])
})

test('preview:当前已延迟的工具(占位定义)仍归入 deferred,不误判成直接可见', () => {
  const placeholder = {
    name: 'mcp__srv__call',
    description: '【延迟】调用远端工具。（完整参数用 tool_search）',
    parameters: { type: 'object', properties: { target: { type: 'string' } } },
  }
  const original = {
    name: 'mcp__srv__call',
    description: '调用远端工具。边界与路由提示不进占位。',
    parameters: { type: 'object', properties: { target: { type: 'string', description: '远端工具名；延迟占位会剥掉这段说明，所以占位一定更小。' } } },
  }
  // 有 originalsFor:拿真定义重算 worthDeferring。
  const withOriginals = harness({
    definitionsForPlan: () => [placeholder],
    originalsFor: () => new Map([['mcp__srv__call', original]]),
  })
  assert.deepEqual(withOriginals.routes.previewFor(withOriginals.agent, 'full').deferred, ['mcp__srv__call'])
  // 退化桩没有 originalsFor:识别出占位标记后直接保持 deferred,不拿占位重算。
  const withoutOriginals = harness({ definitionsForPlan: () => [placeholder] })
  assert.deepEqual(withoutOriginals.routes.previewFor(withoutOriginals.agent, 'full').deferred, ['mcp__srv__call'])
})

test('session 状态:被 restrict 挡掉的工具也补一行「关闭」', async () => {
  // 宿主 getAll 按 restrict 过滤,被隐藏的工具根本不在 visibleSchemas 里;
  // 不按 plan.hidden 补行的话,弹层只能报「关闭 0」(真机:Chat 档位报「开启 31 · 关闭 0」)。
  const { routes } = harness({
    appliedPlan: { hidden: ['pwsh', 'tool_search'], deferred: new Map(), originals: new Map() },
  })
  const { body } = await sessionStatus(routes, 's1')
  const states = new Map(body.tools.map((tool) => [tool.name, tool.state]))
  assert.equal(states.get('pwsh'), 'off')
  assert.equal(states.get('read'), 'on')
  // tool_search 由 planFor 自动管理,补行时也不能列。
  assert.equal(states.has('tool_search'), false)
})

test('session 状态:未套用档位的会话不回落 lastUsedId', async () => {
  const { routes, state, profiles } = harness()
  const applied = await sessionStatus(routes, 's1')
  assert.equal(applied.status, 200)
  assert.equal(applied.body.profileId, 'full')
  assert.equal(applied.body.applied, true)

  // 模拟宿主 fork:没有会话记录、也没有 applied 条目(插件装载前就在跑)。
  delete state.sessions.s1
  profiles.applied.delete('s1')
  const untouched = await sessionStatus(routes, 's1')
  assert.equal(untouched.body.profileId, null, '不能把 lastUsedId 冒充成本会话的档位')
  assert.equal(untouched.body.applied, false)
  // 未套用时一个工具都不处在隐藏/延迟态(否则就是拿别的会话的 plan 在汇报)。
  assert.deepEqual(untouched.body.tools.map((tool) => tool.state), ['on', 'on'])
})

test('snapshot:live 用 applied 区分「套了档位」与「只是有记录」', async () => {
  const { routes, profiles } = harness()
  const applied = (await routes.snapshot()).live[0]
  assert.equal(applied.profileId, 'full')
  assert.equal(applied.applied, true)

  profiles.applied.delete('s1')
  const recordedOnly = (await routes.snapshot()).live[0]
  assert.equal(recordedOnly.profileId, 'full', '记录仍在:它说明用户选过什么')
  assert.equal(recordedOnly.applied, false, '没有 applied 条目 = 实际上没套')
})

test('切换档位按会话工作区记住默认档位', async () => {
  const { routes, state } = harness()
  const request = {
    method: 'POST',
    url: 'http://127.0.0.1:29697/session-context-config/api/session',
    headers: { host: '127.0.0.1:29697', 'content-type': 'application/json' },
    handlers: new Map(),
    on(event, listener) {
      const list = this.handlers.get(event) ?? []
      list.push(listener)
      this.handlers.set(event, list)
    },
  }
  const response = {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = String(body ?? '') },
  }
  const pending = routes.handleSession(request, response)
  const body = Buffer.from(JSON.stringify({ sessionId: 's1', profileId: 'standard' }))
  for (const listener of request.handlers.get('data') ?? []) listener(body)
  for (const listener of request.handlers.get('end') ?? []) listener()
  await pending
  assert.equal(response.status, 200)
  // 该会话所在工作区(cwd)的默认档位被记住;全局 lastUsedId 只作无 cwd 时的兜底。
  assert.equal(state.lastUsedByWorkspace[workspaceKey('D:/work/a')], 'standard')
  assert.equal(state.lastUsedId, 'standard')
  assert.equal(state.sessions.s1, 'standard')
})

test('session 状态与干跑预览:宿主保留名标 readonly,状态恒为开启', async () => {
  const runCode = { name: 'run_code', description: 'PTC 程序入口。', parameters: { type: 'object', properties: {} } }
  // applied 的 plan 里故意把 run_code 记成延迟:Host 必须按保留名覆盖成「开启」——
  // 否则面板会显示「延迟」而它实际一直按完整定义注入(planFor 根本不延迟保留名)。
  const { routes, agent } = harness({
    extraSchemas: [runCode],
    appliedPlan: { hidden: [], deferred: new Map([['run_code', 'PTC 程序入口']]), originals: new Map() },
  })
  const status = await sessionStatus(routes, 's1')
  const entry = status.body.tools.find((tool) => tool.name === 'run_code')
  assert.equal(entry?.readonly, true)
  assert.equal(entry?.state, 'on')

  const preview = routes.previewFor(agent, 'full')
  // 完整档位把 other 组设为延迟:普通工具进延迟,保留名单列只读清单、仍在可见面里。
  assert.deepEqual(preview.readonly, ['run_code'])
  assert.equal(preview.deferred.includes('run_code'), false)
  assert.equal(preview.visible.includes('run_code'), true)
})

test('snapshot:独占系统提示词的会话单独标记,已接管与未接管分开报', async () => {
  const exclusive = { name: 'deployment:persona-prefix', text: '预设独占人设', interpolate: true, order: 0 }
  // full 档位没动人设 → 独占仍生效:面板据此提示「段开关在这个会话里没有对象」。
  const blocked = (await harness({ exclusive }).routes.snapshot()).live[0]
  assert.deepEqual(blocked.exclusive, { section: 'deployment:persona-prefix', takeover: false })
  // Lite 覆盖了人设 → 已接管,独占语义消失(原本被压制的段会全部回来)。
  const taken = (await harness({ exclusive, sessionProfile: 'lite' }).routes.snapshot()).live[0]
  assert.deepEqual(taken.exclusive, { section: 'deployment:persona-prefix', takeover: true })
  // 普通预设:没有独占段,不报(旧 Host 没有该字段时面板同样按「没有」处理)。
  assert.equal((await harness().routes.snapshot()).live[0].exclusive, null)
})

test('session 切换:live 非根子代理会话拒绝直接切换,不写 sessions/lastUsed;冷会话保持旧行为', async () => {
  const sub = {
    id: 'sub-1',
    sessionId: 'sub-1',
    session: { id: 'sub-1', header: { origin: 'subagent', parentSession: 's1' }, deriveMessages: () => [] },
    ctx: null,
  }
  const { routes, state, applyCalls } = harness({ extraAgents: [sub] })
  const rejected = await sessionSwitch(routes, { sessionId: 'sub-1', profileId: 'standard' })
  assert.equal(rejected.status, 400)
  assert.deepEqual(rejected.body, { ok: false, error: '子代理会话的档位由显式指派决定，不能直接切换' })
  assert.equal('sub-1' in state.sessions, false, '拒绝时不得写 sessions 记录')
  assert.equal(state.lastUsedId, 'none', '拒绝时不得写 lastUsedId')
  assert.deepEqual(state.lastUsedByWorkspace, {})
  assert.equal(applyCalls.length, 0, '拒绝时不得调用 applyTo')

  // 没有 live Agent 的会话(例如已结束的子代理会话)保持旧行为:允许切换并记录。
  const cold = await sessionSwitch(routes, { sessionId: 'cold-1', profileId: 'standard' })
  assert.equal(cold.status, 200)
  assert.equal(state.sessions['cold-1'], 'standard')
  assert.equal(state.lastUsedId, 'standard')
})

test('snapshot:live 列表仍只列根会话,显式指派的子代理不进根面板', async () => {
  const sub = {
    id: 'sub-1',
    sessionId: 'sub-1',
    session: { id: 'sub-1', header: { origin: 'subagent', parentSession: 's1' }, deriveMessages: () => [] },
    ctx: null,
  }
  const { routes } = harness({ extraAgents: [sub] })
  const snapshot = await routes.snapshot()
  assert.deepEqual(snapshot.live.map((entry) => entry.sessionId), ['s1'])
})

test('子代理历史：保留最后一轮工具状态，恢复时优先 live，离线只读且不反推旧会话', async t => {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'scc-history-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const { routes, agent, profiles } = harness()
  routes.captureChild(agent)
  assert.deepEqual(readdirSync(home), [])
  agent.session.header.origin = 'subagent'
  const entry = profiles.applied.get('s1')
  entry.inherited = { effective: { name: '当时的名称' } }
  entry.plan = { hidden: ['pwsh'], deferred: new Map([['read', '摘要']]) }
  const live = (await sessionStatus(routes, 's1')).body
  routes.captureChild(agent)
  const dir = join(home, 'session-context-config-history')
  const raw = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')
  assert.ok(!raw.includes('摘要') && !raw.includes('人类输入') && !raw.includes('绝对路径'))
  const cold = harness()
  cold.agent.sessionId = 'other'
  const saved = (await sessionStatus(cold.routes, 's1')).body
  assert.equal(saved.archived, true)
  assert.equal(saved.inherited, true)
  assert.equal(saved.profileName, '当时的名称')
  assert.ok(saved.capturedAt > 0)
  assert.deepEqual(saved.tools, live.tools)
  assert.equal(saved.tools.find(tool => tool.name === 'pwsh').state, 'off')
  assert.equal(saved.tools.find(tool => tool.name === 'read').state, 'defer')
  assert.equal((await sessionSwitch(cold.routes, { sessionId: 's1', profileId: 'full' })).status, 409)
  assert.equal((await sessionStatus(cold.routes, 'older')).body.unavailable, true)
  profiles.applied.clear()
  assert.equal((await sessionStatus(routes, 's1')).body.applied, false)
  routes.captureChild(agent)
  assert.equal(readdirSync(dir).length, 1)
  assert.equal((await sessionStatus(cold.routes, 's1')).body.applied, false)
})
