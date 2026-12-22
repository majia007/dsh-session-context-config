/**
 * 对外档位服务 `sessionContextProfiles`(协议 v1)与「显式指派的子代理按档位运行」回归。
 *
 * 覆盖四组契约:
 * - 状态 v5 与 `assignments`:版本 2/3/4/5 可读、非法条目丢弃、LRU 有界、旧状态只加空表;
 * - 服务方法:protocolVersion、listProfiles 摘要、assign 校验/持久化/即时套用、release、
 *   assignmentOf/currentProfileOf(applied > assignments > 根 sessions);
 * - 子代理例外:未指派维持原状;显式指派套用工具/人设/通道过滤/附加规则;根路径不变;
 * - 生命周期:agent/disposed 保留持久指派、同 id resume 重新套用;release 撤销运行时;
 *   assign 的 applyTo 失败原样抛错且不回滚指派;LRU 淘汰等价释放。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { BASELINE_TEXT } from '../src/baseline.ts'
import { ASSIGNMENTS_LIMIT, SESSIONS_LIMIT, VERSION } from '../src/host/constants.ts'
import { createProfilesService } from '../src/host/profiles-service.ts'
import { defaultState, normalizeState, recordAssignment, releaseAssignment, SESSION_ID_LIMIT, workspaceKey } from '../src/host/state.ts'

/** 等条件成立再断言(与 session-decision.test.mjs 同一套口径,避开 400ms 防抖抖动)。 */
async function waitFor(check, ms = 4000) {
  const deadline = Date.now() + ms
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error('waitFor 超时:条件在截止时间内未成立')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** 写一份状态文件并跑回调;回调收到 home 以便读回落盘结果。 */
function withHome(config, run) {
  const home = mkdtempSync(join(tmpdir(), 'scc-profiles-service-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 6,
    lastUsedId: config.lastUsedId ?? 'none',
    lastUsedByWorkspace: config.lastUsedByWorkspace ?? {},
    profiles: config.profiles,
    sessions: config.sessions ?? {},
    assignments: config.assignments ?? {},
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  return Promise.resolve()
    .then(() => run(home))
    .finally(() => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
}

function readStateFile(home) {
  return JSON.parse(readFileSync(join(home, 'session-context-config.json'), 'utf8'))
}

function tool(name) {
  return {
    name,
    description: `${name} 的完整描述第一句，说清它做什么。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
  }
}

/**
 * 三个档位:
 * - root-prof:关工作区指令、隐藏 pwsh、附加规则全关(根会话与未指派子代理的参照);
 * - sub-prof:覆盖人设、关时间采样、隐藏 read、开启 contract 附加规则(显式指派用);
 * - plain-prof:什么都不动,没有 description 字段。
 */
function profiles() {
  return [
    {
      id: 'root-prof',
      name: '根档位',
      description: '根默认',
      prompt: {},
      contexts: {},
      sections: {},
      channels: { workspaceInstructions: 'off' },
      groups: {},
      servers: {},
      tools: { pwsh: 'off' },
      summaries: {},
      baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
      autoContinueOnMaxTokens: true,
    },
    {
      id: 'sub-prof',
      name: '子代理档位',
      description: '显式指派用',
      prompt: { prefix: { enabled: true, override: true, text: '子代理人设' }, suffix: { enabled: true, override: false, text: '' } },
      contexts: {},
      sections: {},
      channels: { timeContext: 'off' },
      groups: {},
      servers: {},
      tools: { read: 'off' },
      summaries: {},
      baseline: { contract: true, cardReceipt: false, untrustedFiles: false },
      autoContinueOnMaxTokens: true,
    },
    {
      id: 'plain-prof',
      name: '普通档位',
      prompt: {},
      contexts: {},
      sections: {},
      channels: {},
      groups: {},
      servers: {},
      tools: {},
      summaries: {},
      baseline: { contract: false },
    },
  ]
}

/** 带人设覆盖的档位:会触发 applyTo 的独占探测 await,也便于断言旧人设段是否残留。 */
function personaProfile(id, text, tools = {}, baseline = { contract: false }) {
  return {
    id,
    name: id,
    description: '',
    prompt: { prefix: { enabled: true, override: true, text }, suffix: { enabled: true, override: false, text: '' } },
    contexts: {},
    sections: {},
    channels: {},
    groups: {},
    servers: {},
    tools,
    summaries: {},
    baseline,
  }
}

/** 假宿主:事件表、provide 捕获、工具表与 live agent/session 注册。 */
function fakeHost() {
  const events = new Map()
  const provided = new Map()
  const state = { definitions: [], shadows: [] }
  const liveAgents = []
  const sessions = new Map()
  const rootRegistrations = []
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(String(id)) ?? null }
      return undefined
    },
    provide(name, value) {
      provided.set(name, value)
    },
    on(name, listener, options) {
      const hooks = events.get(name) ?? []
      const hook = { listener, options }
      if (options?.prepend) hooks.unshift(hook)
      else hooks.push(hook)
      events.set(name, hooks)
      return () => {
        const index = hooks.indexOf(hook)
        if (index >= 0) hooks.splice(index, 1)
      }
    },
    inject(_names, callback) {
      callback({ get: () => undefined, effect: () => () => {} })
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    tools: {
      register(definition) {
        rootRegistrations.push(definition)
        return () => {}
      },
      schemas: (scope) => definitionsOf(scope).map((definition) => ({
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
      })),
      definitions: (scope) => definitionsOf(scope),
      view: () => ({ restrictableNames: state.definitions.map((definition) => definition.name) }),
    },
    agents: {
      list: () => liveAgents,
      get: (id) => liveAgents.find((agent) => agent.sessionId === id),
      turnBoundaryOf: () => ({ lastTurn: 0 }),
    },
    systemPrompt: {
      section: () => () => {},
      assemble: async () => ({ sections: [], contexts: [] }),
      refreshContext: (assembly) => assembly,
    },
  }

  function definitionsOf() {
    const merged = new Map(state.definitions.map((definition) => [definition.name, definition]))
    for (const record of state.shadows) merged.set(record.definition.name, record.definition)
    return [...merged.values()]
  }

  return { ctx, events, provided, state, liveAgents, sessions, rootRegistrations }
}

/** 假 agent:记录 agent 作用域的 pre-step 注册、restrict、tools.register、systemPrompt 段/上下文。 */
function createAgent(host, sessionId, header = {}) {
  const preSteps = []
  const restricts = []
  const registers = []
  const sections = []
  const contexts = []
  const ctx = {
    on(name, listener, options) {
      const record = { name, listener, options, disposed: false }
      preSteps.push(record)
      return () => {
        record.disposed = true
        const index = preSteps.indexOf(record)
        if (index >= 0) preSteps.splice(index, 1)
      }
    },
    tools: {
      restrict(filter) {
        const record = { filter, disposed: false }
        restricts.push(record)
        return () => {
          record.disposed = true
        }
      },
      register(definition) {
        const record = { definition, disposed: false }
        registers.push(record)
        host.state.shadows.push(record)
        return () => {
          record.disposed = true
          const index = host.state.shadows.indexOf(record)
          if (index >= 0) host.state.shadows.splice(index, 1)
        }
      },
    },
    systemPrompt: {
      section(section) {
        const record = { section, disposed: false }
        sections.push(record)
        return () => {
          record.disposed = true
        }
      },
      context(context) {
        const record = { context, disposed: false }
        contexts.push(record)
        return () => {
          record.disposed = true
        }
      },
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  const session = { id: sessionId, header, deriveMessages: () => [] }
  host.sessions.set(sessionId, session)
  const agent = { id: sessionId, sessionId, session, ctx }
  host.liveAgents.push(agent)
  return { agent, session, preSteps, restricts, registers, sections, contexts }
}

/** 某个 agent 上注册的 pre-step 通道过滤器(断言必须 prepend,与 agent/created 同一条契约)。 */
function channelFilterOf(agentRecord) {
  const filter = agentRecord.preSteps.find((record) => record.name === 'agent/pre-step')
  assert.ok(filter, '没有注册 agent/pre-step 通道过滤器')
  assert.equal(filter.options?.prepend, true, '通道过滤器必须 prepend,否则包不住预设插件追加的消息')
  return filter
}

function baselineTextOf(agentRecord, name) {
  const section = agentRecord.sections.find((record) => record.section.name === name)?.section
  if (!section) return undefined
  return typeof section.text === 'function' ? section.text({}) : section.text
}

/** 档位注册的段(排除 baseline-runtime 按 agent 常驻的附加规则段:它们不随 profile release 释放)。 */
function profileSectionsOf(agentRecord) {
  return agentRecord.sections.filter((record) => !String(record.section.name).startsWith('session-context-config:'))
}

const injected = (kind, body = `${kind} 正文`) => ({ role: 'user', source: { kind }, content: [{ type: 'text', text: body }] })

async function createdOf(host) {
  const created = host.events.get('agent/created')?.[0]?.listener
  assert.equal(typeof created, 'function', '没有注册 agent/created 监听器')
  return created
}

function setupHost() {
  const host = fakeHost()
  host.state.definitions = [tool('read'), tool('pwsh')]
  apply(host.ctx)
  const service = host.provided.get('sessionContextProfiles')
  assert.ok(service, 'apply 必须通过 ctx.provide 注册 sessionContextProfiles 服务')
  return { host, service }
}

/** 直接构造服务用的假运行时:记录 applyTo 与 persistSoon 调用,便于断言「没有调用」。 */
function directService(state, { liveAgents = {}, isRootAgent } = {}) {
  const calls = { applied: [], persisted: 0 }
  const service = createProfilesService({
    store: { state, persistSoon: () => { calls.persisted += 1 } },
    profiles: {
      applied: new Map(),
      profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
      applyTo: async (agent, id) => {
        calls.applied.push({ agent, profileId: id })
      },
      release: () => {},
    },
    kit: {
      agentFor: (id) => liveAgents[id] ?? null,
      isRootAgent: (agent) => (isRootAgent ? isRootAgent(agent) : (agent?.session?.header?.origin ?? null) !== 'subagent'),
    },
    ensureChannelFilter: () => {},
    releaseChannelFilter: () => {},
  })
  return { service, calls }
}

/** 直接构造服务用的状态:带内置 profiles() 与可选覆盖。 */
function serviceState(overrides = {}) {
  return { ...defaultState(), profiles: profiles(), ...overrides }
}

// ---------------------------------------------------------------------------
// 服务契约与状态版本
// ---------------------------------------------------------------------------

test('服务:protocolVersion=1,listProfiles 按数组顺序返回摘要、不含 none', async () => {
  const profilesWithNone = [...profiles(), { id: 'none', name: '伪 none', description: '不该出现' }]
  await withHome({ profiles: profilesWithNone }, async () => {
    const { service } = setupHost()
    assert.equal(service.protocolVersion, 1)
    const list = service.listProfiles()
    assert.deepEqual(list.map((entry) => entry.id), ['root-prof', 'sub-prof', 'plain-prof'])
    assert.deepEqual(list[0], {
      id: 'root-prof',
      name: '根档位',
      description: '根默认',
      workspaceInstructionsOff: true,
    })
    // description 用 profile.description ?? '';时间采样通道关闭不等于工作区指令关闭。
    assert.deepEqual(list[1], {
      id: 'sub-prof',
      name: '子代理档位',
      description: '显式指派用',
      workspaceInstructionsOff: false,
    })
    // plain-prof 没有 description 字段:回落空串,channels 缺省为 false。
    assert.deepEqual(list[2], {
      id: 'plain-prof',
      name: '普通档位',
      description: '',
      workspaceInstructionsOff: false,
    })
  })
})

test('assign 参数校验:空值与未知/none 档位抛带 code 的 Error,且不落指派', async () => {
  await withHome({ profiles: profiles() }, async (home) => {
    const { service } = setupHost()
    const expectCode = async (sessionId, profileId, code) => {
      await assert.rejects(service.assign(sessionId, profileId), (error) => {
        assert.equal(error.code, code)
        assert.ok(error instanceof Error)
        return true
      })
    }
    await expectCode('', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
    await expectCode('   ', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
    await expectCode('s1', '', 'SESSION_CONTEXT_INVALID_ARGS')
    await expectCode('s1', '   ', 'SESSION_CONTEXT_INVALID_ARGS')
    await expectCode('s1', 'ghost', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
    await expectCode('s1', 'none', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
    await expectCode('s'.repeat(SESSION_ID_LIMIT + 1), 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
    await expectCode('__proto__', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
    assert.equal(service.assignmentOf('s1'), null)
    assert.equal(service.currentProfileOf('s1'), null)
    await waitFor(() => readStateFile(home).assignments !== undefined)
    assert.deepEqual(readStateFile(home).assignments, {})
  })
})

test('assign 拒绝 live 根会话且不写指派;冷会话仍可预指派', async () => {
  await withHome({ profiles: profiles() }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root-live', {})
    await created({ agent: root.agent })

    await assert.rejects(service.assign('root-live', 'sub-prof'), (error) => {
      assert.equal(error.code, 'SESSION_CONTEXT_INVALID_ARGS')
      return true
    })
    assert.equal(service.assignmentOf('root-live'), null, '拒绝时不得写指派')
    assert.equal(service.currentProfileOf('root-live'), null)
    assert.equal(root.restricts.length, 0, '根会话的运行时套用不被该服务改动')
    await waitFor(() => readStateFile(home).assignments !== undefined)
    assert.deepEqual(readStateFile(home).assignments, {}, '拒绝时不得落盘')

    // 冷会话(没有 live agent)仍允许预指派:消费方可在子会话创建前先 assign。
    await service.assign('cold-sub', 'sub-prof')
    assert.equal(service.assignmentOf('cold-sub'), 'sub-prof')
    assert.equal(service.currentProfileOf('cold-sub')?.id, 'sub-prof')
    await waitFor(() => readStateFile(home).assignments['cold-sub'] === 'sub-prof')
  })
})

test('状态归一化:v2/v3/v4/v5/v6 可读,输出 version 6 与 assignments;旧状态不改档位值', () => {
  assert.equal(VERSION, 6)
  assert.deepEqual(defaultState().assignments, {})
  for (const version of [2, 3, 4, 5]) {
    const state = normalizeState({
      version,
      profiles: [{ id: 'mine', name: '我的档位', groups: { read: 'off' }, prompt: { enabled: true, override: true, text: '原样保留' } }],
      sessions: { s1: 'mine' },
    })
    assert.equal(state.version, 6, `version ${version} 迁移后为 6`)
    assert.deepEqual(state.assignments, {}, '旧状态只补空指派表')
    assert.equal(state.profiles[0].name, '我的档位', '迁移不替换档位值')
    assert.deepEqual(state.profiles[0].groups, { read: 'off' })
    assert.equal(state.profiles[0].prompt.prefix.text, '原样保留')
    assert.equal(state.sessions.s1, 'mine')
  }
  // v6 的显式指派原样读入。
  const current = normalizeState({
    version: 6,
    profiles: [{ id: 'sub-prof', name: '子代理档位' }],
    assignments: { 'sub-1': 'sub-prof' },
  })
  assert.deepEqual(current.assignments, { 'sub-1': 'sub-prof' })
  assert.equal(current.version, 6)
})

test('状态归一化:v5→v6 从 other 拆出 cua 组,旧终态保留且不覆盖已有 cua 状态', () => {
  const old = normalizeState({
    version: 5,
    profiles: [
      { id: 'off', groups: { other: 'off' }, tools: { cua_run_code: 'off' } },
      { id: 'defer', groups: { other: 'defer', mcp: 'off' } },
      { id: 'on', groups: {} },
      { id: 'custom', groups: { other: 'off', cua: 'defer' } },
    ],
  })
  assert.equal(old.version, 6)
  // 旧档位里 cua / cua_run_code 跟随 other 组；拆组后 cua 取旧 other 的状态，工具级覆盖原样保留。
  assert.deepEqual(old.profiles[0].groups, { other: 'off', cua: 'off' })
  assert.deepEqual(old.profiles[0].tools, { cua_run_code: 'off' })
  assert.deepEqual(old.profiles[1].groups, { other: 'defer', mcp: 'off', cua: 'defer' })
  assert.deepEqual(old.profiles[2].groups, {})
  assert.deepEqual(old.profiles[3].groups, { other: 'off', cua: 'defer' })
  // v6 已存在的 cua 组不再从 other 回填（new state 里 on 不落盘，缺省即默认）。
  const current = normalizeState({
    version: 6,
    profiles: [{ id: 'x', groups: { other: 'off' } }],
  })
  assert.deepEqual(current.profiles[0].groups, { other: 'off' })
})

test('状态归一化:非法 assignments 条目丢弃,LRU 有界 500 条(最近写入在尾、淘汰最旧)', () => {
  const profiles = [
    { id: 'sub-prof', name: '子代理档位' },
    { id: 'Bad Id', name: '非法 id 会被归一化成 profile-2' },
  ]
  const assignments = {}
  for (let index = 0; index < ASSIGNMENTS_LIMIT; index += 1) assignments[`s-${String(index).padStart(4, '0')}`] = 'sub-prof'
  const normalized = normalizeState({
    version: 5,
    profiles,
    assignments: {
      ...assignments,
      '': 'sub-prof',
      blank: '',
      noneValue: 'none',
      ghost: 'ghost',
      malformed: 42,
      ' padded ': ' sub-prof ',
      badProfileId: 'Bad Id',
    },
  })
  assert.equal(ASSIGNMENTS_LIMIT, 500)
  assert.equal(Object.keys(normalized.assignments).length, ASSIGNMENTS_LIMIT)
  assert.equal(normalized.assignments['s-0000'], undefined, '超限淘汰最旧')
  assert.equal(normalized.assignments['s-0001'], 'sub-prof', '保留最近写入的尾部')
  assert.equal(normalized.assignments.padded, 'sub-prof', '去空白后的有效键值保留')
  for (const invalid of ['', 'blank', 'noneValue', 'ghost', 'malformed', 'badProfileId']) {
    assert.equal(normalized.assignments[invalid], undefined, `非法条目 ${invalid} 应被丢弃`)
  }
})

test('状态归一化:assignments 的 sessionId 去空白、超长键与原型污染键丢弃', () => {
  const longKey = 'x'.repeat(SESSION_ID_LIMIT + 1)
  const raw = JSON.parse(
    `{"version":5,"profiles":[{"id":"sub-prof","name":"子代理档位"}],"assignments":{"__proto__":"sub-prof","  padded  ":"  sub-prof  ","":"sub-prof","constructor":"sub-prof","${longKey}":"sub-prof"}}`,
  )
  const normalized = normalizeState(raw)
  assert.equal(normalized.assignments.padded, 'sub-prof', '键与值都按去空白后的有效值保留')
  assert.equal(normalized.assignments.constructor, 'sub-prof', 'constructor 是合法自有键,按普通条目保留')
  assert.equal(Object.hasOwn(normalized.assignments, '__proto__'), false, '__proto__ 键必须丢弃')
  assert.equal(Object.getPrototypeOf(normalized.assignments), Object.prototype, '不得污染原型')
  assert.equal(normalized.assignments[longKey], undefined, '超过 sessionId 上限的键必须丢弃')
  assert.equal(Object.keys(normalized.assignments).length, 2)
})

test('recordAssignment/releaseAssignment:重复写入移到最新端,超限返回被淘汰 id', () => {
  const state = defaultState()
  state.profiles = [{ id: 'p', name: 'P' }]
  for (let index = 0; index < ASSIGNMENTS_LIMIT; index += 1) {
    assert.deepEqual(recordAssignment(state, `s-${index}`, 'p'), [])
  }
  assert.equal(Object.keys(state.assignments).length, ASSIGNMENTS_LIMIT)
  // 重复写入已有条目:移到最新端,下一条淘汰的是 s-1 而不是它。
  assert.deepEqual(recordAssignment(state, 's-0', 'p'), [])
  assert.deepEqual(recordAssignment(state, 's-newer', 'p'), ['s-1'])
  assert.equal(state.assignments['s-0'], 'p')
  assert.equal(state.assignments['s-1'], undefined)
  assert.equal(Object.keys(state.assignments).length, ASSIGNMENTS_LIMIT)
  releaseAssignment(state, 's-0')
  assert.equal(state.assignments['s-0'], undefined)
  releaseAssignment(state, 'not-there')
})

test('recordAssignment/releaseAssignment:键去空白,拒绝 __proto__ 与超长 sessionId,不碰原型', () => {
  const state = defaultState()
  state.profiles = [{ id: 'p', name: 'P' }]
  recordAssignment(state, ' s-1 ', 'p')
  assert.equal(Object.hasOwn(state.assignments, 's-1'), true)
  assert.equal(Object.hasOwn(state.assignments, ' s-1 '), false)
  assert.deepEqual(recordAssignment(state, '__proto__', 'p'), [])
  assert.equal(Object.hasOwn(state.assignments, '__proto__'), false)
  assert.equal(Object.getPrototypeOf(state.assignments), Object.prototype)
  assert.deepEqual(recordAssignment(state, 'x'.repeat(SESSION_ID_LIMIT + 1), 'p'), [])
  assert.equal(Object.keys(state.assignments).length, 1)
  releaseAssignment(state, ' s-1 ')
  assert.equal(Object.hasOwn(state.assignments, 's-1'), false)
  assert.equal(Object.keys(state.assignments).length, 0)
  releaseAssignment(state, '__proto__')
  assert.equal(Object.getPrototypeOf(state.assignments), Object.prototype)
})

test('currentProfileOf:按 applied > assignments > sessions 解析,跳过空/none/未知档位', () => {
  const state = {
    profiles: [
      { id: 'a', name: 'A', description: '', channels: {} },
      { id: 'b', name: 'B', description: '', channels: {} },
    ],
    sessions: {
      s1: 'b',
      's-none': 'none',
      's-empty': 'b',
      's-ghost-applied': 'b',
      's-ghost-only': 'b',
    },
    assignments: {
      s1: 'a',
      s2: 'a',
      's-empty': 'a',
      's-ghost-applied': 'a',
      's-ghost': 'ghost',
      's-none': 'none',
    },
  }
  const service = createProfilesService({
    store: { state, persistSoon: () => {} },
    profiles: {
      applied: new Map([
        ['s1', { profileId: 'a' }],
        ['s-empty', { profileId: '' }],
        ['s-ghost-applied', { profileId: 'deleted-profile' }],
        ['s-ghost-only', { profileId: 'deleted-profile' }],
      ]),
      profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
      release: () => {},
    },
    kit: { agentFor: () => null, isRootAgent: () => true },
    ensureChannelFilter: () => {},
    releaseChannelFilter: () => {},
  })
  assert.equal(service.currentProfileOf('s1')?.id, 'a', 'applied 压过 assignments 与 sessions')
  assert.equal(service.currentProfileOf('s2')?.id, 'a', '无 applied 时取 assignments,压过 sessions')
  assert.equal(service.currentProfileOf('s3'), null, '未知会话返回 null')
  assert.equal(service.currentProfileOf('s-none'), null, 'none 不返回')
  assert.equal(service.currentProfileOf('s-ghost'), null, '未知档位不返回')
  assert.equal(service.currentProfileOf(''), null)
  assert.equal(service.currentProfileOf('s-empty')?.id, 'a', '坏 applied(空串)回退有效 assignment')
  assert.equal(service.currentProfileOf('s-ghost-applied')?.id, 'a', 'applied 指向已删档位回退有效 assignment')
  assert.equal(service.currentProfileOf('s-ghost-only')?.id, 'b', '无有效 assignment 时坏 applied 回退 sessions 记录')
  assert.equal(service.currentProfileOf(' s1 ')?.id, 'a', 'sessionId 去空白后再查 applied')
  assert.equal(service.currentProfileOf('__proto__'), null, '__proto__ 不返回原型成员')
  assert.equal(service.currentProfileOf('toString'), null, '不从原型取档位记录')
  assert.equal(service.assignmentOf(' s2 '), 'a', 'assignmentOf 同样去空白')
  assert.equal(service.assignmentOf('s-ghost'), null, '无效指派不返回')
  assert.equal(service.assignmentOf('s-none'), null, 'none 不算有效指派')
  assert.equal(service.assignmentOf('constructor'), null, '不能从原型拿到指派')
  assert.equal(service.assignmentOf('__proto__'), null)
  // 删除 applied 后回落到 assignments,再删 assignment 回落到 sessions。
  const stateWithFallback = {
    ...state,
    profiles: state.profiles,
    sessions: { s1: 'b' },
    assignments: { s1: 'a' },
  }
  const fallbackService = createProfilesService({
    store: { state: stateWithFallback, persistSoon: () => {} },
    profiles: {
      applied: new Map(),
      profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
      release: () => {},
    },
    kit: { agentFor: () => null, isRootAgent: () => true },
    ensureChannelFilter: () => {},
    releaseChannelFilter: () => {},
  })
  assert.equal(fallbackService.currentProfileOf('s1')?.id, 'a', '无 applied 时 assignments 优先于 sessions')
  delete stateWithFallback.assignments.s1
  assert.equal(fallbackService.currentProfileOf('s1')?.id, 'b', '无 applied/assignments 时回落根 sessions 记录')
})

// ---------------------------------------------------------------------------
// 子代理例外与生命周期
// ---------------------------------------------------------------------------

test('显式指派的子代理套用档位(工具/人设/通道过滤/附加规则);未指派子代理与根路径不变', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: profiles(),
    // root 是空白新会话:按 lastUsedId 套用并写 sessions 记录(根路径行为抽查)。
    sessions: {},
    assignments: { 'sub-assigned': 'sub-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)

    const root = createAgent(host, 'root', {})
    const assigned = createAgent(host, 'sub-assigned', { origin: 'subagent', parentSession: 'root' })
    const unassigned = createAgent(host, 'sub-unassigned', { origin: 'subagent', parentSession: 'root' })

    await created({ agent: root.agent })
    await created({ agent: assigned.agent })
    await created({ agent: unassigned.agent })

    // 根:按空白会话默认档位 root-prof 套用(隐藏 pwsh),写 sessions 记录;行为与改动前一致。
    assert.deepEqual(root.restricts.map((record) => record.filter), [{ deny: ['pwsh'] }])
    assert.equal(service.currentProfileOf('root')?.id, 'root-prof')
    await waitFor(() => readStateFile(home).sessions.root === 'root-prof')
    assert.equal(readStateFile(home).sessions['sub-assigned'], undefined, '不写子代理的 sessions 记录')

    // 显式指派子代理:套用 sub-prof —— 隐藏 read、注册人设覆盖、注册通道过滤器。
    assert.deepEqual(assigned.restricts.map((record) => record.filter), [{ deny: ['read'] }])
    const persona = assigned.sections.find((record) => record.section.name === 'deployment:persona-prefix')
    assert.equal(persona?.section.text, '子代理人设', '显式指派子代理要套用其档位的人设覆盖')
    assert.equal(service.currentProfileOf('sub-assigned')?.id, 'sub-prof')
    assert.equal(service.assignmentOf('sub-assigned'), 'sub-prof')
    // 附加规则用自己档位的 baseline(contract 开启 → 有正文)。
    assert.equal(baselineTextOf(assigned, 'session-context-config:contract'), BASELINE_TEXT.contract)

    // 通道过滤:指派子代理按自己的档位关时间采样,工作区指令保留。
    const assignedFilter = channelFilterOf(assigned)
    const filtered = await assignedFilter.listener({ agent: assigned.agent }, async () => ({
      kind: 'enter',
      messages: [injected('user'), injected('time-context'), injected('agent-instructions')],
    }))
    assert.deepEqual(filtered.messages.map((message) => message.source.kind), ['user', 'agent-instructions'])

    // 根:按 root-prof 关工作区指令,时间采样保留。
    const rootFilter = channelFilterOf(root)
    const rootFiltered = await rootFilter.listener({ agent: root.agent }, async () => ({
      kind: 'enter',
      messages: [injected('user'), injected('time-context'), injected('agent-instructions')],
    }))
    assert.deepEqual(rootFiltered.messages.map((message) => message.source.kind), ['user', 'time-context'])

    // 未指派子代理:维持原状——不套档位、不注册通道过滤器、附加规则跟随根(root-prof 的 contract 关 → 空)。
    assert.deepEqual(unassigned.restricts, [])
    assert.deepEqual(unassigned.registers, [])
    assert.deepEqual(unassigned.preSteps, [])
    assert.equal(service.currentProfileOf('sub-unassigned'), null)
    assert.equal(service.assignmentOf('sub-unassigned'), null)
    assert.equal(baselineTextOf(unassigned, 'session-context-config:contract'), '')
    // 整份状态里只有根的新记录,子代理没被写进 sessions。
    assert.deepEqual(readStateFile(home).sessions, { root: 'root-prof' })
  })
})

test('assign 对 live 未指派子代理立即套用并持久化;baseline 随之切换', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: profiles(),
    sessions: { root: 'root-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-live', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })

    // 初始未指派:不套用,附加规则跟随根(root-prof 的 contract 关)。
    assert.deepEqual(sub.restricts, [])
    assert.deepEqual(sub.preSteps, [])
    assert.equal(baselineTextOf(sub, 'session-context-config:contract'), '')

    await service.assign('sub-live', 'sub-prof')

    // 立即套用:restrict、人设段、通道过滤器都到位。
    assert.deepEqual(sub.restricts.map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(sub.sections.find((record) => record.section.name === 'deployment:persona-prefix')?.section.text, '子代理人设')
    channelFilterOf(sub)
    assert.equal(service.assignmentOf('sub-live'), 'sub-prof')
    assert.equal(service.currentProfileOf('sub-live')?.id, 'sub-prof')
    // baseline 段按 agent 注册、取值动态:指派后立刻切到子代理自己的档位。
    assert.equal(baselineTextOf(sub, 'session-context-config:contract'), BASELINE_TEXT.contract)
    await waitFor(() => readStateFile(home).assignments['sub-live'] === 'sub-prof')
  })
})

test('release 清持久指派并撤销 live 子代理运行时套用;根会话不动', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: profiles(),
    sessions: { root: 'root-prof' },
    assignments: { 'sub-assigned': 'sub-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-assigned', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })
    assert.deepEqual(sub.restricts.map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(sub.preSteps.length, 1)
    assert.equal(sub.sections.find((record) => record.section.name === 'deployment:persona-prefix')?.section.text, '子代理人设')

    service.release('sub-assigned')

    assert.equal(service.assignmentOf('sub-assigned'), null)
    assert.equal(service.currentProfileOf('sub-assigned'), null)
    // 运行时套用被撤销:restrict 释放、通道过滤器撤掉、人设段 dispose。
    assert.equal(sub.restricts[0].disposed, true)
    assert.equal(sub.preSteps.length, 0)
    assert.equal(sub.sections.find((record) => record.section.name === 'deployment:persona-prefix')?.disposed, true)
    // baseline 段保留注册,但取值回落到根的档位(root-prof 的 contract 关 → 空)。
    assert.equal(baselineTextOf(sub, 'session-context-config:contract'), '')
    // 根会话不动:restrict 仍生效、通道过滤器仍在。
    assert.equal(root.restricts[0].disposed, false)
    assert.equal(root.preSteps.length, 1)
    await waitFor(() => !('sub-assigned' in (readStateFile(home).assignments ?? {})))
    assert.equal(readStateFile(home).sessions.root, 'root-prof', 'release 不动根会话的档位记录')

    // release 根会话:只清指派(若有),不撤销根的运行时套用。
    service.release('root')
    assert.equal(root.restricts[0].disposed, false)
    assert.equal(root.preSteps.length, 1)
    assert.equal(service.currentProfileOf('root')?.id, 'root-prof')
  })
})

test('agent/disposed 只释放运行时、持久指派保留;同 id resume 重新套用', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: profiles(),
    sessions: { root: 'root-prof' },
    assignments: { 'sub-assigned': 'sub-prof' },
  }, async () => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const first = createAgent(host, 'sub-assigned', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: first.agent })
    assert.equal(service.assignmentOf('sub-assigned'), 'sub-prof')

    const disposed = host.events.get('agent/disposed')?.[0]?.listener
    assert.equal(typeof disposed, 'function', '没有注册 agent/disposed 监听器')
    disposed({ agent: first.agent })

    // 运行时释放;持久指派保留(供同 id resume 重新套用)。
    assert.equal(first.restricts[0].disposed, true)
    assert.equal(first.preSteps.length, 0)
    assert.equal(first.sections.find((record) => record.section.name === 'deployment:persona-prefix')?.disposed, true)
    assert.equal(service.assignmentOf('sub-assigned'), 'sub-prof')
    assert.equal(service.currentProfileOf('sub-assigned')?.id, 'sub-prof')

    // resume:同 sessionId 的新 agent 重新 agent/created → 按保留的指派重新套用。
    host.liveAgents.splice(host.liveAgents.indexOf(first.agent), 1)
    const resumed = createAgent(host, 'sub-assigned', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: resumed.agent })
    assert.deepEqual(resumed.restricts.map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(resumed.sections.find((record) => record.section.name === 'deployment:persona-prefix')?.section.text, '子代理人设')
    channelFilterOf(resumed)
    assert.equal(service.currentProfileOf('sub-assigned')?.id, 'sub-prof')
    assert.equal(baselineTextOf(resumed, 'session-context-config:contract'), BASELINE_TEXT.contract)
  })
})

test('assign 的 applyTo 失败原样抛错且不回滚指派;release 可清掉', async () => {
  await withHome({ profiles: profiles() }, async (home) => {
    const { host, service } = setupHost()
    // live 子代理但缺 agent.ctx:ensureChannelFilter 静默跳过,applyTo 在注册阶段抛错。
    const broken = createAgent(host, 'broken-sub', { origin: 'subagent', parentSession: 'root' })
    const brokenCtx = broken.agent.ctx
    broken.agent.ctx = null

    await assert.rejects(service.assign('broken-sub', 'sub-prof'), /agent 没有可用的 ctx/)
    // 指派已落盘、不回滚;错误留给调用方。
    assert.equal(service.assignmentOf('broken-sub'), 'sub-prof')
    await waitFor(() => readStateFile(home).assignments['broken-sub'] === 'sub-prof')
    assert.equal(service.currentProfileOf('broken-sub')?.id, 'sub-prof')

    // 失败不能卡死同一会话的串行队列:恢复 ctx 后再次 assign 仍能正常套用。
    broken.agent.ctx = brokenCtx
    await service.assign('broken-sub', 'sub-prof')
    assert.deepEqual(broken.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(broken.sections.find((record) => record.section.name === 'deployment:persona-prefix' && !record.disposed)?.section.text, '子代理人设')
    channelFilterOf(broken)
    assert.equal(service.currentProfileOf('broken-sub')?.id, 'sub-prof')

    service.release('broken-sub')
    assert.equal(service.assignmentOf('broken-sub'), null)
    assert.equal(broken.restricts.every((record) => record.disposed), true)
    assert.equal(broken.preSteps.length, 0)
    await waitFor(() => !('broken-sub' in (readStateFile(home).assignments ?? {})))
  })
})

test('LRU 淘汰等价释放:assign 挤掉最旧会话时撤销其 live 子代理运行时套用', async () => {
  const assignments = { 'evicted-live': 'sub-prof' }
  for (let index = 0; index < ASSIGNMENTS_LIMIT - 1; index += 1) {
    assignments[`filler-${index}`] = 'sub-prof'
  }
  assert.equal(Object.keys(assignments).length, ASSIGNMENTS_LIMIT)
  await withHome({
    lastUsedId: 'root-prof',
    profiles: profiles(),
    sessions: { root: 'root-prof' },
    assignments,
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const oldest = createAgent(host, 'evicted-live', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: oldest.agent })
    assert.deepEqual(oldest.restricts.map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(oldest.preSteps.length, 1)

    // 超限写入:最旧的 evicted-live 被挤出 assignments(等价 release → 撤销运行时套用)。
    await service.assign('new-session', 'sub-prof')
    assert.equal(service.assignmentOf('evicted-live'), null)
    assert.equal(service.assignmentOf('new-session'), 'sub-prof')
    assert.equal(oldest.restricts[0].disposed, true)
    assert.equal(oldest.preSteps.length, 0)
    assert.equal(baselineTextOf(oldest, 'session-context-config:contract'), '')
    // 根会话不受 LRU 影响。
    assert.equal(root.restricts[0].disposed, false)
    await waitFor(() => readStateFile(home).assignments['new-session'] === 'sub-prof')
    assert.equal('evicted-live' in (readStateFile(home).assignments ?? {}), false)
  })
})

// ---------------------------------------------------------------------------
// 并发、竞态与 applyTo 失败清理
// ---------------------------------------------------------------------------

test('并发 assign A→B:按调用序串行,最终 applied 与 assignments 都是 B,不残留 A', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: [
      ...profiles(),
      personaProfile('a-prof', 'A 人设', { read: 'off' }, { contract: false }),
      personaProfile('b-prof', 'B 人设', { pwsh: 'off' }, { contract: true }),
    ],
    sessions: { root: 'root-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-race', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })

    let openGate
    const gate = new Promise((resolve) => { openGate = resolve })
    let assembleCalls = 0
    host.ctx.systemPrompt.assemble = async () => {
      assembleCalls += 1
      await gate
      return { sections: [], contexts: [] }
    }

    // 第一次 assign 的 applyTo 卡在独占探测 await 上;此时再 assign B。
    const first = service.assign('sub-race', 'a-prof')
    await waitFor(() => assembleCalls >= 1)
    const second = service.assign('sub-race', 'b-prof')
    openGate()
    await Promise.all([first, second])

    assert.equal(service.assignmentOf('sub-race'), 'b-prof')
    assert.equal(service.currentProfileOf('sub-race')?.id, 'b-prof')
    // 最终只留 B 的运行时:A 的 restrict 与人设段都已被取代清理。
    const activeRestricts = sub.restricts.filter((record) => !record.disposed)
    assert.deepEqual(activeRestricts.map((record) => record.filter), [{ deny: ['pwsh'] }])
    assert.equal(sub.restricts.some((record) => record.disposed && record.filter.deny.includes('read')), true, 'A 的 restrict 已撤')
    const activePersonas = sub.sections.filter((record) => record.section.name === 'deployment:persona-prefix' && !record.disposed)
    assert.equal(activePersonas.length, 1)
    assert.equal(activePersonas[0].section.text, 'B 人设')
    assert.equal(sub.sections.some((record) => record.disposed && record.section.text === 'A 人设'), true, 'A 的人设段已撤')
    assert.equal(baselineTextOf(sub, 'session-context-config:contract'), BASELINE_TEXT.contract)
    await waitFor(() => readStateFile(home).assignments['sub-race'] === 'b-prof')
  })
})

test('assign 在 await applyTo 期间被 release:release 立即清指派并撤运行时,旧 assign 恢复后回收自己那份', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: [...profiles(), personaProfile('slow-prof', '慢档位人设', { read: 'off' }, { contract: true })],
    sessions: { root: 'root-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-race-release', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })
    // 先有一个已生效的 root-prof 运行时,验证 release 同步撤掉的是它。
    await service.assign('sub-race-release', 'root-prof')
    assert.deepEqual(sub.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['pwsh'] }])
    assert.equal(sub.preSteps.length, 1)

    let openGate
    const gate = new Promise((resolve) => { openGate = resolve })
    let assembleCalls = 0
    host.ctx.systemPrompt.assemble = async () => {
      assembleCalls += 1
      await gate
      return { sections: [], contexts: [] }
    }

    const pending = service.assign('sub-race-release', 'slow-prof')
    await waitFor(() => assembleCalls >= 1)
    service.release('sub-race-release')
    // release 不等队列:当场清指派与旧运行时。
    assert.equal(service.assignmentOf('sub-race-release'), null)
    assert.equal(service.currentProfileOf('sub-race-release'), null)
    assert.equal(sub.restricts.every((record) => record.disposed), true, '旧 restrict 立即撤销')
    assert.equal(sub.preSteps.length, 0, '旧通道过滤器立即撤销')

    openGate()
    await pending
    // 旧 assign 回来后不得把慢档位的人设/restrict 留在运行时,也不得留下 applied。
    assert.equal(sub.restricts.every((record) => record.disposed), true, '刚套上的 restrict 被回收')
    assert.equal(profileSectionsOf(sub).every((record) => record.disposed), true, '刚注册的人设段被回收')
    assert.equal(sub.preSteps.length, 0)
    assert.equal(service.currentProfileOf('sub-race-release'), null, '不留僵尸 applied')
    await waitFor(() => !('sub-race-release' in (readStateFile(home).assignments ?? {})))
  })
})

test('LRU 淘汰也取消在途 assign:被挤掉的会话恢复后撤销刚套上的运行时,不留僵尸 applied', async () => {
  const assignments = { victim: 'root-prof' }
  for (let index = 0; index < ASSIGNMENTS_LIMIT - 1; index += 1) assignments[`old-${index}`] = 'root-prof'
  assert.equal(Object.keys(assignments).length, ASSIGNMENTS_LIMIT)
  await withHome({
    lastUsedId: 'root-prof',
    profiles: [...profiles(), personaProfile('slow-prof', '慢档位人设', { read: 'off' }, { contract: true })],
    sessions: { root: 'root-prof' },
    assignments,
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const victim = createAgent(host, 'victim', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: victim.agent })
    assert.deepEqual(victim.restricts.map((record) => record.filter), [{ deny: ['pwsh'] }])

    let openGate
    const gate = new Promise((resolve) => { openGate = resolve })
    let assembleCalls = 0
    host.ctx.systemPrompt.assemble = async () => {
      assembleCalls += 1
      await gate
      return { sections: [], contexts: [] }
    }

    const pending = service.assign('victim', 'slow-prof')
    await waitFor(() => assembleCalls >= 1)
    // victim 刚被写到 LRU 尾部;再写满一整轮新会话后它成为最旧条目并被淘汰。
    for (let index = 0; index < ASSIGNMENTS_LIMIT; index += 1) await service.assign(`new-${index}`, 'sub-prof')
    assert.equal(service.assignmentOf('victim'), null, 'victim 已被 LRU 淘汰')
    assert.equal(victim.restricts.every((record) => record.disposed), true, '淘汰时立即撤旧运行时')
    assert.equal(victim.preSteps.length, 0)

    openGate()
    await pending
    assert.equal(victim.restricts.every((record) => record.disposed), true, '旧 assign 回来撤销刚套上的 restrict')
    assert.equal(profileSectionsOf(victim).every((record) => record.disposed), true, '也撤销刚注册的人设段')
    assert.equal(victim.preSteps.length, 0)
    assert.equal(service.currentProfileOf('victim'), null, '不留僵尸 applied')
    assert.equal(baselineTextOf(victim, 'session-context-config:contract'), '', 'baseline 回退根档位')
    await waitFor(() => readStateFile(home).assignments.victim === undefined)
  })
})

test('live 重指派 A→B 成功:不残留 A 的 restrict 与人设段', async () => {
  await withHome({
    lastUsedId: 'root-prof',
    profiles: [...profiles(), personaProfile('b-prof', 'B 人设', { pwsh: 'off' }, { contract: true })],
    sessions: { root: 'root-prof' },
    assignments: { 'sub-live': 'sub-prof' },
  }, async () => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-live', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })
    assert.deepEqual(sub.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(sub.sections.find((record) => record.section.name === 'deployment:persona-prefix' && !record.disposed)?.section.text, '子代理人设')

    await service.assign('sub-live', 'b-prof')
    assert.deepEqual(sub.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['pwsh'] }], '只留 B 的 restrict')
    assert.equal(sub.restricts.find((record) => record.filter.deny.includes('read'))?.disposed, true, 'A 的 restrict 已撤')
    const activePersonas = sub.sections.filter((record) => record.section.name === 'deployment:persona-prefix' && !record.disposed)
    assert.equal(activePersonas.length, 1)
    assert.equal(activePersonas[0].section.text, 'B 人设')
    assert.equal(sub.sections.filter((record) => record.section.text === '子代理人设' && record.disposed).length, 1, 'A 的人设段已撤')
    assert.equal(baselineTextOf(sub, 'session-context-config:contract'), BASELINE_TEXT.contract)
    assert.equal(service.assignmentOf('sub-live'), 'b-prof')
    assert.equal(service.currentProfileOf('sub-live')?.id, 'b-prof')
  })
})

test('live 重指派到注册阶段抛错的档位:半注册项全部撤销、applied 不更新、指派不回滚', async () => {
  const badProfile = personaProfile('bad-prof', '坏档位人设', { read: 'defer', pwsh: 'off' })
  badProfile.prompt = {
    prefix: { enabled: true, override: true, text: '坏档位人设' },
    suffix: { enabled: true, override: true, text: '坏档位后缀' },
  }
  await withHome({
    lastUsedId: 'root-prof',
    profiles: [...profiles(), badProfile],
    sessions: { root: 'root-prof' },
    assignments: { 'sub-live': 'sub-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root', {})
    const sub = createAgent(host, 'sub-live', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: root.agent })
    await created({ agent: sub.agent })
    assert.deepEqual(sub.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['read'] }])

    // 第 2 次 systemPrompt.section 抛错:人设 prefix 已注册、suffix 注册失败 → 注册阶段中断。
    const originalSection = sub.agent.ctx.systemPrompt.section
    let sectionCalls = 0
    sub.agent.ctx.systemPrompt.section = (section) => {
      sectionCalls += 1
      if (sectionCalls === 2) throw new Error('模拟 section 注册失败')
      return originalSection(section)
    }
    await assert.rejects(service.assign('sub-live', 'bad-prof'), /模拟 section 注册失败/)
    assert.ok(sectionCalls >= 2)
    // 半注册的 restrict、延迟占位、已注册的人设段都被撤销(连同 A 的旧运行时)。
    assert.equal(sub.restricts.every((record) => record.disposed), true, '新旧 restrict 都已撤销')
    assert.equal(sub.registers.every((record) => record.disposed), true, '延迟占位已撤销')
    assert.equal(host.state.shadows.length, 0, '宿主工具表不留占位')
    assert.equal(profileSectionsOf(sub).every((record) => record.disposed), true, '旧人设与失败前注册的人设段都已撤销')
    assert.equal(sub.sections.filter((record) => record.section.text === '坏档位人设').length, 1, '失败前确实注册了一部分(现已被回滚)')
    // 指派不回滚;applied 不更新(当前档位回退解析到刚写的指派)。
    assert.equal(service.assignmentOf('sub-live'), 'bad-prof')
    assert.equal(service.currentProfileOf('sub-live')?.id, 'bad-prof')
    await waitFor(() => readStateFile(home).assignments['sub-live'] === 'bad-prof')

    // 错误后同一会话的串行队列仍可用:修好 section 后再指派正常落地。
    sub.agent.ctx.systemPrompt.section = originalSection
    await service.assign('sub-live', 'sub-prof')
    assert.deepEqual(sub.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['read'] }])
    assert.equal(sub.sections.find((record) => record.section.name === 'deployment:persona-prefix' && !record.disposed)?.section.text, '子代理人设')
    assert.equal(service.currentProfileOf('sub-live')?.id, 'sub-prof')
  })
})

// ---------------------------------------------------------------------------
// setRootProfile:根会话档位写入(协议 v1 增量方法)
// ---------------------------------------------------------------------------

test('setRootProfile:冷会话写 sessions 记录并防抖落盘,无 live 时不调 applyTo,不改工作区默认档位', async () => {
  const workspace = workspaceKey('D:/work/a')
  await withHome({
    profiles: profiles(),
    lastUsedId: 'plain-prof',
    lastUsedByWorkspace: { [workspace]: 'plain-prof' },
  }, async (home) => {
    const { service } = setupHost()
    assert.equal(service.protocolVersion, 1, '新增方法不改变协议版本')
    assert.equal(typeof service.setRootProfile, 'function')
    await service.setRootProfile('cold-root', 'root-prof')
    assert.equal(service.currentProfileOf('cold-root')?.id, 'root-prof')
    assert.equal(service.assignmentOf('cold-root'), null, '不写显式指派')
    await waitFor(() => readStateFile(home).sessions['cold-root'] === 'root-prof')
    const saved = readStateFile(home)
    assert.equal(saved.lastUsedId, 'plain-prof', '不改全局默认档位')
    assert.deepEqual(saved.lastUsedByWorkspace, { [workspace]: 'plain-prof' }, '不改工作区默认档位')
    assert.deepEqual(saved.assignments, {})
  })

  // 没有 live Agent:只写记录并排期落盘,不调用 applyTo。
  const state = serviceState()
  const { service, calls } = directService(state)
  await service.setRootProfile('cold-direct', 'sub-prof')
  assert.equal(state.sessions['cold-direct'], 'sub-prof')
  assert.equal(calls.persisted, 1, 'persistSoon 被调用一次')
  assert.deepEqual(calls.applied, [], '无 live Agent 不调用 applyTo')
  assert.equal(service.currentProfileOf('cold-direct')?.id, 'sub-prof')
})

test('setRootProfile:live 根 Agent 写记录并立即 applyTo,currentProfileOf 反映设定档位', async () => {
  await withHome({ profiles: profiles(), sessions: { 'root-live': 'plain-prof' } }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root-live', { cwd: 'D:/work/a' })
    await created({ agent: root.agent })
    assert.deepEqual(root.restricts, [], '初始 plain-prof 不隐藏工具')

    await service.setRootProfile('root-live', 'root-prof')

    assert.deepEqual(root.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['pwsh'] }])
    assert.equal(service.currentProfileOf('root-live')?.id, 'root-prof')
    assert.equal(service.assignmentOf('root-live'), null)
    await waitFor(() => readStateFile(home).sessions['root-live'] === 'root-prof')
    const saved = readStateFile(home)
    assert.equal(saved.lastUsedId, 'none', 'setRootProfile 不改全局默认档位')
    assert.deepEqual(saved.lastUsedByWorkspace, {}, 'setRootProfile 不改工作区默认档位')
  })
})

test('setRootProfile:live 非根子代理拒绝,不写 sessions、不落盘、不 applyTo', async () => {
  await withHome({ profiles: profiles() }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const sub = createAgent(host, 'sub-live', { origin: 'subagent', parentSession: 'root' })
    await created({ agent: sub.agent })

    await assert.rejects(service.setRootProfile('sub-live', 'sub-prof'), (error) => {
      assert.equal(error.code, 'SESSION_CONTEXT_INVALID_ARGS')
      assert.ok(error instanceof Error)
      return true
    })
    assert.equal(service.currentProfileOf('sub-live'), null)
    assert.deepEqual(sub.restricts, [], '拒绝时不套用档位')
    // 经过一个防抖窗口后确认没有被拒绝的调用排期落盘。
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal('sub-live' in (readStateFile(home).sessions ?? {}), false, '拒绝时不得写 sessions 记录')
  })

  // 直接断言 persistSoon 与 applyTo 都没被调用。
  const state = serviceState()
  const sub = { sessionId: 'sub-direct', session: { id: 'sub-direct', header: { origin: 'subagent', parentSession: 'root' } } }
  const { service, calls } = directService(state, { liveAgents: { 'sub-direct': sub } })
  await assert.rejects(service.setRootProfile('sub-direct', 'sub-prof'), (error) => error.code === 'SESSION_CONTEXT_INVALID_ARGS')
  assert.deepEqual(state.sessions, {})
  assert.equal(calls.persisted, 0, '拒绝时不调用 persistSoon')
  assert.deepEqual(calls.applied, [], '拒绝时不调用 applyTo')
  assert.equal(service.assignmentOf('sub-direct'), null)
})

test('setRootProfile:非法 sessionId 抛 INVALID_ARGS,未知/空/非字符串 profileId 抛 UNKNOWN_PROFILE,且不写记录', async () => {
  const state = serviceState()
  const { service, calls } = directService(state)
  const expectCode = async (sessionId, profileId, code) => {
    await assert.rejects(service.setRootProfile(sessionId, profileId), (error) => {
      assert.equal(error.code, code)
      assert.ok(error instanceof Error)
      return true
    })
  }
  await expectCode('s1', 'ghost', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('s1', '', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('s1', '   ', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('s1', 42, 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('s1', null, 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('', 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('   ', 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('__proto__', 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('s'.repeat(SESSION_ID_LIMIT + 1), 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  assert.deepEqual(state.sessions, {}, '校验失败不写记录')
  assert.equal(calls.persisted, 0)
  assert.deepEqual(calls.applied, [])
  assert.equal(service.currentProfileOf('s1'), null)
})

test("setRootProfile('none') 清除记录:sessions 写成 none、currentProfileOf 返回 null", async () => {
  await withHome({ profiles: profiles(), sessions: { 'root-clear': 'root-prof' } }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root-clear', {})
    await created({ agent: root.agent })
    assert.deepEqual(root.restricts.filter((record) => !record.disposed).map((record) => record.filter), [{ deny: ['pwsh'] }])
    assert.equal(service.currentProfileOf('root-clear')?.id, 'root-prof')

    await service.setRootProfile('root-clear', 'none')

    assert.equal(root.restricts.every((record) => record.disposed), true, '清除时撤销 live 根 Agent 的运行时套用')
    assert.equal(service.currentProfileOf('root-clear'), null)
    await waitFor(() => readStateFile(home).sessions['root-clear'] === 'none')
    assert.equal(service.assignmentOf('root-clear'), null)

    // 冷会话写 none:只写记录,currentProfileOf 同样返回 null。
    await service.setRootProfile('cold-none', 'none')
    assert.equal(service.currentProfileOf('cold-none'), null)
    await waitFor(() => readStateFile(home).sessions['cold-none'] === 'none')
  })
})

test('setRootProfile:不改 lastUsedId 与 lastUsedByWorkspace(与面板切换不同)', async () => {
  const workspace = workspaceKey('D:/work/a')
  await withHome({
    profiles: profiles(),
    lastUsedId: 'plain-prof',
    lastUsedByWorkspace: { [workspace]: 'plain-prof' },
    sessions: { 'root-live': 'plain-prof' },
  }, async (home) => {
    const { host, service } = setupHost()
    const created = await createdOf(host)
    const root = createAgent(host, 'root-live', { cwd: 'D:/work/a' })
    await created({ agent: root.agent })

    await service.setRootProfile('root-live', 'root-prof')
    await waitFor(() => readStateFile(home).sessions['root-live'] === 'root-prof')
    let saved = readStateFile(home)
    assert.equal(saved.lastUsedId, 'plain-prof', 'live 根路径不改全局默认档位')
    assert.deepEqual(saved.lastUsedByWorkspace, { [workspace]: 'plain-prof' }, 'live 根路径不改工作区默认档位')

    await service.setRootProfile('cold-root', 'sub-prof')
    await waitFor(() => readStateFile(home).sessions['cold-root'] === 'sub-prof')
    saved = readStateFile(home)
    assert.equal(saved.lastUsedId, 'plain-prof', '冷会话路径不改全局默认档位')
    assert.deepEqual(saved.lastUsedByWorkspace, { [workspace]: 'plain-prof' }, '冷会话路径不改工作区默认档位')
    assert.equal(service.currentProfileOf('root-live')?.id, 'root-prof')
    assert.equal(service.currentProfileOf('cold-root')?.id, 'sub-prof')
  })
})

test('setRootProfile:sessions 记录按 SESSIONS_LIMIT 有界,超限淘汰最旧', async () => {
  const state = serviceState()
  const { service, calls } = directService(state)
  for (let index = 0; index < SESSIONS_LIMIT; index += 1) {
    await service.setRootProfile(`s-${String(index).padStart(4, '0')}`, 'root-prof')
  }
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  await service.setRootProfile('s-overflow', 'sub-prof')
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  assert.equal(state.sessions['s-0000'], undefined, '超限淘汰最旧')
  assert.equal(state.sessions['s-0001'], 'root-prof', '保留较新的记录')
  assert.equal(state.sessions['s-overflow'], 'sub-prof')
  assert.equal(service.currentProfileOf('s-0000'), null)
  assert.equal(service.currentProfileOf('s-overflow')?.id, 'sub-prof')
  assert.equal(calls.persisted, SESSIONS_LIMIT + 1)
})

test('setRootProfile:applyTo 抛错原样向上传播,记录保留不回滚', async () => {
  await withHome({ profiles: profiles() }, async (home) => {
    const { host, service } = setupHost()
    const broken = createAgent(host, 'broken-root', {})
    broken.agent.ctx = null

    await assert.rejects(service.setRootProfile('broken-root', 'root-prof'), /agent 没有可用的 ctx/)
    assert.equal(service.currentProfileOf('broken-root')?.id, 'root-prof', '记录已写入(applied 未更新时回落 sessions)')
    assert.equal(service.assignmentOf('broken-root'), null)
    await waitFor(() => readStateFile(home).sessions['broken-root'] === 'root-prof')
  })
})

test('setRootProfile:只写根 sessions 记录,assignments 与 assignmentOf 不受影响,currentProfileOf 反映设定档位', async () => {
  const state = serviceState({ assignments: { 'sub-existing': 'sub-prof' } })
  const { service, calls } = directService(state)
  await service.setRootProfile('root-x', 'root-prof')
  assert.deepEqual(state.assignments, { 'sub-existing': 'sub-prof' }, '不碰 assignments')
  assert.equal(service.assignmentOf('root-x'), null, '不写显式指派')
  assert.equal(service.assignmentOf('sub-existing'), 'sub-prof')
  assert.equal(service.currentProfileOf('root-x')?.id, 'root-prof')
  assert.equal(service.currentProfileOf('sub-existing')?.id, 'sub-prof')
  assert.equal(calls.persisted, 1)
  assert.deepEqual(calls.applied, [])
})
