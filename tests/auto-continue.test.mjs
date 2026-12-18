import { createSessionHistory } from '../src/host/session-history.ts'
/**
 * 输出截断自动续轮的接线回归:session/event 的 turn/end + agents.get + followup。
 *
 * 纯计数规则在 max-tokens-continue.test.mjs 里单独钉;这里用最小假 ctx 固定接线契约:
 * 事件判据、session 对象身份校验、档位开关门控、根会话限制、followup 消息形状、
 * 排队输入优先、续轮消息不进注入清单。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { AUTO_CONTINUE_SOURCE, AUTO_CONTINUE_TEXT } from '../src/host/max-tokens-continue.ts'
import { createInjectedMessages } from '../src/host/injected.ts'

/** 写档位状态(开关值由参数定)并跑 apply,返回触发事件的助手。 */
function setup({ autoContinue, origin, assignments } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'scc-autocontinue-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 5,
    lastUsedId: 'demo',
    profiles: [{
      id: 'demo', name: 'Demo', description: '',
      prompt: {}, contexts: {}, sections: {}, channels: {},
      groups: {}, servers: {}, tools: {}, summaries: {},
      baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
      autoContinueOnMaxTokens: autoContinue,
    }],
    sessions: { s1: 'demo' },
    assignments: assignments ?? {},
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const events = new Map()
  const agentCtx = {
    on() { return () => {} },
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: { section: () => () => {}, context: () => () => {}, getSectionOrder: () => 0, getContextOrder: () => 0 },
  }
  // session 对象与 agent.session 必须同一引用(真机里 agents.get(id).session 就是事件里的 session)。
  const session = { id: 's1', header: origin === undefined ? {} : { origin } }
  const followups = []
  const agent = {
    id: 's1', sessionId: 's1', session, ctx: agentCtx,
    followup(message) { followups.push(message) },
  }
  const ctx = {
    get(name) { return name === 'sessions' ? { get: () => null } : undefined },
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
    inject(_names, callback) { callback({ get: () => undefined, effect: () => () => {} }) },
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
    agents: { list: () => [agent], get: (id) => id === 's1' ? agent : undefined, turnBoundaryOf: () => ({ lastTurn: 1 }) },
    systemPrompt: { section: () => () => {}, assemble: async () => ({ sections: [], contexts: [] }), refreshContext: (a) => a },
  }
  apply(ctx)
  const listener = events.get('session/event')?.[0]?.listener
  assert.equal(typeof listener, 'function', '没有注册 session/event 监听器')

  return {
    agent, session, followups,
    emit(reason, sessionArg = session) {
      listener(sessionArg, { type: 'turn/end', data: { turn: 1, reason: { kind: reason } } })
    },
    emitEvent(type) {
      listener(session, { type, data: {} })
    },
    cleanup() {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    },
  }
}

test('开关开启:连续前两次超长续轮,第三次停;中间正常结束清零后再次超长又续', () => {
  const t = setup({ autoContinue: true })
  try {
    t.emit('max-tokens')
    t.emit('max-tokens')
    assert.equal(t.followups.length, 2, '前两次超长各续一轮')
    t.emit('max-tokens')
    assert.equal(t.followups.length, 2, '连续第三次超长不再续')

    t.emit('completed') // 正常结束清零
    t.emit('max-tokens')
    assert.equal(t.followups.length, 3, '清零后重新计,又续一轮')
  } finally {
    t.cleanup()
  }
})

test('followup 消息形状:user 角色 + 自有 source + 「继续」正文 + 稳定 id', () => {
  const t = setup({ autoContinue: true })
  try {
    t.emit('max-tokens')
    assert.equal(t.followups.length, 1)
    const message = t.followups[0]
    assert.equal(message.role, 'user')
    assert.deepEqual(message.content, [{ type: 'text', text: AUTO_CONTINUE_TEXT }])
    assert.deepEqual(message.source, { kind: AUTO_CONTINUE_SOURCE })
    assert.equal(typeof message.id, 'string')
    assert.ok(message.id.length > 0)
  } finally {
    t.cleanup()
  }
})

test('开关关闭:超长不续轮', () => {
  const t = setup({ autoContinue: false })
  try {
    t.emit('max-tokens')
    t.emit('max-tokens')
    assert.equal(t.followups.length, 0)
  } finally {
    t.cleanup()
  }
})

test('子代理会话不续轮', () => {
  const t = setup({ autoContinue: true, origin: 'subagent' })
  try {
    t.emit('max-tokens')
    assert.equal(t.followups.length, 0)
  } finally {
    t.cleanup()
  }
})

test('显式指派的子代理也不自动续轮:自动续轮仍是根专属逻辑', () => {
  const t = setup({ autoContinue: true, origin: 'subagent', assignments: { s1: 'demo' } })
  try {
    t.emit('max-tokens')
    assert.equal(t.followups.length, 0)
  } finally {
    t.cleanup()
  }
})

test('非 turn/end 事件与 session 身份不符都不续轮', () => {
  const t = setup({ autoContinue: true })
  try {
    t.emitEvent('turn/start') // 事件类型不对
    assert.equal(t.followups.length, 0)
    // session 对象不是 agent.session 那个引用 → registry 拿到同一 agent 但 session 不同,不续。
    t.emit('max-tokens', { id: 's1', header: {} })
    assert.equal(t.followups.length, 0, 'session 身份不符不续')
  } finally {
    t.cleanup()
  }
})

test('已有排队的下一轮输入时不追加续轮,那一轮由排队输入接着跑', () => {
  const t = setup({ autoContinue: true })
  try {
    t.agent.inbox = { nextTurn: [{ id: 'queued-user-message' }] }
    t.emit('max-tokens')
    assert.equal(t.followups.length, 0, '有排队输入就不插队续轮')
    // 排队清空后的下一次超长照常续轮(上一次超长已计入,这是连续第 2 次)。
    t.agent.inbox = { nextTurn: [] }
    t.emit('max-tokens')
    assert.equal(t.followups.length, 1)
  } finally {
    t.cleanup()
  }
})

test('续轮消息不进「其他注入消息」清单:归自己的开关管,不做成可关闭的通道', () => {
  const injected = createInjectedMessages()
  injected.observe([
    { role: 'user', source: { kind: AUTO_CONTINUE_SOURCE }, content: [{ type: 'text', text: AUTO_CONTINUE_TEXT }] },
    { role: 'user', source: { kind: 'other-plugin' }, content: [{ type: 'text', text: '别的插件注入' }] },
  ], 'demo')
  assert.deepEqual(injected.list('demo').map((entry) => entry.kind), ['other-plugin'])
})

test('中止的子代理在 turn/end 留下最后一轮状态，不触发续轮', () => {
  const t = setup({ autoContinue: true, origin: 'subagent' })
  try {
    t.emit('aborted')
    assert.equal(createSessionHistory().read('s1')?.subagent, true)
    assert.deepEqual(t.followups, [])
  } finally {
    t.cleanup()
  }
})
