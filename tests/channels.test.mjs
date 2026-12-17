/**
 * 通道过滤器的注册位置回归。
 *
 * time-context 属于 agent preset,在会话创建时挂载,并用 prepend 追加时间消息;
 * 它晚于插件的全局注册,会排到全局 pre-step 过滤器前面,导致关掉「注入时间采样」
 * 后仍漏进一条 time-context user 消息。过滤器必须在 agent/created 时按 agent
 * 再注册一次(prepend),才能包住预设插件。这里用最小假 ctx 固定这个契约。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'

/** 假 ctx:只实现 apply 实际用到的面,记录事件监听与 effect。 */
function fakeHost() {
  const events = new Map()
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: () => null }
      return undefined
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
      register: () => () => {},
      schemas: () => [],
      definitions: () => [],
      view: () => ({ restrictableNames: [] }),
    },
    agents: { list: () => [], roots: () => [], turnBoundaryOf: () => ({ lastTurn: 0 }) },
    systemPrompt: {
      section: () => () => {},
      assemble: async () => ({ sections: [], contexts: [] }),
      refreshContext: (assembly) => assembly,
    },
  }
  return { ctx, events }
}

function fakeAgent() {
  const registrations = []
  const ctx = {
    on(name, listener, options) {
      const registration = { name, listener, options }
      registrations.push(registration)
      return () => {
        const index = registrations.indexOf(registration)
        if (index >= 0) registrations.splice(index, 1)
      }
    },
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  const agent = { id: 's1', sessionId: 's1', session: { id: 's1', header: {} }, ctx }
  return { agent, registrations }
}

/** 写一份档位状态并跑一次 pre-step 过滤器;返回交给宿主的消息序列与落盘后的状态。 */
async function runFilter(profileExtra, messages) {
  const home = mkdtempSync(join(tmpdir(), 'scc-channels-'))
  const stateFile = join(home, 'session-context-config.json')
  writeFileSync(stateFile, JSON.stringify({
    version: 4,
    lastUsedId: 'demo',
    profiles: [{
      id: 'demo',
      name: 'Demo',
      description: '',
      prompt: {},
      contexts: {},
      sections: {},
      channels: {},
      groups: {},
      servers: {},
      tools: {},
      summaries: {},
      baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
      ...profileExtra,
    }],
    sessions: { s1: 'demo' },
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, events } = fakeHost()
    apply(ctx)

    const { agent, registrations } = fakeAgent()
    ctx.agents.roots = () => [agent]
    const created = events.get('agent/created')?.[0]?.listener
    assert.equal(typeof created, 'function')
    await created({ agent })

    // 关键契约:agent/created 时必须按 agent 注册 pre-step 过滤器,且 prepend。
    const channel = registrations.find((entry) => entry.name === 'agent/pre-step')
    assert.ok(channel, 'agent/created 里没有注册 agent/pre-step 过滤器')
    assert.equal(channel.options?.prepend, true)

    const result = await channel.listener({ agent }, async () => ({ kind: 'enter', messages }))
    return {
      messages: result.messages,
      // 决策走 persistNow(同步落盘),过滤器返回时文件里已经有记录。
      readState: () => JSON.parse(readFileSync(stateFile, 'utf8')),
    }
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
}

const kindsOf = (messages) => messages.map((message) => message.source.kind)

/** 带 role/content 的注入消息:决策与面板清单都只认这种形状(与真实请求一致)。 */
const injected = (kind, body = `${kind} 正文`) => ({ role: 'user', source: { kind }, content: [{ type: 'text', text: body }] })

test('通道关闭：agent 作用域过滤器包住后挂的 time-context，两类消息都被滤掉', async () => {
  const kinds = kindsOf((await runFilter(
    { channels: { workspaceInstructions: 'off', timeContext: 'off' } },
    [
      { source: { kind: 'user' } },
      { source: { kind: 'time-context' } },
      { source: { kind: 'agent-instructions' } },
    ],
  )).messages)
  assert.deepEqual(kinds, ['user'])
})

test('发送顺序：injectedFirst=true 按固定优先级前移起始上下文，时间采样/技能正文/用户消息保持原位', async () => {
  const messages = (await runFilter({ injectedFirst: true }, [
    { source: { kind: 'user' } },
    { source: { kind: 'skill-invocation' } },
    { source: { kind: 'runtime-context' } },
    { source: { kind: 'skill-catalog' } },
    { source: { kind: 'time-context' } },
    { source: { kind: 'agent-instructions', tag: 'base' } },
    { source: { kind: 'agent-instructions', tag: 'update' } },
    { source: { kind: 'subagent-settled' } },
  ])).messages
  // 前移顺序由 LEADING_CONTEXT_KINDS 固定(全局指令 → 技能目录 → 运行时快照),不看宿主
  // 给的先后;同类之间保持宿主顺序(指令的 baseline 与更新不能被换序)。时间采样每轮都变、
  // 前移没有收益还会把时间戳放到它所描述的消息之前;技能正文与运行期通知同宿主顺序。
  assert.deepEqual(messages.map((message) => `${message.source.kind}:${message.source.tag ?? ''}`), [
    'agent-instructions:base', 'agent-instructions:update', 'skill-catalog:', 'runtime-context:',
    'user:', 'skill-invocation:', 'time-context:', 'subagent-settled:',
  ])
})

test('发送顺序：没有用户消息的批次（工具续跑）不前移', async () => {
  const kinds = kindsOf((await runFilter({ injectedFirst: true }, [
    { source: { kind: 'subagent-settled' } },
    { source: { kind: 'runtime-context' } },
  ])).messages)
  assert.deepEqual(kinds, ['subagent-settled', 'runtime-context'])
})

test('发送顺序：默认（字段缺省）保持宿主顺序', async () => {
  const kinds = kindsOf((await runFilter({}, [
    { source: { kind: 'user' } },
    { source: { kind: 'agent-instructions' } },
  ])).messages)
  assert.deepEqual(kinds, ['user', 'agent-instructions'])
})

test('新发现的类型默认拦截：首次出现就挡下本次请求，并落盘一条关闭记录', async () => {
  const { messages, readState } = await runFilter(
    { autoBlockNewChannels: true },
    [injected('user', '人类输入'), injected('goal-round-driver')],
  )
  assert.deepEqual(kindsOf(messages), ['user'])
  assert.deepEqual(readState().profiles[0].channels, { 'goal-round-driver': 'off' })
})

test('新类型默认放行：照常进入请求，并落盘一条开启记录', async () => {
  const { messages, readState } = await runFilter(
    {},
    [injected('user', '人类输入'), injected('goal-round-driver')],
  )
  assert.deepEqual(kindsOf(messages), ['user', 'goal-round-driver'])
  assert.deepEqual(readState().profiles[0].channels, { 'goal-round-driver': 'on' })
})

test('已记录的以配置为准：开启默认拦截也不回改之前放行的 kind', async () => {
  const { messages, readState } = await runFilter(
    { autoBlockNewChannels: true, channels: { 'goal-round-driver': 'on' } },
    [injected('user', '人类输入'), injected('goal-round-driver')],
  )
  assert.deepEqual(kindsOf(messages), ['user', 'goal-round-driver'])
  assert.deepEqual(readState().profiles[0].channels, { 'goal-round-driver': 'on' })
})

test('已记录的以配置为准：关闭默认拦截也照旧拦下之前记录的 kind', async () => {
  const { messages, readState } = await runFilter(
    { channels: { 'goal-round-driver': 'off' } },
    [injected('user', '人类输入'), injected('goal-round-driver')],
  )
  assert.deepEqual(kindsOf(messages), ['user'])
  assert.deepEqual(readState().profiles[0].channels, { 'goal-round-driver': 'off' })
})

test('已知两条通道不进自动决策：默认拦截不会顺手关掉工作区指令/时间采样', async () => {
  const { messages, readState } = await runFilter(
    { autoBlockNewChannels: true },
    [injected('user', '人类输入'), injected('agent-instructions'), injected('time-context')],
  )
  assert.deepEqual(kindsOf(messages), ['user', 'agent-instructions', 'time-context'])
  assert.deepEqual(readState().profiles[0].channels, {})
})

test('子代理按根档位过滤，保留回传工具与运行消息，不为子代理落盘', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'scc-child-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const file = join(home, 'session-context-config.json')
  writeFileSync(file, JSON.stringify({
    version: 4, lastUsedId: 'legacy', sessions: { root: 'demo', other: 'legacy' },
    profiles: [{ id: 'legacy' }, {
      id: 'demo', inheritSubagents: true, autoBlockNewChannels: true,
      tools: { send_message: 'off', structured_output: 'off', read: 'off' },
      channels: { timeContext: 'off', 'subagent-settled': 'off', 'runtime-context': 'off' },
    }],
  }))
  const { ctx, events } = fakeHost()
  const nested = { id: 'mid', header: { origin: 'subagent', parentSession: 'root' } }
  ctx.get = name => name === 'sessions' ? { get: id => id === 'mid' ? nested : undefined } : undefined
  ctx.tools.view = () => ({ restrictableNames: ['read', 'send_message', 'structured_output'] })
  apply(ctx)
  const created = events.get('agent/created')[0].listener
  for (const parentSession of ['mid', 'other', 'missing']) {
    const { agent, registrations } = fakeAgent()
    agent.session.header = { origin: 'subagent', parentSession }
    let hidden = []
    agent.ctx.tools.restrict = ({ deny }) => {
      hidden = deny
      return () => { hidden = [] }
    }
    await created({ agent })
    const channel = registrations.find(item => item.name === 'agent/pre-step')
    if (parentSession === 'mid') {
      assert.deepEqual(hidden, ['read'])
      const messages = ['time-context', 'subagent-settled', 'runtime-context', 'unknown-task']
        .map(kind => ({ role: 'user', source: { kind }, content: kind }))
      const result = await channel.listener({ agent }, async () => ({ kind: 'enter', messages }))
      assert.deepEqual(result.messages, messages.slice(1))
    } else {
      assert.equal(channel, undefined)
      assert.deepEqual(hidden, [])
    }
    events.get('agent/disposed')[0].listener({ agent })
    assert.deepEqual(hidden, [])
  }
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).sessions, { root: 'demo', other: 'legacy' })
})
