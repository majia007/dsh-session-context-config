/**
 * createRoutes 契约回归：snapshot / previewFor / handleSession GET & POST。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const DEFAULT_SCHEMAS = [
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
  { name: 'tool_search' },
]

function makeAgent(id, { header = {}, messages = [] } = {}) {
  return { id, sessionId: id, session: { id, header, deriveMessages: () => messages }, ctx: null }
}

function harness({
  agents,
  sessions,
  extraSchemas = [],
  extraAgents = [],
  exclusive = null,
  appliedPlan = null,
  sessionProfile = 'full',
  definitionsForPlan = null,
  originalsFor = null,
  assemble,
  seedFiltered = true,
} = {}) {
  const defaultAgent = makeAgent('s1', { header: { cwd: 'D:/work/a' }, messages: MESSAGES })
  const allAgents = agents ?? [defaultAgent, ...extraAgents]
  const state = defaultState()
  state.profiles = state.profiles.map((profile) => ({ ...profile }))
  state.sessions = sessions ?? { s1: sessionProfile }

  const defaultAssemble = async (input) => {
    assert.equal(input.sccFullSections, true, '面板目录必须走 sccFullSections 旁路')
    const contexts = [
      { name: 'subagent:identity', text: 'You are the root agent.' },
      { name: 'tool:subagent:depth', text: '' },
      { name: 'third-party:context', text: '第三方上下文正文' },
    ]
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
  }

  const ctx = {
    agents: { list: () => allAgents, turnBoundaryOf: () => ({ lastTurn: 1 }) },
    tools: { register: () => () => {}, getAll: () => [] },
    systemPrompt: { assemble: assemble ?? defaultAssemble },
    get: () => undefined,
  }
  const kit = {
    isRootAgent: (value) => (value?.session?.header?.origin ?? null) !== 'subagent',
    sessionOf: (value) => value?.session ?? null,
    sessionIdOf: (value) => value?.sessionId ?? value?.session?.id ?? null,
    cwdOf: (value) => value?.session?.header?.cwd ?? null,
    isBlank: () => false,
    visibleSchemas: () => [...DEFAULT_SCHEMAS, ...extraSchemas],
    definitionsOf: () => [],
    agentFor: (id) => allAgents.find((candidate) => (candidate.sessionId ?? null) === id) ?? null,
  }
  const applyCalls = []
  const profiles = {
    applied: new Map([['s1', { profileId: sessionProfile, ...(appliedPlan === null ? {} : { plan: appliedPlan }) }]]),
    loadedNamesOf: () => new Set(),
    profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
    applyTo: async (target, profileId) => { applyCalls.push({ target, profileId }) },
    ...(exclusive === null ? {} : { exclusiveOf: () => exclusive, rememberExclusive: () => {} }),
    ...(definitionsForPlan === null ? {} : { definitionsForPlan }),
    ...(originalsFor === null ? {} : { originalsFor }),
  }
  const injected = createInjectedMessages()
  if (seedFiltered) {
    injected.observe([{ role: 'user', source: { kind: 'filtered-kind' }, content: [{ type: 'text', text: '被过滤的正文' }] }], 'full')
  }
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
  return { routes, diagnostics, agent: allAgents[0], state, profiles, applyCalls }
}

async function sessionStatus(routes, id) {
  const response = { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = String(body ?? '') } }
  await routes.handleSession({
    method: 'GET',
    url: `http://127.0.0.1:29697/session-context-config/api/session?id=${encodeURIComponent(id)}`,
    headers: { host: '127.0.0.1:29697' },
  }, response)
  return { status: response.status, body: JSON.parse(response.body) }
}

async function sessionSwitch(routes, payload) {
  const handlers = new Map()
  const request = {
    method: 'POST',
    url: 'http://127.0.0.1:29697/session-context-config/api/session',
    headers: { host: '127.0.0.1:29697', 'content-type': 'application/json' },
    on(event, listener) { handlers.set(event, [...(handlers.get(event) ?? []), listener]) },
  }
  const response = { status: 0, body: '', writeHead(status) { this.status = status }, end(body) { this.body = String(body ?? '') } }
  const pending = routes.handleSession(request, response)
  const chunk = Buffer.from(JSON.stringify(payload))
  for (const listener of handlers.get('data') ?? []) listener(chunk)
  for (const listener of handlers.get('end') ?? []) listener()
  await pending
  return { status: response.status, body: JSON.parse(response.body) }
}

test('snapshot: defaults、段/上下文发现（含基线补回、空上下文保留、配套标记）与通道幂等计数', async () => {
  const { routes, diagnostics } = harness()
  const snap = await routes.snapshot()

  assert.ok(Array.isArray(snap.defaults) && snap.defaults.length > 0)
  assert.equal(snap.defaults.every((p) => typeof p.id === 'string' && p.id !== 'none'), true)
  assert.equal(snap.defaults.some((p) => p.prompt?.prefix?.override === true), true)

  assert.deepEqual(snap.sections.map((e) => [e.name, e.text, e.companion === true]), [
    ['harness:identity', 'identity', false],
    ['deployment:persona-prefix', 'Model deepseek-v4.', false],
    ['tool:pwsh', 'pwsh guidance', true],
    ['third-party:probe', '第三方段正文', false],
    ['closed:section', '关闭段原文', false],
  ])
  assert.equal(snap.sections.find((e) => e.name === 'closed:section')?.chars, '关闭段原文'.length)
  assert.deepEqual(snap.contexts.map((e) => [e.name, e.chars, e.text]), [
    ['subagent:identity', 'You are the root agent.'.length, 'You are the root agent.'],
    ['tool:subagent:depth', 0, ''],
    ['third-party:context', '第三方上下文正文'.length, '第三方上下文正文'],
  ])
  assert.deepEqual(diagnostics, [])

  const channels = snap.channelsByProfile.full
  assert.deepEqual(Object.keys(channels).sort(), ['timeContext', 'workspaceInstructions'])
  assert.equal(channels.workspaceInstructions.text, '工作区指令正文')
  const observed = new Map(snap.observedChannelsByProfile.full.map((e) => [e.kind, e]))
  assert.deepEqual([...observed.keys()].sort(), ['agent-instructions', 'filtered-kind', 'skill-catalog', 'time-context'])
  assert.equal(observed.get('skill-catalog').count, 2)
  assert.equal(observed.has('user'), false)
  assert.equal(observed.has('user-approval'), false)

  // 二次读取不翻倍计数
  const second = await routes.snapshot()
  assert.equal(second.observedChannelsByProfile.full.find((e) => e.kind === 'skill-catalog').count, 2)
})

test('snapshot: 多根会话注入消息按档位分桶，段/上下文并集且非空压过空影子', async () => {
  const first = makeAgent('a', { messages: [{ role: 'user', source: { kind: 'alpha-kind' }, content: [{ type: 'text', text: 'A' }] }] })
  const second = makeAgent('b', { messages: [{ role: 'user', source: { kind: 'beta-kind' }, content: [{ type: 'text', text: 'B' }] }] })
  const { routes } = harness({
    agents: [first, second],
    sessions: { a: 'full', b: 'standard' },
    seedFiltered: false,
    assemble: async ({ agent }) => agent === first
      ? { sections: [{ name: 'tool:pwsh', text: '' }], contexts: [{ name: 'subagent:identity', text: '' }], variables: {} }
      : { sections: [{ name: 'tool:pwsh', text: 'pwsh' }, { name: 'third-party:b', text: 'B' }], contexts: [{ name: 'subagent:identity', text: 'root' }], variables: {} },
  })
  const snap = await routes.snapshot()
  assert.deepEqual(Object.keys(snap.observedChannelsByProfile).sort(), ['full', 'standard'])
  assert.deepEqual(snap.observedChannelsByProfile.full.map((e) => e.kind), ['alpha-kind'])
  assert.deepEqual(snap.observedChannelsByProfile.standard.map((e) => e.kind), ['beta-kind'])
  assert.deepEqual(snap.sections.map((e) => [e.name, e.text]), [['tool:pwsh', 'pwsh'], ['third-party:b', 'B']])
  assert.deepEqual(snap.contexts.map((e) => [e.name, e.text]), [['subagent:identity', 'root']])
})

test('previewFor: 排除 tool_search、按完整表算 hidden、保留已延迟占位归类、保留名只读', () => {
  const runCode = { name: 'run_code', description: 'PTC 程序入口。', parameters: { type: 'object', properties: {} } }
  const { routes, agent } = harness({ extraSchemas: [runCode] })
  const preview = routes.previewFor(agent, 'full')
  assert.equal(preview.total, 3)
  assert.deepEqual(preview.deferred, ['mcp__srv__call'])
  assert.deepEqual(preview.readonly, ['run_code'])
  assert.equal(preview.hidden.includes('tool_search'), false)
  assert.equal(preview.visible.includes('run_code'), true)

  // 按 definitionsForPlan 完整工具表算 hidden
  const universe = [
    { name: 'read', description: '读', parameters: { type: 'object', properties: {} } },
    { name: 'pwsh', description: '壳', parameters: { type: 'object', properties: {} } },
  ]
  const fullTable = harness({ definitionsForPlan: () => universe })
  assert.deepEqual(fullTable.routes.previewFor(fullTable.agent, 'chat').hidden.sort(), ['pwsh', 'read'])

  // 已延迟占位定义仍判 deferred（有/无 originalsFor 两条路径）
  const placeholder = { name: 'mcp__srv__call', description: '【延迟】调用（完整参数用 tool_search）', parameters: { type: 'object', properties: {} } }
  const original = DEFAULT_SCHEMAS[1]
  const withOrig = harness({ definitionsForPlan: () => [placeholder], originalsFor: () => new Map([['mcp__srv__call', original]]) })
  assert.deepEqual(withOrig.routes.previewFor(withOrig.agent, 'full').deferred, ['mcp__srv__call'])
  const withoutOrig = harness({ definitionsForPlan: () => [placeholder] })
  assert.deepEqual(withoutOrig.routes.previewFor(withoutOrig.agent, 'full').deferred, ['mcp__srv__call'])
})

test('handleSession GET: 补回 hidden 工具、保留名只读恒开启、未套用不回落 lastUsedId', async () => {
  const runCode = { name: 'run_code', description: 'PTC 程序入口。', parameters: { type: 'object', properties: {} } }
  const { routes, state, profiles } = harness({
    extraSchemas: [runCode],
    appliedPlan: { hidden: ['pwsh', 'tool_search'], deferred: new Map([['run_code', 'PTC']]), originals: new Map() },
  })
  const applied = await sessionStatus(routes, 's1')
  assert.equal(applied.status, 200)
  assert.equal(applied.body.applied, true)
  const byName = new Map(applied.body.tools.map((t) => [t.name, t]))
  assert.equal(byName.get('pwsh')?.state, 'off')
  assert.equal(byName.get('read')?.state, 'on')
  assert.equal(byName.has('tool_search'), false)
  assert.equal(byName.get('run_code')?.readonly, true)
  assert.equal(byName.get('run_code')?.state, 'on')

  delete state.sessions.s1
  profiles.applied.delete('s1')
  const untouched = await sessionStatus(routes, 's1')
  assert.equal(untouched.body.profileId, null)
  assert.equal(untouched.body.applied, false)
})

test('handleSession POST: 根会话按 cwd 记默认并 applyTo；live 子代理 400 拒绝、冷会话允许', async () => {
  const sub = makeAgent('sub-1', { header: { origin: 'subagent', parentSession: 's1' } })
  const { routes, state, applyCalls } = harness({ extraAgents: [sub] })

  const ok = await sessionSwitch(routes, { sessionId: 's1', profileId: 'standard' })
  assert.equal(ok.status, 200)
  assert.equal(state.lastUsedByWorkspace[workspaceKey('D:/work/a')], 'standard')
  assert.equal(state.lastUsedId, 'standard')
  assert.equal(state.sessions.s1, 'standard')
  assert.equal(applyCalls.length, 1)

  const rejected = await sessionSwitch(routes, { sessionId: 'sub-1', profileId: 'full' })
  assert.equal(rejected.status, 400)
  assert.equal(rejected.body.ok, false)
  assert.ok(typeof rejected.body.error === 'string' && rejected.body.error.length > 0)
  assert.equal('sub-1' in state.sessions, false)
  assert.equal(applyCalls.length, 1)

  const cold = await sessionSwitch(routes, { sessionId: 'cold-1', profileId: 'full' })
  assert.equal(cold.status, 200)
  assert.equal(state.sessions['cold-1'], 'full')
})

test('snapshot.live: 仅列根会话、区分 applied 与仅记录、上报独占系统提示词与接管态', async () => {
  const sub = makeAgent('sub-1', { header: { origin: 'subagent', parentSession: 's1' } })
  const { routes, profiles } = harness({ extraAgents: [sub] })
  const first = await routes.snapshot()
  assert.deepEqual(first.live.map((e) => e.sessionId), ['s1'])
  assert.equal(first.live[0].applied, true)
  assert.equal(first.live[0].exclusive, null)

  profiles.applied.delete('s1')
  const recordedOnly = (await routes.snapshot()).live[0]
  assert.equal(recordedOnly.profileId, 'full')
  assert.equal(recordedOnly.applied, false)

  const exclusive = { name: 'deployment:persona-prefix', text: '预设独占人设', interpolate: true, order: 0 }
  assert.deepEqual((await harness({ exclusive }).routes.snapshot()).live[0].exclusive, { section: 'deployment:persona-prefix', takeover: false })
  assert.deepEqual((await harness({ exclusive, sessionProfile: 'lite' }).routes.snapshot()).live[0].exclusive, { section: 'deployment:persona-prefix', takeover: true })
})

test('子代理历史：单文件原子保存、恢复优先 live、离线只读 409、空 id 400、损坏 JSON 容错', async (t) => {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'scc-history-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })

  const { routes, agent, profiles } = harness()
  // 根会话不写历史快照
  routes.captureChild(agent)
  routes.flushHistory()
  assert.deepEqual(readdirSync(home), [])

  // 子代理快照落单文件且只存展示字段
  agent.session.header.origin = 'subagent'
  const entry = profiles.applied.get('s1')
  entry.inherited = { effective: { name: '当时的名称' } }
  entry.plan = { hidden: ['pwsh'], deferred: new Map([['read', '不应落盘的摘要']]) }
  const live = (await sessionStatus(routes, 's1')).body
  routes.captureChild(agent)
  routes.flushHistory()

  const file = join(home, 'session-context-config-history.json')
  const raw = readFileSync(file, 'utf8')
  assert.ok(!raw.includes('不应落盘的摘要') && !raw.includes('人类输入') && !raw.includes('绝对路径'))

  // 冷读命中快照，只读 409，空 id 400，旧会话 200 unavailable
  const cold = harness({ agents: [makeAgent('other')] })
  assert.equal((await sessionStatus(cold.routes, '')).status, 400)
  const saved = (await sessionStatus(cold.routes, 's1')).body
  assert.equal(saved.archived, true)
  assert.equal(saved.inherited, true)
  assert.equal(saved.profileName, '当时的名称')
  assert.ok(saved.capturedAt > 0)
  assert.deepEqual(saved.tools, live.tools)
  assert.equal(saved.tools.find((tool) => tool.name === 'pwsh').state, 'off')
  assert.equal(saved.tools.find((tool) => tool.name === 'read').state, 'defer')
  assert.equal((await sessionSwitch(cold.routes, { sessionId: 's1', profileId: 'full' })).status, 409)
  assert.equal((await sessionStatus(cold.routes, 'older')).status, 200)
  assert.equal((await sessionStatus(cold.routes, 'older')).body.unavailable, true)

  // live 恢复后优先返回实时状态
  profiles.applied.clear()
  assert.equal((await sessionStatus(routes, 's1')).body.applied, false)

  // 磁盘文件损坏不拖垮 GET / POST
  writeFileSync(file, '{broken json', 'utf8')
  const broken = harness({ agents: [makeAgent('other')] })
  assert.equal((await sessionStatus(broken.routes, 's1')).status, 200)
  assert.equal((await sessionStatus(broken.routes, 's1')).body.unavailable, true)
  assert.equal((await sessionSwitch(broken.routes, { sessionId: 's1', profileId: 'full' })).status, 200)
})
