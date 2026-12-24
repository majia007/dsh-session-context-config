/**
 * 根会话判定回归:宿主没有 `ctx.agents.roots()`。
 *
 * 旧实现每次都调它,rc.1 / rc.2 的 AgentRegistry 都没有这个方法 —— 调用即 TypeError、
 * 被 catch 吞掉后恒返回 true,档位与通道过滤因此套到了子代理头上(线上日志里 792 次
 * "ctx.agents.roots is not a function")。
 *
 * 契约:子代理按会话头 `origin: 'subagent'` 判定;fork 会话带 parentSession 但没有
 * origin,仍是根会话;拿不到会话信息时保守按根处理。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createSessionKit } from '../src/host/sessions.ts'

function createKit() {
  const notes = []
  const ctx = {
    get: () => undefined,
    agents: {
      list: () => [],
      turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0, lastStepStartSeq: null }),
      // 旧实现会调它:宿主没有这个方法,谁调谁抛。新实现一次都不该碰。
      roots: () => { throw new TypeError('ctx.agents.roots is not a function') },
    },
    tools: { schemas: () => [], definitions: () => [] },
  }
  return { sessions: createSessionKit(ctx, (source, error) => notes.push({ source, error })), notes }
}

const agentWith = (header) => ({ id: 'agent-1', session: { id: 'session-1', header } })

test('isRootAgent:子代理(origin=subagent)不是根会话', () => {
  const { sessions, notes } = createKit()
  assert.equal(sessions.isRootAgent(agentWith({ origin: 'subagent' })), false)
  assert.deepEqual(notes, [], '不得再调用不存在的 agents.roots')
})

test('isRootAgent:fork 会话与普通会话都是根会话', () => {
  const { sessions } = createKit()
  assert.equal(sessions.isRootAgent(agentWith({ parentSession: 'parent' })), true, 'fork 不是子代理')
  assert.equal(sessions.isRootAgent(agentWith({ cwd: 'C:/work' })), true)
})

test('isRootAgent:拿不到会话信息时保守按根处理', () => {
  const { sessions } = createKit()
  assert.equal(sessions.isRootAgent(undefined), true)
  assert.equal(sessions.isRootAgent({ id: 'agent-1' }), true)
  assert.equal(sessions.isRootAgent({ id: 'agent-1', session: { id: 'session-1' } }), true)
})

test('rootSessionIdOf: 多层委派树追溯到根、支持防环/自指/限深 32 与 agentFor 回退', () => {
  const sessionsMap = new Map([
    ['root', { id: 'root', header: {} }],
    ['mid', { id: 'mid', header: { origin: 'subagent', parentSession: 'root' } }],
    ['cycle-a', { id: 'cycle-a', header: { origin: 'subagent', parentSession: 'cycle-b' } }],
    ['cycle-b', { id: 'cycle-b', header: { origin: 'subagent', parentSession: 'cycle-a' } }],
    ['self', { id: 'self', header: { origin: 'subagent', parentSession: 'self' } }],
  ])
  for (let i = 1; i <= 34; i += 1) {
    sessionsMap.set(`d-${i}`, { id: `d-${i}`, header: { origin: 'subagent', parentSession: `d-${i - 1}` } })
  }
  sessionsMap.set('d-0', { id: 'd-0', header: {} })

  // live 仅挂 fallback，模拟 sessions 服务缺失但 agentFor 仍持有父会话的场景
  const liveFallback = { id: 'live-parent', session: { id: 'live-parent', header: {} } }
  const ctx = {
    get: (name) => (name === 'sessions' ? { get: (id) => sessionsMap.get(id) } : undefined),
    agents: { list: () => [liveFallback] },
    tools: {},
  }
  const kit = createSessionKit(ctx, () => {})

  assert.equal(kit.rootSessionIdOf({ session: { id: 'leaf', header: { origin: 'subagent', parentSession: 'mid' } } }), 'root')
  assert.equal(kit.rootSessionIdOf({ session: { id: 'leaf2', header: { origin: 'subagent', parentSession: 'live-parent' } } }), 'live-parent')
  assert.equal(kit.rootSessionIdOf({ session: { id: 'cycle-a', header: { origin: 'subagent', parentSession: 'cycle-b' } } }), null)
  assert.equal(kit.rootSessionIdOf({ session: { id: 'self', header: { origin: 'subagent', parentSession: 'self' } } }), null)
  assert.equal(kit.rootSessionIdOf({ session: { id: 'd-34', header: { origin: 'subagent', parentSession: 'd-33' } } }), null)
  assert.equal(kit.rootSessionIdOf({ session: { id: 'd-32', header: { origin: 'subagent', parentSession: 'd-31' } } }), 'd-0')
  assert.equal(kit.rootSessionIdOf({ session: { id: 'orphan', header: { origin: 'subagent', parentSession: 'missing-parent' } } }), null, '断链返回 null')
  assert.equal(kit.rootSessionIdOf({ session: { id: 'fork', header: { parentSession: 'root' } } }), 'fork', 'fork 无 origin，自身即为根')
})
