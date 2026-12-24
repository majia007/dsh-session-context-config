/**
 * fork / side 会话档位继承（createForkInheritance）直接单测。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createForkInheritance } from '../src/host/fork-inherit.ts'

const SOURCE_EVENTS = [
  { seq: 0, type: 'permission/preset', time: 1000 },
  { seq: 1, type: 'turn/start', time: 2000 },
  { seq: 2, type: 'user/message', time: 3000 },
]
const OWN_EVENTS = [{ seq: 3, type: 'turn/start', time: 5000 }]

const kit = {
  sessionOf: (agent) => agent?.session ?? null,
  sessionIdOf: (agent) => agent?.sessionId ?? agent?.session?.id ?? null,
}

function makeAgent(id, { header = {}, events = [], inheritedEventCount, reader = 'eventAt' } = {}) {
  const reads = { eventAt: 0, snapshotEvents: 0 }
  const session = {
    id,
    header,
    ...(inheritedEventCount === undefined ? {} : { inheritedEventCount }),
    ...(reader === 'none'
      ? {}
      : reader === 'snapshot'
        ? { snapshotEvents: () => { reads.snapshotEvents += 1; return events } }
        : { eventAt: (index) => { reads.eventAt += 1; return events[index] } }),
  }
  return { agent: { id, sessionId: id, session }, reads }
}

function makeFork({ live = [], recorded = {}, sessionQuery, notes = [] } = {}) {
  let listCalls = 0
  const ctx = {
    get: (name) => (name === 'sessionQuery' ? sessionQuery : undefined),
    agents: {
      list: () => {
        listCalls += 1
        return live
      },
    },
  }
  const fork = createForkInheritance({
    ctx,
    kit,
    recordedProfile: (id) => recorded[id] ?? null,
    recordedIds: () => Object.keys(recorded),
    note: (source, error) => notes.push({ source, message: String(error?.message ?? error) }),
  })
  return { fork, listCalls: () => listCalls }
}

test('parentSession 快路径: 直接继承来源档位，零 agents.list 与日志读，不依赖日志可读性', async () => {
  const source = makeAgent('src-live', { header: { createdAt: 500 }, events: SOURCE_EVENTS })
  const child = makeAgent('s-side', {
    header: { isSeeded: true, origin: 'side', parentSession: 'src-live' },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
    reader: 'none',
  })
  const { fork, listCalls } = makeFork({ live: [source.agent, child.agent], recorded: { 'src-live': 'full' } })

  assert.equal(await fork.inheritedProfile(child.agent), 'full')
  assert.equal(listCalls(), 0)
  assert.equal(source.reads.eventAt + source.reads.snapshotEvents, 0)
})

test('parentSession 来源无记录时返回 null，不回落指纹认成干扰会话', async () => {
  const decoy = makeAgent('src-decoy', { header: { createdAt: 500 }, events: SOURCE_EVENTS })
  const child = makeAgent('s-side', {
    header: { isSeeded: true, origin: 'side', parentSession: 'src-gone' },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
  })
  const { fork } = makeFork({ live: [decoy.agent, child.agent], recorded: { 'src-decoy': 'full' } })

  assert.equal(await fork.inheritedProfile(child.agent), null)
})

test('parentSession 指回自己时记诊断并回落指纹兜底', async () => {
  const notes = []
  const source = makeAgent('src-live', { header: { createdAt: 500 }, events: SOURCE_EVENTS })
  const child = makeAgent('s-fork', {
    header: { isSeeded: true, origin: 'side', parentSession: 's-fork' },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
  })
  const { fork } = makeFork({ live: [source.agent, child.agent], recorded: { 'src-live': 'full' }, notes })

  assert.equal(await fork.inheritedProfile(child.agent), 'full')
  assert.equal(notes.some((entry) => entry.source === 'fork:parent-session'), true)
})

test('指纹兜底: eventAt 与 snapshotEvents 路径，多命中取最新 createdAt，短前缀(<3)拒绝', async () => {
  const older = makeAgent('src-old', { header: { createdAt: 100 }, events: SOURCE_EVENTS, reader: 'snapshot' })
  const newer = makeAgent('src-new', { header: { createdAt: 500 }, events: SOURCE_EVENTS, reader: 'eventAt' })
  const child = makeAgent('s-fork', {
    header: { isSeeded: true },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
    reader: 'snapshot',
  })
  const { fork } = makeFork({
    live: [older.agent, newer.agent, child.agent],
    recorded: { 'src-old': 'lite', 'src-new': 'full' },
  })
  assert.equal(await fork.inheritedProfile(child.agent), 'full')
  assert.ok(child.reads.snapshotEvents > 0)

  const shortChild = makeAgent('s-short', {
    header: { isSeeded: true },
    inheritedEventCount: 2,
    events: SOURCE_EVENTS,
  })
  assert.equal(await fork.inheritedProfile(shortChild.agent), null)
})

test('冷来源回查: sessionQuery.readSession 命中与 observeSession 释放租约', async () => {
  const reads = []
  const child = makeAgent('s-fork', {
    header: { isSeeded: true },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
  })
  const { fork } = makeFork({
    live: [child.agent],
    recorded: { 'src-cold': 'full' },
    sessionQuery: {
      listSessions: async () => [
        { header: { id: 's-fork', createdAt: 9000 } },
        { header: { id: 'src-cold', createdAt: 100 } },
      ],
      readSession: async (id) => {
        reads.push(id)
        return id === 'src-cold' ? { session: { id: 'src-cold', createdAt: 100 }, events: SOURCE_EVENTS } : null
      },
    },
  })
  assert.equal(await fork.inheritedProfile(child.agent), 'full')
  assert.deepEqual(reads, ['src-cold'])

  let disposed = 0
  const { fork: observeFork } = makeFork({
    live: [child.agent],
    recorded: { 'src-cold': 'zen' },
    sessionQuery: {
      listSessions: async () => [{ header: { id: 'src-cold', createdAt: 100 } }],
      observeSession: async () => ({
        header: { id: 'src-cold', createdAt: 100 },
        events: SOURCE_EVENTS,
        [Symbol.dispose]() { disposed += 1 },
      }),
    },
  })
  assert.equal(await observeFork.inheritedProfile(child.agent), 'zen')
  assert.equal(disposed, 1)
})

test('非 seeded 或无匹配来源返回 null', async () => {
  const unseeded = makeAgent('s-plain', { header: {}, events: SOURCE_EVENTS, inheritedEventCount: 3 })
  const unknown = makeAgent('s-unknown', { header: { isSeeded: true }, inheritedEventCount: 3, events: SOURCE_EVENTS })
  const { fork } = makeFork({ live: [unseeded.agent, unknown.agent], recorded: {} })
  assert.equal(await fork.inheritedProfile(unseeded.agent), null)
  assert.equal(await fork.inheritedProfile(unknown.agent), null)
})
