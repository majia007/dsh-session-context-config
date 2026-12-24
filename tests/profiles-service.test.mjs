/**
 * 对外档位服务 `sessionContextProfiles`(协议 v1) 与状态 `assignments` 回归。
 * 直接调用 normalizeState / recordAssignment / releaseAssignment 与 createProfilesService，
 * 零磁盘 I/O、零定时器轮询。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ASSIGNMENTS_LIMIT, SESSIONS_LIMIT, VERSION } from '../src/host/constants.ts'
import { createProfilesService } from '../src/host/profiles-service.ts'
import {
  defaultState,
  normalizeState,
  recordAssignment,
  releaseAssignment,
  SESSION_ID_LIMIT,
  workspaceKey,
} from '../src/host/state.ts'

function sampleProfiles() {
  return [
    { id: 'root-prof', name: '根档位', description: '根默认', channels: { workspaceInstructions: 'off' } },
    { id: 'sub-prof', name: '子代理档位', description: '显式指派用', channels: { timeContext: 'off' } },
    { id: 'plain-prof', name: '普通档位', channels: {} },
  ]
}

function makeAgent(id, origin) {
  return {
    id,
    sessionId: id,
    session: { id, header: origin ? { origin, parentSession: 'root' } : {} },
  }
}

function directService(state, { liveAgents = {}, applyHook, onReleased } = {}) {
  const applied = new Map()
  const calls = { applied: [], released: [], persisted: 0, filtersEnsured: [], filtersReleased: [] }
  const service = createProfilesService({
    store: { state, persistSoon: () => { calls.persisted += 1 } },
    profiles: {
      applied,
      profileById: (id) => state.profiles.find((profile) => profile.id === id) ?? null,
      applyTo: async (agent, profileId, options) => {
        calls.applied.push({ sessionId: agent.sessionId, profileId })
        if (applyHook) await applyHook(agent, profileId, options)
        if (options?.shouldAbort?.()) return
        applied.set(agent.sessionId, { profileId, agent })
      },
      release: (agent) => {
        calls.released.push(agent.sessionId)
        applied.delete(agent.sessionId)
      },
    },
    kit: {
      agentFor: (id) => liveAgents[id] ?? null,
      isRootAgent: (agent) => (agent?.session?.header?.origin ?? null) !== 'subagent',
    },
    ensureChannelFilter: (agent) => calls.filtersEnsured.push(agent?.sessionId),
    releaseChannelFilter: (agent) => calls.filtersReleased.push(agent?.sessionId),
    onReleased,
  })
  return { service, applied, calls }
}

function serviceState(overrides = {}) {
  return { ...defaultState(), profiles: sampleProfiles(), ...overrides }
}

// ---------------------------------------------------------------------------
// 状态版本、v5→v6 拆组与 assignments LRU 归一化
// ---------------------------------------------------------------------------

test('状态归一化:v2–v6 可读，v5→v6 从 other 拆出 cua 且不覆盖已有 cua', () => {
  assert.equal(VERSION, 6)
  assert.deepEqual(defaultState().assignments, {})
  for (const version of [2, 3, 4, 5]) {
    const state = normalizeState({
      version,
      profiles: [{ id: 'mine', name: '我的档位', groups: { read: 'off' }, prompt: { enabled: true, override: true, text: '原样保留' } }],
      sessions: { s1: 'mine' },
    })
    assert.equal(state.version, 6)
    assert.deepEqual(state.assignments, {})
    assert.equal(state.profiles[0].name, '我的档位')
    assert.equal(state.profiles[0].prompt.prefix.text, '原样保留')
    assert.equal(state.sessions.s1, 'mine')
  }

  const split = normalizeState({
    version: 5,
    profiles: [
      { id: 'off', groups: { other: 'off' }, tools: { cua_run_code: 'off' } },
      { id: 'defer', groups: { other: 'defer', mcp: 'off' } },
      { id: 'custom', groups: { other: 'off', cua: 'defer' } },
    ],
  })
  assert.deepEqual(split.profiles[0].groups, { other: 'off', cua: 'off' })
  assert.deepEqual(split.profiles[0].tools, { cua_run_code: 'off' })
  assert.deepEqual(split.profiles[1].groups, { other: 'defer', mcp: 'off', cua: 'defer' })
  assert.deepEqual(split.profiles[2].groups, { other: 'off', cua: 'defer' })
  assert.deepEqual(normalizeState({ version: 6, profiles: [{ id: 'x', groups: { other: 'off' } }] }).profiles[0].groups, { other: 'off' })
})

test('assignments 归一化与 record/release: 非法条目丢弃、去空白、防原型污染、500 LRU 有界', () => {
  assert.equal(ASSIGNMENTS_LIMIT, 500)
  const filler = {}
  for (let i = 0; i < ASSIGNMENTS_LIMIT; i += 1) filler[`s-${String(i).padStart(4, '0')}`] = 'sub-prof'
  const longKey = 'x'.repeat(SESSION_ID_LIMIT + 1)
  const raw = JSON.parse(JSON.stringify({
    version: 5,
    profiles: [{ id: 'sub-prof', name: '子代理' }],
    assignments: {
      ...filler,
      '': 'sub-prof',
      blank: '',
      noneValue: 'none',
      ghost: 'ghost',
      malformed: 42,
      ' padded ': ' sub-prof ',
      [longKey]: 'sub-prof',
    },
  }))
  // 注入真实自有键 __proto__ 验证原型保护
  Object.defineProperty(raw.assignments, '__proto__', { value: 'sub-prof', enumerable: true, configurable: true })

  const normalized = normalizeState(raw)
  assert.equal(Object.keys(normalized.assignments).length, ASSIGNMENTS_LIMIT)
  assert.equal(normalized.assignments['s-0000'], undefined)
  assert.equal(normalized.assignments.padded, 'sub-prof')
  assert.equal(Object.hasOwn(normalized.assignments, '__proto__'), false)
  assert.equal(Object.getPrototypeOf(normalized.assignments), Object.prototype)
  for (const invalid of ['', 'blank', 'noneValue', 'ghost', 'malformed', longKey]) {
    assert.equal(normalized.assignments[invalid], undefined)
  }

  const state = serviceState()
  for (let i = 0; i < ASSIGNMENTS_LIMIT; i += 1) assert.deepEqual(recordAssignment(state, `s-${i}`, 'sub-prof'), [])
  assert.deepEqual(recordAssignment(state, 's-0', 'sub-prof'), [], '重复写入移至最新端')
  assert.deepEqual(recordAssignment(state, 's-new', 'sub-prof'), ['s-1'], '超限淘汰最旧')
  assert.equal(state.assignments['s-0'], 'sub-prof')
  assert.equal(state.assignments['s-1'], undefined)
  assert.deepEqual(recordAssignment(state, '__proto__', 'sub-prof'), [])
  assert.deepEqual(recordAssignment(state, longKey, 'sub-prof'), [])
  releaseAssignment(state, ' s-0 ')
  assert.equal(state.assignments['s-0'], undefined)
})

// ---------------------------------------------------------------------------
// createProfilesService 契约
// ---------------------------------------------------------------------------

test('protocolVersion=1, listProfiles 按序返回摘要、不含 none、description 缺省空串', () => {
  const state = serviceState({ profiles: [...sampleProfiles(), { id: 'none', name: '伪 none' }] })
  const { service } = directService(state)
  assert.equal(service.protocolVersion, 1)
  assert.deepEqual(service.listProfiles(), [
    { id: 'root-prof', name: '根档位', description: '根默认', workspaceInstructionsOff: true },
    { id: 'sub-prof', name: '子代理档位', description: '显式指派用', workspaceInstructionsOff: false },
    { id: 'plain-prof', name: '普通档位', description: '', workspaceInstructionsOff: false },
  ])
})

test('assign: 参数/档位/live根会话校验、冷会话预指派、live子代理即时套用与 release', async () => {
  const root = makeAgent('root-live')
  const sub = makeAgent('sub-live', 'subagent')
  const state = serviceState({ sessions: { 'root-live': 'root-prof' } })
  const { service, applied, calls } = directService(state, { liveAgents: { 'root-live': root, 'sub-live': sub } })
  applied.set('root-live', { profileId: 'root-prof', agent: root })

  const expectCode = async (sid, pid, code) => {
    await assert.rejects(service.assign(sid, pid), (err) => err instanceof Error && err.code === code)
  }
  await expectCode('', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('s1', '   ', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('__proto__', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('s'.repeat(SESSION_ID_LIMIT + 1), 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  await expectCode('s1', 'ghost', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('s1', 'none', 'SESSION_CONTEXT_UNKNOWN_PROFILE')
  await expectCode('root-live', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS')
  assert.equal(calls.persisted, 0)
  assert.deepEqual(state.assignments, {})

  // 冷会话允许预指派，不触发 applyTo
  await service.assign('cold-sub', 'sub-prof')
  assert.equal(service.assignmentOf('cold-sub'), 'sub-prof')
  assert.equal(service.currentProfileOf('cold-sub')?.id, 'sub-prof')
  assert.deepEqual(calls.applied, [])

  // live 子代理立即注册过滤器并 applyTo
  await service.assign('sub-live', 'sub-prof')
  assert.deepEqual(calls.applied, [{ sessionId: 'sub-live', profileId: 'sub-prof' }])
  assert.ok(calls.filtersEnsured.includes('sub-live'))
  assert.equal(service.currentProfileOf('sub-live')?.id, 'sub-prof')

  // release 清指派并撤 live 子代理，但不动 live 根会话
  service.release('sub-live')
  assert.equal(service.assignmentOf('sub-live'), null)
  assert.equal(service.currentProfileOf('sub-live'), null)
  assert.deepEqual(calls.released, ['sub-live'])
  assert.deepEqual(calls.filtersReleased, ['sub-live'])

  service.release('root-live')
  assert.equal(applied.has('root-live'), true, 'release 不撤销根会话运行时')
  assert.equal(service.currentProfileOf('root-live')?.id, 'root-prof')
})

test('currentProfileOf 优先级: applied > assignments > sessions，跳过坏值与原型键', () => {
  const state = serviceState({
    sessions: { s1: 'root-prof', 's-none': 'none', 's-ghost-only': 'root-prof' },
    assignments: { s1: 'sub-prof', s2: 'sub-prof', 's-empty': 'sub-prof', 's-ghost-applied': 'sub-prof', 's-ghost': 'ghost' },
  })
  const { service, applied } = directService(state)
  applied.set('s1', { profileId: 'plain-prof' })
  applied.set('s-empty', { profileId: '' })
  applied.set('s-ghost-applied', { profileId: 'deleted' })
  applied.set('s-ghost-only', { profileId: 'deleted' })

  assert.equal(service.currentProfileOf('s1')?.id, 'plain-prof')
  assert.equal(service.currentProfileOf(' s1 ')?.id, 'plain-prof')
  assert.equal(service.currentProfileOf('s2')?.id, 'sub-prof')
  assert.equal(service.currentProfileOf('s-empty')?.id, 'sub-prof')
  assert.equal(service.currentProfileOf('s-ghost-applied')?.id, 'sub-prof')
  assert.equal(service.currentProfileOf('s-ghost-only')?.id, 'root-prof')
  assert.equal(service.currentProfileOf('s-none'), null)
  assert.equal(service.currentProfileOf('s-ghost'), null)
  assert.equal(service.currentProfileOf('__proto__'), null)
  assert.equal(service.currentProfileOf('toString'), null)
  assert.equal(service.assignmentOf(' s2 '), 'sub-prof')
  assert.equal(service.assignmentOf('s-ghost'), null)
  assert.equal(service.assignmentOf('constructor'), null)

  applied.delete('s1')
  assert.equal(service.currentProfileOf('s1')?.id, 'sub-prof')
  delete state.assignments.s1
  assert.equal(service.currentProfileOf('s1')?.id, 'root-prof')
})

test('setRootProfile: 校验、冷/热根会话、none 清除、不动 lastUsed*/assignments、LRU 上限与失败不回滚', async () => {
  const ws = workspaceKey('D:/work/a')
  const root = makeAgent('root-live')
  const sub = makeAgent('sub-live', 'subagent')
  const state = serviceState({
    lastUsedId: 'plain-prof',
    lastUsedByWorkspace: { [ws]: 'plain-prof' },
    assignments: { 'sub-live': 'sub-prof' },
  })
  let shouldFail = false
  const { service, calls } = directService(state, {
    liveAgents: { 'root-live': root, 'sub-live': sub },
    applyHook: async () => { if (shouldFail) throw new Error('apply failed') },
  })

  // 非法参数与 live 非根拒绝
  for (const [sid, pid, code] of [
    ['', 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS'],
    ['__proto__', 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS'],
    ['s'.repeat(SESSION_ID_LIMIT + 1), 'root-prof', 'SESSION_CONTEXT_INVALID_ARGS'],
    ['sub-live', 'sub-prof', 'SESSION_CONTEXT_INVALID_ARGS'],
    ['s1', 'ghost', 'SESSION_CONTEXT_UNKNOWN_PROFILE'],
    ['s1', '', 'SESSION_CONTEXT_UNKNOWN_PROFILE'],
    ['s1', null, 'SESSION_CONTEXT_UNKNOWN_PROFILE'],
  ]) {
    await assert.rejects(service.setRootProfile(sid, pid), (err) => err instanceof Error && err.code === code)
  }
  assert.deepEqual(state.sessions, {})
  assert.equal(calls.persisted, 0)

  // 冷会话：写记录不调 applyTo
  await service.setRootProfile('cold-root', 'root-prof')
  assert.equal(state.sessions['cold-root'], 'root-prof')
  assert.deepEqual(calls.applied, [])
  assert.equal(service.currentProfileOf('cold-root')?.id, 'root-prof')

  // live 根会话：立即 applyTo，且 none 可清除
  await service.setRootProfile('root-live', 'root-prof')
  assert.deepEqual(calls.applied, [{ sessionId: 'root-live', profileId: 'root-prof' }])
  await service.setRootProfile('root-live', 'none')
  assert.equal(state.sessions['root-live'], 'none')
  assert.equal(service.currentProfileOf('root-live'), null)

  // applyTo 抛错原样传播且不回滚记录
  shouldFail = true
  await assert.rejects(service.setRootProfile('root-live', 'sub-prof'), /apply failed/)
  assert.equal(state.sessions['root-live'], 'sub-prof')
  shouldFail = false

  // lastUsed* 与 assignments 全程不受影响
  assert.equal(state.lastUsedId, 'plain-prof')
  assert.deepEqual(state.lastUsedByWorkspace, { [ws]: 'plain-prof' })
  assert.deepEqual(state.assignments, { 'sub-live': 'sub-prof' })

  // sessions 有界 SESSIONS_LIMIT
  for (let i = 0; i < SESSIONS_LIMIT; i += 1) await service.setRootProfile(`bound-${i}`, 'root-prof')
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  await service.setRootProfile('bound-overflow', 'sub-prof')
  assert.equal(Object.keys(state.sessions).length, SESSIONS_LIMIT)
  assert.equal(state.sessions['bound-0'], undefined)
})

test('assign: applyTo 抛错不回滚指派且不卡死队列；LRU 淘汰释放被挤掉的 live 子代理', async () => {
  const victim = makeAgent('victim', 'subagent')
  const state = serviceState({
    assignments: Object.fromEntries([
      ['victim', 'root-prof'],
      ...Array.from({ length: ASSIGNMENTS_LIMIT - 1 }, (_, i) => [`fill-${i}`, 'root-prof']),
    ]),
  })
  let failOnce = true
  const { service, applied, calls } = directService(state, {
    liveAgents: { victim },
    applyHook: async () => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient')
      }
    },
  })
  applied.set('victim', { profileId: 'root-prof', agent: victim })

  // 超限写入挤掉最旧的 victim → 等价 release
  await service.assign('new-entry', 'sub-prof')
  assert.equal(service.assignmentOf('victim'), null)
  assert.ok(calls.released.includes('victim'))
  assert.ok(calls.filtersReleased.includes('victim'))

  // assign 失败不回滚，且下一次 assign 仍可执行
  await assert.rejects(service.assign('victim', 'sub-prof'), /transient/)
  assert.equal(service.assignmentOf('victim'), 'sub-prof')
  await service.assign('victim', 'plain-prof')
  assert.equal(applied.get('victim')?.profileId, 'plain-prof')
})

// ---------------------------------------------------------------------------
// 并发与代次竞态（可控 Promise 桩，零文件系统/定时器）
// ---------------------------------------------------------------------------

function deferredPromise() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

test('并发竞态 1: assign A→B 按序串行，最终只留 B', async () => {
  const sub = makeAgent('sub-race', 'subagent')
  const state = serviceState()
  const gate = deferredPromise()
  const order = []
  const { service, applied } = directService(state, {
    liveAgents: { 'sub-race': sub },
    applyHook: async (_agent, profileId) => {
      order.push(`start:${profileId}`)
      if (profileId === 'root-prof') await gate.promise
      order.push(`end:${profileId}`)
    },
  })

  const first = service.assign('sub-race', 'root-prof')
  await Promise.resolve()
  const second = service.assign('sub-race', 'sub-prof')
  gate.resolve()
  await Promise.all([first, second])

  assert.deepEqual(order, ['start:root-prof', 'end:root-prof', 'start:sub-prof', 'end:sub-prof'])
  assert.equal(service.assignmentOf('sub-race'), 'sub-prof')
  assert.equal(applied.get('sub-race')?.profileId, 'sub-prof')
})

test('并发竞态 2: assign 在途被 release，旧 assign 恢复后回收自己那份 applied', async () => {
  const sub = makeAgent('sub-rel', 'subagent')
  const state = serviceState()
  const gate = deferredPromise()
  const { service, applied, calls } = directService(state, {
    liveAgents: { 'sub-rel': sub },
    applyHook: async () => { await gate.promise },
  })

  const pending = service.assign('sub-rel', 'sub-prof')
  await Promise.resolve()
  service.release('sub-rel')
  assert.equal(service.assignmentOf('sub-rel'), null)

  gate.resolve()
  await pending
  assert.equal(applied.has('sub-rel'), false, '过时代次完成后不得留下僵尸 applied')
  assert.equal(calls.released.filter((id) => id === 'sub-rel').length, 1, 'shouldAbort 提前中止后不得重复 release')
})

test('并发竞态 3: assign 在途被 LRU 淘汰，旧 assign 恢复后回收刚套上的 applied', async () => {
  const victim = makeAgent('victim', 'subagent')
  const state = serviceState()
  const gate = deferredPromise()
  const { service, applied } = directService(state, {
    liveAgents: { victim },
    applyHook: async (agent) => {
      if (agent === victim) await gate.promise
    },
  })

  const pending = service.assign('victim', 'sub-prof')
  await Promise.resolve()
  for (let i = 0; i < ASSIGNMENTS_LIMIT; i += 1) await service.assign(`new-${i}`, 'sub-prof')
  assert.equal(service.assignmentOf('victim'), null)

  gate.resolve()
  await pending
  assert.equal(applied.has('victim'), false, '被 LRU 淘汰的旧 assign 不得留下僵尸 applied')
})

test('并发竞态 4: assign 在途被 release 触发继承恢复，旧 assign 恢复时不拆新继承 entry', async () => {
  const sub = makeAgent('sub-inh', 'subagent')
  const inheritedEntry = { profileId: 'root-prof', agent: sub, inherited: { source: {}, effective: {}, rootEntry: null } }
  const state = serviceState()
  const gate = deferredPromise()
  const { service, applied, calls } = directService(state, {
    liveAgents: { 'sub-inh': sub },
    applyHook: async () => { await gate.promise },
    onReleased: () => { applied.set('sub-inh', inheritedEntry) },
  })

  const pending = service.assign('sub-inh', 'sub-prof')
  await Promise.resolve()
  service.release('sub-inh')
  assert.equal(applied.get('sub-inh'), inheritedEntry)
  const releasedBeforeResume = calls.released.length

  gate.resolve()
  await pending
  assert.equal(applied.get('sub-inh'), inheritedEntry, '旧 assign 恢复不得拆掉新恢复的继承 entry')
  assert.equal(calls.released.length, releasedBeforeResume)
})
