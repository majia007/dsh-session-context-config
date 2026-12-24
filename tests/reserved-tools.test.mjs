/**
 * 宿主保留名（run_code）、tool_search 自动显隐、restrict 失败降级与 dispose 中断应用回归。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFER, OFF, SEARCH_TOOL_NAME } from '../src/host/constants.ts'
import { createProfileRuntime } from '../src/host/profiles.ts'

const RESERVED = 'run_code'
const ORDINARY = 'some_other_tool'

function bigTool(name) {
  return {
    name,
    description: `${name} 的完整描述第一句，说清它做什么。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
  }
}

function makeProfile(overrides = {}) {
  const slot = () => ({ enabled: true, override: false, text: '' })
  return {
    id: 'p',
    name: 'p',
    description: '',
    prompt: { prefix: slot(), suffix: slot() },
    contexts: {},
    sections: {},
    baseline: {},
    channels: {},
    groups: {},
    servers: {},
    tools: {},
    summaries: {},
    ...overrides,
  }
}

function makeRuntime({ profiles = [], definitions = [], assemble } = {}) {
  const notes = []
  const ctx = {
    get: () => undefined,
    tools: { register: () => () => {} },
    systemPrompt: { assemble: assemble ?? (async () => ({ sections: [], contexts: [] })) },
  }
  const runtime = createProfileRuntime(ctx, { state: { profiles, sessions: {} } }, {
    sessionIdOf: () => 's1',
    sessionOf: () => ({ id: 's1', header: {} }),
    definitionsOf: () => definitions,
    visibleSchemas: () => [],
  }, (source, error) => notes.push({ source, message: String(error?.message ?? error) }))
  return { runtime, notes }
}

test('planFor: 跳过保留名 run_code，且按有无其它延迟工具自动显隐 tool_search', () => {
  const { runtime } = makeRuntime()
  const definitions = [bigTool(RESERVED), bigTool(ORDINARY), bigTool(SEARCH_TOOL_NAME)]

  // other 关闭：普通工具隐藏、保留名跳过；无延迟工具 → tool_search 隐藏。
  const off = runtime.planFor(makeProfile({ groups: { other: OFF }, tools: { [RESERVED]: OFF } }), definitions)
  assert.equal(off.hidden.includes(RESERVED), false)
  assert.equal(off.hidden.includes(ORDINARY), true)
  assert.equal(off.hidden.includes(SEARCH_TOOL_NAME), true)

  // other 延迟：普通工具延迟、保留名不延迟；有延迟工具 → tool_search 完整保留（不隐藏不延迟）。
  const deferred = runtime.planFor(makeProfile({ groups: { other: DEFER }, tools: { [RESERVED]: OFF } }), definitions)
  assert.equal(deferred.deferred.has(RESERVED), false)
  assert.equal(deferred.deferred.has(ORDINARY), true)
  assert.equal(deferred.deferred.has(SEARCH_TOOL_NAME), false)
  assert.equal(deferred.hidden.includes(SEARCH_TOOL_NAME), false)

  // other 关闭但 mcp 延迟：tool_search 自动规则不受 other:off 影响。
  const mcpDeferred = runtime.planFor(
    makeProfile({ groups: { mcp: DEFER, other: OFF } }),
    [bigTool('mcp__srv__call'), bigTool(SEARCH_TOOL_NAME)],
  )
  assert.equal(mcpDeferred.deferred.has('mcp__srv__call'), true)
  assert.equal(mcpDeferred.hidden.includes(SEARCH_TOOL_NAME), false)
})

test('applyTo: restrict 抛错降级为不裁并记诊断，其余注册照常落地', async () => {
  const sections = []
  const { runtime, notes } = makeRuntime({
    profiles: [makeProfile({
      groups: { other: OFF },
      prompt: { prefix: { enabled: true, override: true, text: '我的人设' }, suffix: { enabled: true, override: false, text: '' } },
    })],
    definitions: [bigTool(ORDINARY)],
  })
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      tools: {
        restrict() { throw new Error('restrict rejected') },
        register: () => () => {},
      },
      systemPrompt: {
        section(section) { sections.push(section); return () => {} },
        context: () => () => {},
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }

  await runtime.applyTo(agent, 'p')
  assert.equal(notes.filter((entry) => entry.source === 'restrict').length, 1)
  assert.ok(runtime.applied.get('s1'))
  assert.equal(sections.some((s) => s.name === 'deployment:persona-prefix' && s.text === '我的人设'), true)
})

test('applyTo: dispose 之后（含 await assemble 等待期间）中止迟到注册', async () => {
  let releaseProbe
  const gate = new Promise((resolve) => { releaseProbe = resolve })
  const sections = []
  const { runtime } = makeRuntime({
    profiles: [makeProfile({
      prompt: { prefix: { enabled: true, override: true, text: '我的人设' }, suffix: { enabled: true, override: false, text: '' } },
    })],
    assemble: async () => { await gate; return { sections: [], contexts: [] } },
  })
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      tools: { register: () => () => {} },
      systemPrompt: {
        section(section) { sections.push(section); return () => {} },
        context: () => () => {},
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }

  const inFlight = runtime.applyTo(agent, 'p')
  runtime.dispose()
  releaseProbe()
  const plan = await inFlight
  assert.deepEqual(plan.hidden, [])
  assert.equal(sections.length, 0)
  assert.equal(runtime.applied.size, 0)

  await runtime.applyTo(agent, 'p')
  assert.equal(sections.length, 0)
})
